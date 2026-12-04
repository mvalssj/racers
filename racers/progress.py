"""Progressão e competição: medalhas por pista, desafio da semana, conquistas (títulos e pinturas),
avisos de recorde batido e fantasmas (melhor volta gravada)."""
import json
from datetime import date, timedelta

from . import db, season
from .content import store

# ---------------------------------------------------------------- medalhas
# velocidade média (m/s) da volta para cada medalha; a pista pode fixar os tempos com "medals" no JSON
MEDAL_SPEEDS = {"gold": 23.0, "silver": 19.5, "bronze": 16.0}
MEDAL_NAMES = {"gold": "Ouro", "silver": "Prata", "bronze": "Bronze"}


def medal_targets(track):
    fixed = track.get("medals") or {}
    return {m: int(fixed.get(m) or track["length_m"] / v * 1000) for m, v in MEDAL_SPEEDS.items()}


def medal_for(track, ms):
    if ms is None:
        return None
    t = medal_targets(track)
    return next((m for m in ("gold", "silver", "bronze") if ms <= t[m]), None)


# ---------------------------------------------------------------- desafio da semana
def week_bounds(day=None):
    day = day or date.today()
    start = day - timedelta(days=day.weekday())
    return start, start + timedelta(days=6)


def weekly_challenge(day=None):
    """Mesma pista e mesmo carro para todos, trocando toda segunda-feira (escolha determinística)."""
    s = store()
    tracks, cars = sorted(s.tracks), sorted(s.cars)
    if not tracks or not cars:
        return None
    start, end = week_bounds(day)
    y, w, _ = start.isocalendar()
    k = y * 53 + w
    return {"track": tracks[(k * 7) % len(tracks)], "car": cars[(k * 11 + 3) % len(cars)],
            "start": start.isoformat(), "end": end.isoformat(), "week": f"{y}-{w:02d}"}


def challenge_ranking(ch, limit=20):
    if not ch:
        return []
    return db.query(
        """SELECT u.id, u.name, MIN(l.time_ms) AS best FROM lap_times l JOIN users u ON u.id = l.user_id
           WHERE l.track_id = ? AND l.car_id = ? AND date(l.created_at) BETWEEN ? AND ?
           GROUP BY u.id ORDER BY best LIMIT ?""",
        (ch["track"], ch["car"], ch["start"], ch["end"], limit))


# ---------------------------------------------------------------- estatísticas e conquistas
def user_stats(uid):
    s = store()
    r = db.query("""SELECT COUNT(*) AS races, SUM(position = 1) AS wins, SUM(position BETWEEN 1 AND 3) AS podiums
                    FROM race_results WHERE user_id = ?""", (uid,), one=True)
    laps = db.query("""SELECT track_id, car_id, COUNT(*) AS n, SUM(clean) AS clean, MIN(time_ms) AS best
                       FROM lap_times WHERE user_id = ? GROUP BY track_id, car_id""", (uid,))
    total_laps = sum(x["n"] for x in laps)
    km = sum(x["n"] * s.tracks[x["track_id"]]["length_m"] for x in laps if x["track_id"] in s.tracks) / 1000
    by_car, best = {}, {}
    for x in laps:
        by_car[x["car_id"]] = by_car.get(x["car_id"], 0) + x["n"]
        best[x["track_id"]] = min(best.get(x["track_id"], 10 ** 12), x["best"])
    records = [row["track_id"] for row in db.query(
        """SELECT track_id, user_id FROM lap_times l WHERE id = (SELECT id FROM lap_times t
           WHERE t.track_id = l.track_id ORDER BY time_ms, id LIMIT 1) GROUP BY track_id""") if row["user_id"] == uid]
    medals = {tid: medal_for(s.tracks[tid], ms) for tid, ms in best.items() if tid in s.tracks}
    prof = profile(uid)
    return {
        "races": r["races"] or 0, "wins": r["wins"] or 0, "podiums": r["podiums"] or 0,
        "laps": total_laps, "clean": sum(x["clean"] or 0 for x in laps), "km": round(km, 1),
        "fav_car": max(by_car, key=by_car.get) if by_car else None,
        "records": records, "best": best, "medals": medals,
        "golds": sum(1 for m in medals.values() if m == "gold"),
        "best_drift": prof["best_drift"],
    }


