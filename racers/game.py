"""Salas multiplayer em tempo real (Socket.IO).

Modelo de rede: cada cliente simula o próprio carro e envia sua posição ~20x/s.
O servidor guarda o estado, calcula as posições na corrida, valida tempos e
retransmite um snapshot da sala para todos. Simples e leve para rede interna.
"""
import json
import secrets
import threading
import time
import uuid

from flask import current_app, request, session
from flask_socketio import emit, join_room, leave_room

from . import anticheat, db, progress, season, socketio
from .content import store

_rooms = {}
_sid_room = {}
_lock = threading.RLock()
INTRO_SECONDS = 8            # voo de drone mostrando a pista antes do semáforo
_app = None
_presence = {}               # user_id -> (nome, instante) de quem está no lobby


# ---------------------------------------------------------------- presença ("quem está online")
def touch(uid, name):
    _presence[uid] = (name, time.time())


def online():
    """Quem está jogando agora: na pista (com o nome da pista) ou no menu (últimos 45 s)."""
    now, out, seen = time.time(), [], set()
    with _lock:
        rooms = list(_rooms.values())
    for r in rooms:
        tname = store().tracks.get(r.track_id, {}).get("name", r.track_id)
        for p in r.players.values():
            if p.user_id in seen:
                continue
            seen.add(p.user_id)
            where = f"correndo no {tname}" if r.state in ("countdown", "racing") else f"na sala do {tname}"
            out.append({"id": p.user_id, "name": p.name, "where": where, "racing": True, "room": None if r.solo else r.id})
    for uid, (name, ts) in list(_presence.items()):
        if now - ts > 45:
            _presence.pop(uid, None)
        elif uid not in seen:
            seen.add(uid)
            out.append({"id": uid, "name": name, "where": "no menu", "racing": False, "room": None})
    return out


class Player:
    def __init__(self, sid, user_id, name, car_id):
        self.sid, self.user_id, self.name, self.car_id = sid, user_id, name, car_id
        self.pos, self.heading, self.speed = [0, 0, 0], 0.0, 0.0
        self.progress = 0.0          # voltas completas + fração da volta atual
        self.finished_ms = None
        self.last_lap_wall = None    # relógio do servidor no início da volta atual
        self.in_race = False         # False = entrou com a corrida em andamento (espectador)
        self.launched = False        # já registrou a largada perfeita desta corrida
        self.paused_at = None        # treino pausado (o relógio do servidor espera junto)
        # pintura, número (e placa), título e cor do nome, vindos do perfil e do passe da temporada
        self.look = {"paint": None, "number": None, "title": None, "tag": None, "plate": None}

    def public(self):
        return {"sid": self.sid, "name": self.name, "car": self.car_id, "finished_ms": self.finished_ms, **self.look}


class Room:
    def __init__(self, track_id, laps, solo, host_id):
        self.id = secrets.token_urlsafe(4).replace("-", "x").replace("_", "y")
        self.track_id, self.laps, self.solo = track_id, laps, solo
        self.host_id = host_id
        self.state = "lobby"         # lobby -> countdown -> racing -> finished
        self.players = {}
        self.created = time.time()
        self.race_id = None
        self.go_wall = None
        self.first_finish_wall = None
        self.results = []
        self.flyover_done = False    # voo de drone sobre a pista só na 1ª largada da sala
        self.catchup = False         # ajuda para quem está atrás (voltas não valem recorde)
        self.challenge = None        # desafio da semana: {"track", "car", ...}
        # horário e clima (o navegador calcula o céu a partir disto + tempo de prova: todos veem igual)
        self.atmo = {"tod": "auto", "weather": "auto", "cycle": True, "seed": secrets.randbelow(10**6) + 1}

    def host_sid(self):
        for p in self.players.values():
            if p.user_id == self.host_id:
                return p.sid
        return next(iter(self.players), None)

    def racers(self):
        return [p for p in self.players.values() if p.in_race]

    def standings(self):
        ps = list(self.players.values()) if self.state == "lobby" else self.racers()
        done = sorted((p for p in ps if p.finished_ms is not None), key=lambda p: p.finished_ms)
        racing = sorted((p for p in ps if p.finished_ms is None), key=lambda p: -p.progress)
        return done + racing

    def public(self):
        track = store().tracks.get(self.track_id, {})
        return {
            "id": self.id, "track": self.track_id, "track_name": track.get("name", self.track_id),
            "laps": self.laps, "solo": self.solo, "state": self.state,
            "catchup": self.catchup, "challenge": self.challenge,
            "atmo": {**(ATMO_FIXED if self.challenge else self.atmo), "hour_now": _brasilia_hour()},
            "host": self.host_sid(),
            "players": [p.public() for p in self.players.values()],
            "results": self.results,
        }


