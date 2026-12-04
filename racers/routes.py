import gzip
from datetime import date
from pathlib import Path

from flask import (Blueprint, Response, abort, current_app, jsonify, redirect, render_template,
                   request, send_from_directory, url_for)

from . import db, game, progress, season
from .auth import current_user, login_required
from .content import store

bp = Blueprint("main", __name__)


def player_stats(uid):
    r = db.query(
        """SELECT COUNT(*) AS races,
                  SUM(CASE WHEN position = 1 THEN 1 ELSE 0 END) AS wins,
                  SUM(CASE WHEN position BETWEEN 1 AND 3 THEN 1 ELSE 0 END) AS podiums
           FROM race_results WHERE user_id = ?""", (uid,), one=True)
    laps = db.query("SELECT COUNT(*) AS n FROM lap_times WHERE user_id = ?", (uid,), one=True)
    return {"races": r["races"] or 0, "wins": r["wins"] or 0, "podiums": r["podiums"] or 0, "laps": laps["n"]}


def track_records(uid):
    out = {}
    for row in db.query(
            """SELECT l.track_id, l.time_ms, u.name FROM lap_times l JOIN users u ON u.id = l.user_id
               WHERE l.id IN (SELECT id FROM lap_times t WHERE t.track_id = l.track_id ORDER BY time_ms LIMIT 1)"""):
        out.setdefault(row["track_id"], {})["best"] = {"ms": row["time_ms"], "name": row["name"]}
    for row in db.query("SELECT track_id, MIN(time_ms) AS ms FROM lap_times WHERE user_id = ? GROUP BY track_id", (uid,)):
        out.setdefault(row["track_id"], {})["mine"] = row["ms"]
    return out


@bp.route("/")
@login_required
def lobby():
    s = store()
    me = current_user()
    tracks = {tid: {**{k: t[k] for k in ("id", "name", "unit", "description", "length_m", "laps", "points", "width")},
                    "map": bool(t.get("map"))}
              for tid, t in s.tracks.items()}
    game.touch(me["id"], me["name"])
    stats = player_stats(me["id"])
    prof = progress.profile(me["id"])
    return render_template("lobby.html", cars=s.cars, tracks=tracks,
                           tournaments=[{"id": t["id"], "name": t["name"]} for t in s.tournaments.values()],
                           stats=stats, records=track_records(me["id"]),
                           look=progress.look(me["id"]),
                           onboard=prof["number"] is None and stats["laps"] == 0 and stats["races"] == 0,
                           screen=request.args.get("tela", "home"),
                           challenge=challenge_info(me["id"]),
                           notifications=progress.unseen_notifications(me["id"], mark=False),
                           medals={tid: progress.medal_targets(t) for tid, t in s.tracks.items()},
                           profile=prof,
                           season=season.summary(me["id"]))