ACHIEVEMENTS = [
    # id, título, como conseguir, teste
    ("estreante", "Estreante", "Complete sua primeira volta", lambda s: s["laps"] >= 1),
    ("muro_nunca", "Muro Nunca", "10 voltas limpas, sem encostar no muro", lambda s: s["clean"] >= 10),
    ("mestre_drift", "Mestre do Drift", "Faça 3.000 pontos numa derrapagem só", lambda s: s["best_drift"] >= 3000),
    ("vencedor", "Vencedor", "Vença uma corrida online", lambda s: s["wins"] >= 1),
    ("podio", "Freguês do Pódio", "Suba 5 vezes ao pódio", lambda s: s["podiums"] >= 5),
    ("recordista", "Recordista", "Tenha o recorde de uma pista", lambda s: len(s["records"]) >= 1),
    ("rei_patio", "Rei do Pátio", "Tenha o recorde de 3 pistas", lambda s: len(s["records"]) >= 3),
    ("ouro", "Medalha de Ouro", "Faça o tempo de ouro numa pista", lambda s: s["golds"] >= 1),
    ("lenda", "Lenda da Firma", "Ouro em todas as pistas", lambda s: s["golds"] >= max(1, len(store().tracks))),
    ("maratonista", "Maratonista", "Rode 300 km", lambda s: s["km"] >= 300),
]

# pinturas: None = liberada desde o início; senão, o id da conquista que libera
PAINTS = [
    ("original", "Original", None, None),
    ("branco", "Branco Gelo", "#eef0f2", None),
    ("prata", "Prata", "#a9b1ba", None),
    ("preto", "Preto", "#16181b", None),
    ("laranja", "Laranja Intermarítima", "#ff5a1f", "estreante"),
    ("neon", "Verde Neon", "#39e86a", "muro_nunca"),
    ("roxo", "Roxo Drift", "#7d3cff", "mestre_drift"),
    ("azul", "Azul Campeão", "#1f50ff", "vencedor"),
    ("vermelho", "Vermelho Recorde", "#d90a0a", "recordista"),
    ("dourado", "Dourado", "#d4a72c", "ouro"),
]


def achievements(stats):
    return [{"id": a, "title": t, "how": h, "done": bool(test(stats))} for a, t, h, test in ACHIEVEMENTS]


def paints(stats, owned=()):
    """Pinturas das conquistas + as ganhas no passe da temporada (owned = itens de season.owned)."""
    done = {a["id"] for a in achievements(stats) if a["done"]}
    out = [{"id": pid, "name": n, "color": c, "unlocked": req is None or req in done,
            "how": next((h for a, _, h, _ in ACHIEVEMENTS if a == req), "") if req else ""}
           for pid, n, c, req in PAINTS]
    out += [{"id": x["id"], "name": x["name"], "color": x["color"], "unlocked": True, "how": "", "season": True}
            for x in owned if x["kind"] == "paint"]
    return out


def profile(uid):
    row = db.query("SELECT paint, number, title, best_drift, tag, plate FROM profiles WHERE user_id = ?", (uid,), one=True)
    if not row:
        return {"paint": None, "number": None, "title": None, "best_drift": 0, "tag": None, "plate": None}
    return {k: row[k] for k in ("paint", "number", "title", "best_drift", "tag", "plate")}


def ensure_profile(uid):
    db.execute("INSERT OR IGNORE INTO profiles (user_id) VALUES (?)", (uid,))


def look(uid):
    """O que os outros veem do piloto na pista: cor, número (com a placa), título e cor do nome."""
    p = profile(uid)
    color = None
    if p["paint"] and p["paint"] != "original":
        color = next((c for pid, _, c, _ in PAINTS if pid == p["paint"]), None)
        if color is None and (it := season.item(p["paint"])):
            color = it.get("color")
    tag = season.item(p["tag"]) if p["tag"] else None
    plate = season.item(p["plate"]) if p["plate"] else None
    return {"paint": color, "number": p["number"], "title": p["title"],
            "tag": tag["color"] if tag else None,
            "plate": {"bg": plate["bg"], "fg": plate["fg"]} if plate else None}


def save_drift(uid, score):
    ensure_profile(uid)
    db.execute("UPDATE profiles SET best_drift = MAX(best_drift, ?) WHERE user_id = ?", (int(score), uid))


# ---------------------------------------------------------------- voltas, fantasmas e avisos
def fmt(ms):
    m, s = divmod(ms / 1000, 60)
    return f"{int(m)}:{s:06.3f}".replace(".", ",")