ATMO_TODS = ("auto", "amanhecer", "dia", "entardecer", "noite")
ATMO_WEATHERS = ("auto", "sol", "nublado", "chuva", "tempestade")
ATMO_FIXED = {"tod": "dia", "weather": "sol", "cycle": False, "seed": 1}   # desafio da semana: igual para todos


def _brasilia_hour():
    t = time.gmtime(time.time() - 3 * 3600)
    return round(t.tm_hour + t.tm_min / 60, 3)


def create_room(track_id, laps, solo, host_id, challenge=None):
    room = Room(track_id, laps, solo, host_id)
    room.challenge = challenge
    with _lock:
        _rooms[room.id] = room
    return room


def get_room(room_id):
    with _lock:
        return _rooms.get(room_id)


def list_rooms():
    with _lock:
        return [r.public() for r in _rooms.values() if not r.solo]


def _broadcast_room(room):
    socketio.emit("room", room.public(), to=room.id)


# ---------------------------------------------------------------- eventos

@socketio.on("connect")
def on_connect():
    if session.get("uid") is None:
        return False


@socketio.on("join")
def on_join(data):
    uid = session.get("uid")
    user = db.query("SELECT id, name FROM users WHERE id = ?", (uid,), one=True)
    room = get_room(data.get("room"))
    car_id = data.get("car")
    if not user or room is None:
        return {"error": "Sala não encontrada."}
    if room.challenge:
        car_id = room.challenge["car"]   # no desafio todos usam o mesmo carro
    if car_id not in store().cars:
        return {"error": "Carro inválido."}
    with _lock:
        if any(p.user_id == uid for p in room.players.values()):
            return {"error": "Você já está nesta sala em outra aba."}
        if len(room.players) >= current_app.config["MAX_PLAYERS_PER_ROOM"]:
            return {"error": "Sala cheia."}
        player = Player(request.sid, uid, user["name"], car_id)
        player.look = progress.look(uid)
        room.players[request.sid] = player
        _sid_room[request.sid] = room.id
    join_room(room.id)
    _broadcast_room(room)
    return {"ok": True, "sid": request.sid, "room": room.public()}


@socketio.on("set_car")
def on_set_car(data):
    room, player = _ctx()
    if room and room.state in ("lobby", "finished") and not room.challenge and data.get("car") in store().cars:
        player.car_id = data["car"]
        _broadcast_room(room)


@socketio.on("opts")
def on_opts(data):
    """Anfitrião liga/desliga opções da sala antes da largada."""
    room, player = _ctx()
    if not room or request.sid != room.host_sid() or room.state not in ("lobby", "finished"):
        return
    if "catchup" in data and not room.challenge:
        room.catchup = bool(data["catchup"])
    if data.get("tod") in ATMO_TODS:
        room.atmo["tod"] = data["tod"]
    if data.get("weather") in ATMO_WEATHERS:
        room.atmo["weather"] = data["weather"]
        if data["weather"] == "auto":
            room.atmo["seed"] = secrets.randbelow(10**6) + 1    # novo sorteio de clima
    if "cycle" in data:
        room.atmo["cycle"] = bool(data["cycle"])
    _broadcast_room(room)


