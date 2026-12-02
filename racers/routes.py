from datetime import date
from pathlib import Path

from flask import (Blueprint, abort, current_app, jsonify, redirect, render_template,
                   request, send_from_directory, url_for)

from . import db, game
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
    tracks = {tid: {k: t[k] for k in ("id", "name", "unit", "description", "length_m", "laps", "points", "width")}
              for tid, t in s.tracks.items()}
    return render_template("lobby.html", cars=s.cars, tracks=tracks,
                           tournaments=[{"id": t["id"], "name": t["name"]} for t in s.tournaments.values()],
                           stats=player_stats(me["id"]), records=track_records(me["id"]),
                           screen=request.args.get("tela", "home"))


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
    car_id = request.args.get("car")
    if car_id not in s.cars:
        car_id = next(iter(s.cars), None)
    if car_id is None:
        abort(503, "Nenhum carro cadastrado em content/cars/")
    return render_template("race.html", room=room.public(), track=s.tracks[room.track_id],
                           cars=s.cars, car_id=car_id)


@bp.route("/api/rooms", methods=["GET", "POST"])
@login_required
def api_rooms():
    if request.method == "GET":
        return jsonify(game.list_rooms())
    data = request.get_json(silent=True) or request.form
    track_id = data.get("track")
    if track_id not in store().tracks:
        return jsonify(error="Pista inválida"), 400
    laps = max(1, min(int(data.get("laps", store().tracks[track_id]["laps"])), 20))
    room = game.create_room(track_id, laps, solo=bool(data.get("solo")), host_id=current_user()["id"])
    return jsonify(id=room.id, url=url_for("main.race", room_id=room.id, car=data.get("car")))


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
    return render_template("ranking.html", track=track, rows=rows, cars=store().cars)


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


@bp.route("/content/cars/models/<path:filename>")
@login_required
def car_model(filename):
    return send_from_directory(Path(current_app.config["CONTENT_DIR"]) / "cars" / "models", filename,
                               mimetype="model/gltf-binary", max_age=86400)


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