def record_lap(user_id, user_name, track_id, car_id, ms, sectors, clean, ghost):
    """Grava uma volta válida; atualiza o fantasma e avisa quem perdeu posição."""
    s = store()
    track = s.tracks.get(track_id)
    prev = db.query("SELECT MIN(time_ms) AS b FROM lap_times WHERE user_id = ? AND track_id = ?",
                    (user_id, track_id), one=True)["b"]
    rec = db.query("SELECT l.user_id, l.time_ms FROM lap_times l WHERE track_id = ? ORDER BY time_ms, id LIMIT 1",
                   (track_id,), one=True)
    db.execute("INSERT INTO lap_times (user_id, track_id, car_id, time_ms, sectors, clean) VALUES (?, ?, ?, ?, ?, ?)",
               (user_id, track_id, car_id, ms, json.dumps(sectors) if sectors else None, 1 if clean else 0))
    is_pb = prev is None or ms < prev
    if not is_pb:
        return {"pb": False, "passed": []}
    if ghost:
        db.execute("""INSERT INTO ghosts (user_id, track_id, car_id, time_ms, sectors, data) VALUES (?, ?, ?, ?, ?, ?)
                      ON CONFLICT(user_id, track_id) DO UPDATE SET car_id = excluded.car_id, time_ms = excluded.time_ms,
                      sectors = excluded.sectors, data = excluded.data, created_at = datetime('now')""",
                   (user_id, track_id, car_id, ms, json.dumps(sectors or []), json.dumps(ghost, separators=(",", ":"))))
    tname = track["name"] if track else track_id
    # quem estava à frente e agora ficou para trás
    # (na primeira volta na pista também conta quem ficou para trás, mas só avisa quem já tinha passado você)
    beaten = db.query("""SELECT l.user_id, u.name, MIN(l.time_ms) AS b FROM lap_times l JOIN users u ON u.id = l.user_id
                         WHERE l.track_id = ? AND l.user_id != ? GROUP BY l.user_id HAVING b > ? AND b <= ?""",
                      (track_id, user_id, ms, prev if prev is not None else 10 ** 12))
    passed = [b["name"] for b in beaten]
    if prev is not None:
        for b in beaten:
            db.execute("INSERT INTO notifications (user_id, text) VALUES (?, ?)",
                       (b["user_id"], f"{user_name} passou você no {tname}: {fmt(ms)} contra o seu {fmt(b['b'])}. Bora buscar?"))
    new_record = rec is None or ms < rec["time_ms"]
    if new_record and rec is not None and rec["user_id"] != user_id:
        db.execute("INSERT INTO notifications (user_id, text) VALUES (?, ?)",
                   (rec["user_id"], f"{user_name} tomou o seu recorde do {tname}: {fmt(ms)} (o seu era {fmt(rec['time_ms'])})."))
    return {"pb": True, "record": new_record, "passed": passed[:5]}


def sector_bests(user_id, track_id):
    """Melhores setores: seus e da pista (para as parciais e a volta ideal)."""
    def best_of(rows):
        out = None
        for r in rows:
            try:
                sec = json.loads(r["sectors"])
            except (TypeError, ValueError):
                continue
            if not isinstance(sec, list) or len(sec) != 4:
                continue
            out = sec if out is None else [min(a, b) for a, b in zip(out, sec)]
        return out
    mine = best_of(db.query("SELECT sectors FROM lap_times WHERE user_id = ? AND track_id = ? AND sectors IS NOT NULL",
                            (user_id, track_id)))
    track = best_of(db.query("SELECT sectors FROM lap_times WHERE track_id = ? AND sectors IS NOT NULL", (track_id,)))
    return {"mine": mine, "track": track}


def ghost_list(track_id, user_id):
    """Fantasmas disponíveis nesta pista: o seu, o do recordista e os dos colegas (melhor primeiro)."""
    rows = db.query("""SELECT g.user_id, u.name, g.car_id, g.time_ms FROM ghosts g JOIN users u ON u.id = g.user_id
                       WHERE g.track_id = ? ORDER BY g.time_ms""", (track_id,))
    return [{"user": r["user_id"], "name": r["name"], "car": r["car_id"], "ms": r["time_ms"], "me": r["user_id"] == user_id}
            for r in rows]


def ghost_data(track_id, user_id):
    r = db.query("""SELECT g.*, u.name FROM ghosts g JOIN users u ON u.id = g.user_id
                    WHERE g.track_id = ? AND g.user_id = ?""", (track_id, user_id), one=True)
    if not r:
        return None
    return {"user": r["user_id"], "name": r["name"], "car": r["car_id"], "ms": r["time_ms"],
            "sectors": json.loads(r["sectors"]), "data": json.loads(r["data"])}


def unseen_notifications(uid, mark=True):
    rows = db.query("SELECT id, text, created_at FROM notifications WHERE user_id = ? AND seen = 0 ORDER BY id DESC LIMIT 8", (uid,))
    if rows and mark:
        db.execute("UPDATE notifications SET seen = 1 WHERE user_id = ? AND seen = 0", (uid,))
    return [{"text": r["text"], "at": r["created_at"]} for r in rows]