@socketio.on("drift")
def on_drift(d):
    room, player = _ctx()
    try:
        score = int(d["score"])
    except (KeyError, TypeError, ValueError):
        return
    if room and 0 < score < 200000:
        score = anticheat.clamp_drift(player, score)     # no máximo o que a física permite desde o último envio
        if score <= 0:
            return
        progress.save_drift(player.user_id, score)
        if room.state == "racing":
            _xp(player, season.event(player.user_id, "drift", score=score))


@socketio.on("launch")
def on_launch():
    """Largada perfeita (conta para a missão); só vale logo depois do verde."""
    room, player = _ctx()
    if room and room.state == "racing" and room.go_wall and time.time() - room.go_wall < 3 and not player.launched:
        player.launched = True
        _xp(player, season.event(player.user_id, "launch"))


def _xp(player, res):
    """Manda para o piloto o XP ganho / missões concluídas / nível novo (avisos na tela)."""
    if res and (res["gain"] or res["missions"]):
        socketio.emit("xp", res, to=player.sid)


@socketio.on("start")
def on_start():
    room, player = _ctx()
    if not room or room.state not in ("lobby", "finished") or request.sid != room.host_sid():
        return
    _start_race(room)


def _abort(room):
    """Cancela a largada/corrida em andamento e volta todo mundo para o grid (sem gravar resultado)."""
    with _lock:
        room.state = "lobby"
        room.race_id = None            # a tarefa do semáforo vê que a corrida mudou e desiste
        room.results, room.first_finish_wall = [], None
        for p in room.players.values():
            p.progress, p.finished_ms, p.in_race, p.paused_at = 0.0, None, False, None


@socketio.on("abort")
def on_abort():
    """Menu de pausa → "Voltar para a sala": no treino, ou o anfitrião numa sala online."""
    room, player = _ctx()
    if room and request.sid == room.host_sid() and room.state in ("countdown", "racing"):
        _abort(room)
        _broadcast_room(room)


@socketio.on("restart")
def on_restart():
    """Menu de pausa → "Reiniciar": só no treino (sozinho), larga de novo na hora."""
    room, player = _ctx()
    if room and room.solo and request.sid == room.host_sid() and room.state in ("countdown", "racing", "finished"):
        _abort(room)
        _start_race(room)


@socketio.on("pause")
def on_pause():
    room, player = _ctx()
    if room and room.solo and room.state == "racing" and player.paused_at is None:
        player.paused_at = time.time()


@socketio.on("resume")
def on_resume():
    """O tempo parado no treino não conta: empurra os relógios do servidor junto."""
    room, player = _ctx()
    if room and room.solo and player.paused_at is not None:
        d = min(time.time() - player.paused_at, 3600)
        player.paused_at = None
        if player.last_lap_wall:
            player.last_lap_wall += d
        if room.go_wall:
            room.go_wall += d


def _start_race(room):
    with _lock:
        room.state = "countdown"
        room.race_id = uuid.uuid4().hex
        room.results, room.first_finish_wall = [], None
        for p in room.players.values():
            p.progress, p.finished_ms, p.speed, p.in_race, p.launched = 0.0, None, 0.0, True, False
    order = [p.sid for p in room.players.values()]
    intro = 0 if room.flyover_done else INTRO_SECONDS
    room.flyover_done = True
    socketio.emit("countdown", {"seconds": 3, "intro": intro, "grid": order, "race_id": room.race_id}, to=room.id)
    _broadcast_room(room)

    def go(app, room_id, race_id):
        time.sleep(3 + intro)
        with app.app_context():
            r = get_room(room_id)
            if r is None or r.race_id != race_id:
                return
            with _lock:
                r.state = "racing"
                r.go_wall = time.time()
                for p in r.players.values():
                    p.last_lap_wall = r.go_wall
            socketio.emit("go", {}, to=r.id)
            _broadcast_room(r)

    socketio.start_background_task(go, _app or current_app._get_current_object(), room.id, room.race_id)