def ago(ts):
    """'há 5 min' a partir de um datetime do SQLite (UTC)."""
    from datetime import datetime
    try:
        d = datetime.utcnow() - datetime.fromisoformat(ts)
    except (TypeError, ValueError):
        return ""
    m = int(d.total_seconds() // 60)
    return "agora" if m < 1 else f"há {m} min" if m < 60 else f"há {m // 60} h" if m < 1440 else f"há {m // 1440} d"


def activity(limit=6):
    """Últimos acontecimentos: melhores voltas recentes (com recorde da pista) e vitórias online."""
    s = store()
    out = []
    recs = {r["track_id"]: r["ms"] for r in db.query("SELECT track_id, MIN(time_ms) AS ms FROM lap_times GROUP BY track_id")}
    for r in db.query("""SELECT u.name, l.track_id, MIN(l.time_ms) AS ms, MAX(l.created_at) AS at FROM lap_times l
                         JOIN users u ON u.id = l.user_id WHERE l.created_at >= datetime('now', '-3 days')
                         GROUP BY l.user_id, l.track_id ORDER BY at DESC LIMIT ?""", (limit,)):
        t = s.tracks.get(r["track_id"])
        if not t:
            continue
        rec = recs.get(r["track_id"]) == r["ms"]
        out.append({"at": r["at"], "icon": "🏆" if rec else "⏱",
                    "text": f'{r["name"]} {"tem o recorde" if rec else "fez"} {progress.fmt(r["ms"])} no {t["name"]}'})
    for r in db.query("""SELECT u.name, r.track_id, r.players, r.created_at AS at FROM race_results r JOIN users u ON u.id = r.user_id
                         WHERE r.position = 1 AND r.players >= 2 AND r.created_at >= datetime('now', '-3 days')
                         ORDER BY r.id DESC LIMIT ?""", (limit,)):
        t = s.tracks.get(r["track_id"])
        out.append({"at": r["at"], "icon": "🏁", "text": f'{r["name"]} venceu {r["players"]} pilotos no {t["name"] if t else r["track_id"]}'})
    out.sort(key=lambda x: x["at"], reverse=True)
    return [{**x, "ago": ago(x["at"])} for x in out[:limit]]


@bp.route("/api/live")
@login_required
def api_live():
    """Lobby ao vivo: quem está online, salas abertas e atividade recente (consultado a cada poucos segundos)."""
    me = current_user()
    game.touch(me["id"], me["name"])
    return jsonify(online=[o for o in game.online() if o["id"] != me["id"]], rooms=game.list_rooms(),
                   feed=activity(), notifications=progress.unseen_notifications(me["id"], mark=False))


@bp.route("/api/notifications/seen", methods=["POST"])
@login_required
def api_notifications_seen():
    db.execute("UPDATE notifications SET seen = 1 WHERE user_id = ? AND seen = 0", (current_user()["id"],))
    return jsonify(ok=True)


def challenge_info(uid):
    ch = progress.weekly_challenge()
    if not ch:
        return None
    rows = progress.challenge_ranking(ch, 10)
    mine = next((i + 1 for i, r in enumerate(rows) if r["id"] == uid), None)
    s = store()
    return {**ch, "track_name": s.tracks[ch["track"]]["name"],
            "car_name": f'{s.cars[ch["car"]]["brand"]} {s.cars[ch["car"]]["model"]}',
            "rows": [{"name": r["name"], "best": r["best"], "me": r["id"] == uid} for r in rows], "mine": mine}


@bp.route("/garage")
@login_required
def garage():
    return redirect(url_for("main.lobby", tela="garagem"))


@bp.route("/race/<room_id>")
@login_required
def race(room_id):
    room = game.get_room(room_id)
    if room is None:
        return redirect(url_for("main.lobby"))
    s = store()
    me = current_user()
    car_id = request.args.get("car")
    if room.challenge:
        car_id = room.challenge["car"]
    if car_id not in s.cars:
        car_id = next(iter(s.cars), None)
    if car_id is None:
        abort(503, "Nenhum carro cadastrado em content/cars/")
    track = s.tracks[room.track_id]
    rec = db.query("SELECT time_ms FROM lap_times WHERE track_id = ? ORDER BY time_ms LIMIT 1", (room.track_id,), one=True)
    mine = db.query("SELECT MIN(time_ms) AS b FROM lap_times WHERE track_id = ? AND user_id = ?",
                    (room.track_id, me["id"]), one=True)["b"]
    comp = {
        "me": me["id"], "ghosts": progress.ghost_list(room.track_id, me["id"]),
        "sectors": progress.sector_bests(me["id"], room.track_id),
        "record": rec["time_ms"] if rec else None, "mine": mine,
        "medals": progress.medal_targets(track), "look": progress.look(me["id"]),
        "season": {k: v for k, v in season.summary(me["id"]).items() if k in ("n", "level", "into", "need", "featured")},
    }
    return render_template("race.html", room=room.public(), track=track, cars=s.cars, car_id=car_id, comp=comp)


@bp.route("/api/ghosts/<track_id>/<int:user_id>")
@login_required
def api_ghost(track_id, user_id):
    g = progress.ghost_data(track_id, user_id)
    return jsonify(g) if g else (jsonify(error="sem fantasma"), 404)


@bp.route("/api/notifications")
@login_required
def api_notifications():
    return jsonify(progress.unseen_notifications(current_user()["id"]))


@bp.route("/profile", methods=["GET", "POST"])
@login_required
def profile_page():
    me = current_user()
    stats = progress.user_stats(me["id"])
    achs = progress.achievements(stats)
    owned = season.owned(me["id"])
    paints = progress.paints(stats, owned)
    s_titles = [x["title"] for x in owned if x["kind"] == "title"]
    tags = [x for x in owned if x["kind"] == "tag"]
    plates = [x for x in owned if x["kind"] == "plate"]
    if request.method == "POST":
        data = request.get_json(silent=True) or request.form
        progress.ensure_profile(me["id"])
        paint = data.get("paint")
        if paint is not None and any(p["id"] == paint and p["unlocked"] for p in paints):
            db.execute("UPDATE profiles SET paint = ? WHERE user_id = ?", (paint, me["id"]))
        if "number" in data:
            try:
                n = int(data["number"]) if str(data["number"]).strip() else None
            except ValueError:
                n = None
            if n is None or 1 <= n <= 99:
                db.execute("UPDATE profiles SET number = ? WHERE user_id = ?", (n, me["id"]))
        if "title" in data:
            t = data.get("title") or None
            if t is None or t in s_titles or any(a["title"] == t and a["done"] for a in achs):
                db.execute("UPDATE profiles SET title = ? WHERE user_id = ?", (t, me["id"]))
        for col, opts in (("tag", tags), ("plate", plates)):
            if col in data:
                v = data.get(col) or None
                if v is None or any(x["id"] == v for x in opts):
                    db.execute(f"UPDATE profiles SET {col} = ? WHERE user_id = ?", (v, me["id"]))
        return jsonify(ok=True, profile=progress.profile(me["id"]))
    s = store()
    tracks = [{"id": tid, "name": t["name"], "best": stats["best"].get(tid), "medal": stats["medals"].get(tid),
               "targets": progress.medal_targets(t), "record": tid in stats["records"]} for tid, t in s.tracks.items()]
    fav = s.cars.get(stats["fav_car"]) if stats["fav_car"] else None
    return render_template("profile.html", stats=stats, achs=achs, paints=paints, tracks=tracks,
                           fav=fav, profile=progress.profile(me["id"]), medal_names=progress.MEDAL_NAMES,
                           s_titles=s_titles, tags=tags, plates=plates)


@bp.route("/season")
@login_required
def season_page():
    me = current_user()
    info = season.summary(me["id"])
    owned_ids = {x["id"] for x in season.owned(me["id"])}
    rewards = [{**r, "owned": r["id"] in owned_ids} for r in season.track_rewards(info["n"])]
    return render_template("season.html", s=info, rewards=rewards, levels=season.LEVELS,
                           ranking=season.ranking(info["n"], 10), me_id=me["id"],
                           champs=[season.reward(info["n"], "champ", i)["name"] for i in range(3)],
                           xp_rules={"lap": season.LAP_XP, "clean": season.CLEAN_XP, "pb": season.PB_XP,
                                     "record": season.RECORD_XP, "daily": season.XP_DAILY, "weekly": season.XP_WEEKLY,
                                     "cap": season.LAP_CAP})


@bp.route("/api/rooms", methods=["GET", "POST"])
@login_required
def api_rooms():
    if request.method == "GET":
        return jsonify(game.list_rooms())
    data = request.get_json(silent=True) or request.form
    track_id = data.get("track")
    challenge = None
    if data.get("challenge"):
        challenge = progress.weekly_challenge()
        track_id = challenge["track"] if challenge else None
    if track_id not in store().tracks:
        return jsonify(error="Pista inválida"), 400
    laps = max(1, min(int(data.get("laps", store().tracks[track_id]["laps"])), 20))
    room = game.create_room(track_id, laps, solo=bool(data.get("solo")), host_id=current_user()["id"],
                            challenge=challenge)
    car = challenge["car"] if challenge else data.get("car")
    return jsonify(id=room.id, url=url_for("main.race", room_id=room.id, car=car))


@bp.route("/tracks/<track_id>")
@login_required
def track_ranking(track_id):
    track = store().tracks.get(track_id) or abort(404)
    rows = db.query(
        """SELECT u.name, l.car_id, MIN(l.time_ms) AS best, COUNT(*) AS laps
           FROM lap_times l JOIN users u ON u.id = l.user_id
           WHERE l.track_id = ? GROUP BY l.user_id ORDER BY best LIMIT 50""",
        (track_id,),
    )
    targets = progress.medal_targets(track)
    rows = [{**dict(r), "medal": progress.medal_for(track, r["best"])} for r in rows]
    return render_template("ranking.html", track=track, rows=rows, cars=store().cars,
                           targets=targets, medal_names=progress.MEDAL_NAMES)


def tournament_standings(t):
    """Formato contra-relógio: em cada etapa vale a melhor volta do piloto dentro do período."""
    totals = {}
    stages = []
    for st in t["stages"]:
        rows = db.query(
            """SELECT u.id, u.name, MIN(l.time_ms) AS best
               FROM lap_times l JOIN users u ON u.id = l.user_id
               WHERE l.track_id = ? AND date(l.created_at) BETWEEN ? AND ?
               GROUP BY u.id ORDER BY best""",
            (st["track"], st["start"], st["end"]),
        )
        stage_rows = []
        for i, r in enumerate(rows):
            pts = t["points"][i] if i < len(t["points"]) else 0
            stage_rows.append({"name": r["name"], "best": r["best"], "points": pts})
            acc = totals.setdefault(r["id"], {"name": r["name"], "points": 0, "stages": 0})
            acc["points"] += pts
            acc["stages"] += 1
        today = date.today().isoformat()
        status = "aberta" if st["start"] <= today <= st["end"] else ("encerrada" if today > st["end"] else "em breve")
        stages.append({**st, "rows": stage_rows, "status": status})
    standings = sorted(totals.values(), key=lambda x: -x["points"])
    return standings, stages


@bp.route("/tournaments")
@login_required
def tournaments():
    return render_template("tournaments.html", tournaments=store().tournaments)


@bp.route("/tournaments/<tid>")
@login_required
def tournament(tid):
    t = store().tournaments.get(tid) or abort(404)
    standings, stages = tournament_standings(t)
    return render_template("tournament.html", t=t, standings=standings, stages=stages,
                           tracks=store().tracks)


@bp.route("/content/img/<path:filename>")
@login_required
def content_image(filename):
    return send_from_directory(Path(current_app.config["CONTENT_DIR"]) / "tracks" / "img", filename)


_GZ_CACHE = {}   # (caminho, data de modificação) -> bytes comprimidos


@bp.route("/content/cars/models/<path:filename>")
@login_required
def car_model(filename):
    """Modelo 3D do carro. Vai comprimido (gzip) quando o navegador aceita: a geometria encolhe
    perto de 60% e o carro completo aparece bem antes. A versão comprimida fica em memória."""
    folder = Path(current_app.config["CONTENT_DIR"]) / "cars" / "models"
    path = (folder / filename).resolve()
    if "gzip" not in request.headers.get("Accept-Encoding", "") or folder.resolve() not in path.parents             or path.suffix != ".glb" or not path.is_file():
        return send_from_directory(folder, filename, mimetype="model/gltf-binary", max_age=86400)
    key = (str(path), path.stat().st_mtime)
    data = _GZ_CACHE.get(key)
    if data is None:
        data = gzip.compress(path.read_bytes(), compresslevel=6)
        if len(_GZ_CACHE) > 32:
            _GZ_CACHE.clear()
        _GZ_CACHE[key] = data
    resp = Response(data, mimetype="model/gltf-binary")
    resp.headers["Content-Encoding"] = "gzip"
    resp.headers["Vary"] = "Accept-Encoding"
    resp.cache_control.max_age = 86400
    resp.cache_control.private = True
    resp.set_etag(f"{int(key[1])}-{len(data)}")
    return resp.make_conditional(request)


# ------------------------------------------------------------ trilha sonora (content/music/menu e /race)
# Os arquivos ficam fora do git (ver .gitignore) e só quem está logado consegue baixá-los.
MUSIC_KINDS = ("menu", "race")
MUSIC_EXT = {".mp3", ".ogg", ".oga", ".opus", ".m4a", ".aac", ".wav", ".flac", ".webm"}


def music_title(stem):
    """'03 - Bad_to_the_Bone' -> 'Bad to the Bone'."""
    import re
    t = re.sub(r"^[\s\d._-]*\d+[\s._-]+", "", stem).replace("_", " ").strip()
    return t or stem


@bp.route("/api/music")
@login_required
def api_music():
    root = Path(current_app.config["CONTENT_DIR"]) / "music"
    out = {}
    for kind in MUSIC_KINDS:
        d = root / kind
        files = sorted(p for p in d.iterdir() if p.is_file() and p.suffix.lower() in MUSIC_EXT) if d.is_dir() else []
        out[kind] = [{"url": url_for("main.music_file", kind=kind, filename=p.name), "title": music_title(p.stem)}
                     for p in files]
    resp = jsonify(out)
    resp.cache_control.no_store = True
    return resp


@bp.route("/music/<kind>/<path:filename>")
@login_required
def music_file(kind, filename):
    if kind not in MUSIC_KINDS or Path(filename).suffix.lower() not in MUSIC_EXT:
        abort(404)
    return send_from_directory(Path(current_app.config["CONTENT_DIR"]) / "music" / kind, filename, max_age=86400)


@bp.route("/api/tracks/<track_id>/map")
@login_required
def track_map(track_id):
    from .content import load_map
    data = load_map(track_id)
    if data is None:
        abort(404)
    resp = jsonify(data)
    resp.cache_control.max_age = 3600
    return resp


@bp.route("/api/tracks/<track_id>/landcover.png")
@login_required
def track_landcover(track_id):
    if track_id not in store().tracks:
        abort(404)
    resp = send_from_directory(store().root / "tracks" / "maps", f"{track_id}.landcover.png")
    resp.cache_control.max_age = 3600
    return resp


@bp.route("/status")
@login_required
def status():
    s = store()
    return render_template("status.html", s=s)


@bp.app_template_filter("laptime")
def laptime(ms):
    if ms is None:
        return "—"
    ms = int(ms)
    return f"{ms // 60000}:{(ms // 1000) % 60:02d}.{ms % 1000:03d}"


# ------------------------------------------------------------ admin: recordes em análise (anticheat)
def is_admin(user):
    return bool(user) and (user["email"] or "").lower() in current_app.config.get("ADMIN_EMAILS", [])


@bp.route("/admin/reviews", methods=["GET", "POST"])
@login_required
def admin_reviews():
    me = current_user()
    if not is_admin(me):
        abort(404)
    s = store()
    if request.method == "POST":
        rid, action = request.form.get("id", type=int), request.form.get("action")
        r = db.query("SELECT r.*, u.name FROM lap_reviews r JOIN users u ON u.id = r.user_id WHERE r.id = ?", (rid,), one=True)
        if r and action in ("approve", "reject"):
            tname = s.tracks.get(r["track_id"], {}).get("name", r["track_id"])
            if action == "approve":
                import json
                progress.record_lap(r["user_id"], r["name"], r["track_id"], r["car_id"], r["time_ms"],
                                    json.loads(r["sectors"] or "[]") or None, bool(r["clean"]),
                                    json.loads(r["ghost"] or "null"))
                text = f"Seu tempo de {r['time_ms'] / 1000:.3f}s no {tname} foi conferido e entrou nos recordes!"
            else:
                text = f"Seu tempo de {r['time_ms'] / 1000:.3f}s no {tname} não foi aprovado na conferência de recordes."
            db.execute("INSERT INTO notifications (user_id, text) VALUES (?, ?)", (r["user_id"], text))
            db.execute("DELETE FROM lap_reviews WHERE id = ?", (rid,))
        return redirect(url_for("main.admin_reviews"))
    rows = db.query("""SELECT r.id, r.track_id, r.car_id, r.time_ms, r.record_ms, r.created_at, u.name
                       FROM lap_reviews r JOIN users u ON u.id = r.user_id ORDER BY r.created_at""")
    items = [{**dict(r), "track": s.tracks.get(r["track_id"], {}).get("name", r["track_id"]),
              "car": (lambda c: f"{c['brand']} {c['model']}" if c else r["car_id"])(s.cars.get(r["car_id"])),
              "better": (1 - r["time_ms"] / r["record_ms"]) * 100 if r["record_ms"] else None} for r in rows]
    return render_template("admin_reviews.html", items=items)