@socketio.on("s")
def on_state(d):
    """Estado compacto do carro: {p:[x,y,z], h, v, g} (g = progresso)."""
    room, player = _ctx()
    if not room:
        return
    try:
        player.pos = [round(float(c), 2) for c in d["p"]][:3]
        player.heading = round(float(d["h"]), 3)
        player.speed = round(float(d["v"]), 1)
        if room.state == "racing" and player.in_race and player.finished_ms is None:
            g = min(float(d["g"]), room.laps + 0.999)
            track = store().tracks.get(room.track_id)
            # o progresso só cresce na velocidade possível do carro (sem "pular" para a frente da corrida)
            player.progress = anticheat.clamp_progress(store().cars.get(player.car_id), track, g, room.go_wall) if track else g
    except (KeyError, TypeError, ValueError):
        pass


@socketio.on("lap")
def on_lap(d):
    room, player = _ctx()
    if not room or room.state != "racing" or not player.in_race:
        return
    track = store().tracks.get(room.track_id)
    try:
        ms = int(d["ms"])
    except (KeyError, TypeError, ValueError):
        return
    now = time.time()
    wall_ms = (now - (player.last_lap_wall or now)) * 1000
    player.last_lap_wall = now
    # aceita a volta só se for possível e compatível com o relógio do servidor (tolerância p/ latência)
    if not (track and ms >= track["min_lap_ms"] and abs(wall_ms - ms) < 1500):
        return {"saved": False}
    if not d.get("valid", True):
        return {"saved": False, "reason": "invalid"}      # cortou caminho: não vale recorde nem XP
    # o servidor confere a trajetória (não confia só no "valid" do navegador)
    car = store().cars.get(player.car_id)
    trace = d.get("trace") or d.get("ghost")
    ok, why = anticheat.check_lap(track, car, trace, ms)
    if not ok:
        return {"saved": False, "reason": "invalid", "why": why}
    medal = progress.medal_for(track, ms)
    try:
        draft = max(0.0, min(float(d.get("draft") or 0), ms / 1000))
    except (TypeError, ValueError):
        draft = 0.0
    lap_ctx = {"track": room.track_id, "car": player.car_id, "clean": bool(d.get("clean")), "medal": medal,
               "challenge": bool(room.challenge), "draft": draft}
    if room.catchup:
        # com ajuda para quem está atrás não vale recorde, mas a volta conta XP e missões
        xp = season.event(player.user_id, "lap", **{**lap_ctx, "medal": None})
        return {"saved": False, "reason": "catchup", "xp": xp}
    # recorde de pista bom demais: entra em análise (um admin aprova); a volta ainda conta XP normal
    rec = db.query("SELECT MIN(time_ms) AS ms FROM lap_times WHERE track_id = ?", (room.track_id,), one=True)
    if anticheat.suspicious_record(ms, rec["ms"] if rec else None):
        db.execute("""INSERT INTO lap_reviews (user_id, track_id, car_id, time_ms, record_ms, sectors, clean, ghost)
                      VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                   (player.user_id, room.track_id, player.car_id, ms, rec["ms"], json.dumps(d.get("sectors") or []),
                    1 if d.get("clean") else 0, json.dumps(trace, separators=(",", ":"))))
        xp = season.event(player.user_id, "lap", **{**lap_ctx, "medal": None})
        return {"saved": False, "reason": "review", "xp": xp}
    sectors = d.get("sectors")
    if not (isinstance(sectors, list) and len(sectors) == 4 and all(isinstance(x, (int, float)) for x in sectors)
            and abs(sum(sectors) - ms) < 200):
        sectors = None
    ghost = trace if d.get("pbc") or d.get("ghost") else None     # guarda o fantasma só quando pode ser recorde pessoal
    if not (isinstance(ghost, list) and 10 < len(ghost) < 6000 and all(isinstance(p, list) and len(p) == 5 for p in ghost)):
        ghost = None
    res = progress.record_lap(player.user_id, player.name, room.track_id, player.car_id, ms,
                              [int(x) for x in sectors] if sectors else None, bool(d.get("clean")), ghost)
    xp = season.event(player.user_id, "lap", **lap_ctx, pb=res.get("pb"), record=res.get("record"))
    return {"saved": True, **res, "medal": medal, "xp": xp}


@socketio.on("finish")
def on_finish(d):
    room, player = _ctx()
    if not room or room.state != "racing" or not player.in_race or player.finished_ms is not None:
        return
    try:
        ms = int(d["ms"])
    except (KeyError, TypeError, ValueError):
        return
    wall_ms = (time.time() - room.go_wall) * 1000
    track = store().tracks.get(room.track_id)
    if track and wall_ms < track["min_lap_ms"] * room.laps:
        return  # impossível ter completado a prova tão rápido
    if player.progress < room.laps - 0.1:
        return  # não percorreu a prova (o progresso vem das posições, limitado pela velocidade do carro)
    player.finished_ms = ms if abs(wall_ms - ms) < 3000 else int(wall_ms)
    player.progress = room.laps
    if room.first_finish_wall is None:
        room.first_finish_wall = time.time()
    _broadcast_room(room)
    if all(p.finished_ms is not None for p in room.racers()):
        _finalize(room)


@socketio.on("reset")
def on_reset():
    room, _ = _ctx()
    if room and room.state == "finished" and request.sid == room.host_sid():
        room.state = "lobby"
        _broadcast_room(room)


@socketio.on("disconnect")
def on_disconnect(*_args):
    with _lock:
        room_id = _sid_room.pop(request.sid, None)
        room = _rooms.get(room_id)
        if room is None:
            return
        room.players.pop(request.sid, None)
        leave_room(room_id)
        if not room.players:
            _rooms.pop(room_id, None)
            return
    if room.state in ("countdown", "racing") and all(p.finished_ms is not None for p in room.racers()):
        _finalize(room)
    _broadcast_room(room)


def _ctx():
    with _lock:
        room = _rooms.get(_sid_room.get(request.sid))
        player = room.players.get(request.sid) if room else None
    return (room, player) if player else (None, None)


def _finalize(room):
    with _lock:
        if room.state not in ("countdown", "racing"):
            return
        room.state = "finished"
        order = room.standings()
        n = len(order)
        room.results = [
            {"pos": i + 1 if p.finished_ms is not None else None, "name": p.name,
             "car": p.car_id, "ms": p.finished_ms}
            for i, p in enumerate(order)
        ]
    if not room.solo:
        for i, p in enumerate(order):
            finished = p.finished_ms is not None
            db.execute(
                """INSERT INTO race_results (race_id, track_id, user_id, car_id, position, total_ms, players)
                   VALUES (?, ?, ?, ?, ?, ?, ?)""",
                (room.race_id, room.track_id, p.user_id, p.car_id,
                 i + 1 if finished else None, p.finished_ms, n),
            )
    for i, p in enumerate(order):
        if p.finished_ms is not None:
            _xp(p, season.event(p.user_id, "race", solo=room.solo, pos=i + 1, players=n, track=room.track_id))
    socketio.emit("results", room.results, to=room.id)
    _broadcast_room(room)


# ---------------------------------------------------------------- laço de snapshots

def _snapshot_loop(app):
    interval = 1.0 / app.config["SNAPSHOT_HZ"]
    grace = app.config["FINISH_GRACE_SECONDS"]
    while True:
        t0 = time.time()
        with app.app_context():
            with _lock:
                rooms = list(_rooms.values())
            for room in rooms:
                if not room.players:
                    if t0 - room.created > 120:  # sala criada e nunca usada
                        with _lock:
                            _rooms.pop(room.id, None)
                    continue
                if room.state == "racing" and room.first_finish_wall and t0 - room.first_finish_wall > grace:
                    _finalize(room)
                if room.state in ("countdown", "racing") or len(room.players) > 1:
                    snap = [
                        [p.sid, *p.pos, p.heading, p.speed, i + 1]
                        for i, p in enumerate(room.standings())
                    ]
                    socketio.emit("snap", snap, to=room.id)
        time.sleep(max(0.0, interval - (time.time() - t0)))


_started = False


def start(app):
    global _started, _app
    if _started:
        return
    _started, _app = True, app
    # thread daemon: não impede o processo de encerrar (CLI, testes, reinício do gunicorn)
    threading.Thread(target=_snapshot_loop, args=(app,), daemon=True, name="racers-snapshots").start()
