"""Passe da temporada: temporadas de 8 semanas, 40 níveis, XP por jogar e por missões diárias/semanais,
recompensas visuais (pinturas, cor do nome, placas de número e títulos) e ranking com título de campeão.

Tudo é grátis e só visual: nada muda o desempenho do carro. As recompensas são calculadas a partir do XP
de cada temporada (tabela season_xp), então o que foi ganho fica para sempre, mesmo depois que ela acaba.
"""
import random
from datetime import date, timedelta

from . import db
from .content import store

# ---------------------------------------------------------------- calendário
BASE = date(2026, 11, 30)        # segunda-feira em que começa a Temporada 1
WEEKS = 8
LEVELS = 40
XP_PER_LEVEL = 600            # ~24 mil XP para fechar: quem joga 3x por semana chega lá


def season_of(day=None):
    day = day or date.today()
    k = max(0, (day - BASE).days // (WEEKS * 7))
    start = BASE + timedelta(weeks=WEEKS * k)
    end = start + timedelta(weeks=WEEKS) - timedelta(days=1)
    tracks = sorted(store().tracks)
    featured = tracks[k % len(tracks)] if tracks else None
    tname = store().tracks[featured]["name"] if featured else ""
    return {"n": k + 1, "start": start, "end": end, "featured": featured, "featured_name": tname,
            "name": f"Temporada {k + 1}", "days_left": max(0, (end - (day or date.today())).days + 1)}


def level_of(xp):
    lv = min(LEVELS, xp // XP_PER_LEVEL)
    into = xp - lv * XP_PER_LEVEL if lv < LEVELS else XP_PER_LEVEL
    return {"level": lv, "into": into, "need": XP_PER_LEVEL, "xp": xp}


# ---------------------------------------------------------------- recompensas
PAINT_POOL = [
    ("Azul Petróleo", "#0f5e6e"), ("Verde Contêiner", "#2f7d3a"), ("Amarelo Guindaste", "#f2b705"),
    ("Vermelho Boia", "#e03a1e"), ("Laranja Colete", "#ff7a00"), ("Azul Marinho", "#14284b"),
    ("Turquesa", "#18b6b0"), ("Vinho", "#6d1a2a"), ("Areia", "#d9c49a"), ("Verde Oliva", "#6b7a2a"),
    ("Rosa Pôr do Sol", "#ff6f91"), ("Azul Céu", "#4fa6ff"), ("Lima", "#a6e22e"), ("Cobre", "#b8643a"),
    ("Grafite", "#3a3d42"), ("Branco Pérola", "#f4f1ea"), ("Ciano Elétrico", "#00e5ff"), ("Magenta", "#d4148f"),
    ("Bronze Naval", "#8c6a3a"), ("Verde Água", "#58d6a8"), ("Mostarda", "#c99a12"),
]
TAG_POOL = [("Dourado", "#ffd54a"), ("Laranja", "#ff8a3d"), ("Ciano", "#4fe3ff"), ("Verde", "#6dff8a"),
            ("Rosa", "#ff6fb5"), ("Lilás", "#b98cff"), ("Vermelho", "#ff5555")]
PLATE_POOL = [("Amarela", "#ffd400", "#111111"), ("Preta", "#111111", "#ffffff"), ("Laranja", "#ff5a1f", "#ffffff"),
              ("Azul", "#1f50ff", "#ffffff"), ("Neon", "#101010", "#39ff88"), ("Vermelha", "#d90a0a", "#ffffff"),
              ("Carbono", "#26282c", "#ffd54a")]
PLATE_GOLD = ("Dourada", "#d4a72c", "#111111")

# nível -> (tipo, índice dentro da temporada)
SCHEDULE = {
    2: ("paint", 0), 4: ("tag", 0), 5: ("title", 0), 7: ("paint", 1), 10: ("plate", 0), 12: ("tag", 1),
    14: ("paint", 2), 15: ("title", 1), 18: ("plate", 1), 20: ("paint", 3), 23: ("tag", 2), 25: ("paint", 4),
    28: ("plate", 2), 30: ("title", 2), 33: ("paint", 5), 36: ("tag", 3), 38: ("paint", 6), 40: ("title", 3),
}
TITLES = ["Novato da T{n}", "Piloto da Temporada {n}", "Veterano da Temporada {n}", "Elite da Temporada {n}"]
CHAMPION_TITLES = ["Campeão da Temporada {n}", "Vice da Temporada {n}", "3º da Temporada {n}"]


def reward(n, kind, i):
    """Item i do tipo kind na temporada n (determinístico: cada temporada tem suas cores)."""
    if kind == "paint":
        name, color = PAINT_POOL[(n * 7 + i * 3) % len(PAINT_POOL)]
        return {"id": f"S{n}-p{i}", "kind": "paint", "name": f"{name} T{n}", "color": color}
    if kind == "tag":
        name, color = TAG_POOL[(n * 3 + i) % len(TAG_POOL)]
        return {"id": f"S{n}-t{i}", "kind": "tag", "name": f"Nome {name}", "color": color}
    if kind == "plate":
        name, bg, fg = PLATE_GOLD if i == 2 else PLATE_POOL[(n * 2 + i) % len(PLATE_POOL)]
        return {"id": f"S{n}-n{i}", "kind": "plate", "name": f"Placa {name}", "bg": bg, "fg": fg}
    if kind == "title":
        t = TITLES[i].format(n=n)
        return {"id": f"S{n}-r{i}", "kind": "title", "name": t, "title": t}
    if kind == "champ":
        t = CHAMPION_TITLES[i].format(n=n)
        return {"id": f"S{n}-c{i}", "kind": "title", "name": t, "title": t}
    return None


def track_rewards(n):
    return [{"level": lv, **reward(n, *SCHEDULE[lv])} for lv in sorted(SCHEDULE)]


def item(item_id):
    """Resolve um id como 'S3-p2' para o item (ou None)."""
    try:
        s, rest = item_id.split("-", 1)
        n, code, i = int(s[1:]), rest[0], int(rest[1:])
    except (AttributeError, ValueError, IndexError):
        return None
    kind = {"p": "paint", "t": "tag", "n": "plate", "r": "title", "c": "champ"}.get(code)
    return reward(n, kind, i) if kind else None


def owned(uid):
    """Todos os itens de temporada do piloto (das temporadas atuais e passadas)."""
    cur = season_of()["n"]
    out = []
    for r in db.query("SELECT season, xp FROM season_xp WHERE user_id = ?", (uid,)):
        lv = level_of(r["xp"])["level"]
        out += [x for x in track_rewards(r["season"]) if x["level"] <= lv]
        if r["season"] < cur:
            pos = season_rank(r["season"], uid)
            if pos and pos <= 3:
                out.append(reward(r["season"], "champ", pos - 1))
    return out


def season_rank(n, uid):
    rows = db.query("SELECT user_id FROM season_xp WHERE season = ? AND xp > 0 ORDER BY xp DESC, user_id", (n,))
    return next((i + 1 for i, r in enumerate(rows) if r["user_id"] == uid), None)


def ranking(n, limit=10):
    rows = db.query("""SELECT u.id, u.name, s.xp FROM season_xp s JOIN users u ON u.id = s.user_id
                       WHERE s.season = ? AND s.xp > 0 ORDER BY s.xp DESC, u.id LIMIT ?""", (n, limit))
    return [{"id": r["id"], "name": r["name"], "xp": r["xp"], "level": level_of(r["xp"])["level"]} for r in rows]


def xp_of(uid, n=None):
    n = n or season_of()["n"]
    r = db.query("SELECT xp FROM season_xp WHERE user_id = ? AND season = ?", (uid, n), one=True)
    return r["xp"] if r else 0


# ---------------------------------------------------------------- missões
# (id, texto, evento, alvo, xp) — {track}/{car} são sorteados por piloto e período
DAILY = [
    ("laps", "Complete {n} voltas válidas", 8),
    ("clean", "Faça {n} voltas limpas (sem encostar no muro)", 4),
    ("races", "Termine {n} corridas (treino ou online)", 2),
    ("track_laps", "Dê {n} voltas no {track}", 5),
    ("car_laps", "Dê {n} voltas com o {car}", 4),
    ("drift", "Some {n} pontos de drift", 2000),
    ("launch", "Faça {n} largada perfeita", 1),
    ("medal", "Faça {n} volta de medalha (bronze ou melhor)", 1),
]
WEEKLY = [
    ("laps", "Complete {n} voltas válidas", 40),
    ("clean", "Faça {n} voltas limpas", 20),
    ("online", "Termine {n} corridas online", 3),
    ("podium", "Suba {n} vezes ao pódio online", 2),
    ("featured", "Dê {n} voltas no {featured} (pista da temporada)", 20),
    ("drift", "Some {n} pontos de drift", 15000),
    ("draft", "Fique {n} segundos no vácuo de alguém", 45),
    ("pb", "Melhore seu recorde pessoal {n} vezes", 3),
    ("silver", "Faça {n} voltas de prata ou melhor", 5),
    ("challenge", "Dê {n} voltas no desafio da semana", 6),
    ("car_laps", "Dê {n} voltas com o {car}", 15),
]
XP_DAILY, XP_WEEKLY = 150, 400
N_DAILY, N_WEEKLY = 3, 5


def _periods(day=None):
    day = day or date.today()
    y, w, _ = day.isocalendar()
    return f"d{day.isoformat()}", f"w{y}-{w:02d}"


def missions_for(uid, day=None):
    """Missões do dia e da semana do piloto, com o progresso. Sorteio fixo por piloto e período."""
    s = store()
    tracks, cars = sorted(s.tracks), sorted(s.cars)
    se = season_of(day)
    out = []
    for period, pool, k, xp in ((_periods(day)[0], DAILY, N_DAILY, XP_DAILY), (_periods(day)[1], WEEKLY, N_WEEKLY, XP_WEEKLY)):
        rnd = random.Random(f"{uid}:{period}")
        picks = rnd.sample(pool, min(k, len(pool)))
        track = rnd.choice(tracks) if tracks else None
        car = rnd.choice(cars) if cars else None
        rows = {r["mission"]: r for r in db.query(
            "SELECT mission, progress, done FROM missions WHERE user_id = ? AND period = ?", (uid, period))}
        for mid, text, target in picks:
            key = mid + (f":{track}" if mid == "track_laps" else f":{car}" if mid == "car_laps" else "")
            r = rows.get(key)
            out.append({
                "key": key, "id": mid, "period": period, "daily": period.startswith("d"), "xp": xp, "target": target,
                "text": text.format(n=f"{target:,}".replace(",", "."), track=s.tracks[track]["name"] if track else "",
                                    car=f'{s.cars[car]["brand"]} {s.cars[car]["model"]}' if car else "",
                                    featured=se["featured_name"]),
                "track": track if mid == "track_laps" else None, "car": car if mid == "car_laps" else None,
                "progress": min(target, r["progress"]) if r else 0, "done": bool(r and r["done"]),
            })
    return out


def _amount(m, ev, ctx):
    """Quanto o evento avança a missão m."""
    mid = m["id"]
    if ev == "lap":
        clean, medal = ctx.get("clean"), ctx.get("medal")
        return {
            "laps": 1, "clean": 1 if clean else 0,
            "track_laps": 1 if ctx.get("track") == m["track"] else 0,
            "car_laps": 1 if ctx.get("car") == m["car"] else 0,
            "featured": 1 if ctx.get("track") == season_of()["featured"] else 0,
            "medal": 1 if medal else 0, "silver": 1 if medal in ("gold", "silver") else 0,
            "pb": 1 if ctx.get("pb") else 0, "challenge": 1 if ctx.get("challenge") else 0,
            "draft": min(120.0, max(0.0, float(ctx.get("draft") or 0))),
        }.get(mid, 0)
    if ev == "race":
        online = not ctx.get("solo") and ctx.get("players", 1) >= 2
        return {"races": 1, "online": 1 if online else 0,
                "podium": 1 if online and ctx.get("pos") and ctx["pos"] <= 3 else 0}.get(mid, 0)
    if ev == "drift" and mid == "drift":
        return int(ctx.get("score") or 0)
    if ev == "launch" and mid == "launch":
        return 1
    return 0


# ---------------------------------------------------------------- XP
LAP_XP, CLEAN_XP, PB_XP, RECORD_XP = 20, 10, 40, 100
MEDAL_XP = {"gold": 60, "silver": 40, "bronze": 20}
LAP_CAP = 80                     # depois de 80 voltas no dia, cada volta vale só 5 XP (sem farm)


def add_xp(uid, amount, n=None):
    """Soma XP e devolve o total novo (soma e leitura na mesma instrução: dois eventos juntos não se atropelam)."""
    n = n or season_of()["n"]
    row = db.execute_one("""INSERT INTO season_xp (user_id, season, xp) VALUES (?, ?, ?)
                            ON CONFLICT(user_id, season) DO UPDATE SET xp = xp + excluded.xp
                            RETURNING xp""", (uid, n, int(amount)))
    return row["xp"] if row else xp_of(uid, n)


def event(uid, ev, **ctx):
    """Registra um evento de jogo: dá XP, avança missões e devolve o que aconteceu (para os avisos na tela)."""
    se = season_of()
    gain, notes, items = 0, [], []

    def add(label, xp):
        nonlocal gain
        if xp:
            gain += xp
            items.append([label, xp])
    if ev == "lap":
        today = db.query("SELECT COUNT(*) AS c FROM lap_times WHERE user_id = ? AND date(created_at) = date('now')",
                         (uid,), one=True)["c"]
        k = 1.5 if ctx.get("track") == se["featured"] else 1
        if today > LAP_CAP:
            add("Volta (limite do dia)", 5)
        else:
            add("Volta válida" + (" · pista da temporada" if k > 1 else ""), int(LAP_XP * k))
            if ctx.get("clean"):
                add("Volta limpa", int(CLEAN_XP * k))
        if ctx.get("pb"):
            add("Recorde pessoal", PB_XP)
            m = ctx.get("medal")
            if m:
                add({"gold": "Medalha de ouro", "silver": "Medalha de prata", "bronze": "Medalha de bronze"}[m], MEDAL_XP[m])
        if ctx.get("record"):
            add("Recorde da pista", RECORD_XP)
    elif ev == "race":
        online = not ctx.get("solo") and ctx.get("players", 1) >= 2
        if ctx.get("pos"):
            if online:
                add("Corrida online", 60)
                add(f"{ctx['pos']}º lugar", {1: 120, 2: 80, 3: 50}.get(ctx["pos"], 0))
            else:
                add("Treino completo", 30)
    # missões
    for m in missions_for(uid):
        if m["done"]:
            continue
        inc = _amount(m, ev, ctx)
        if not inc:
            continue
        prog = min(m["target"], m["progress"] + inc)
        done = prog >= m["target"]
        db.execute("""INSERT INTO missions (user_id, period, mission, progress, done) VALUES (?, ?, ?, ?, ?)
                      ON CONFLICT(user_id, period, mission) DO UPDATE SET progress = excluded.progress, done = excluded.done""",
                   (uid, m["period"], m["key"], prog, 1 if done else 0))
        if done:
            add("Missão: " + m["text"], m["xp"])
            notes.append(f"Missão concluída: {m['text']} (+{m['xp']} XP)")
    # "antes" sai do total devolvido pela própria soma: se dois eventos chegam juntos (volta + drift),
    # cada um vê só a sua parte e a subida de nível é contada uma vez só
    after = add_xp(uid, gain, se["n"]) if gain else xp_of(uid, se["n"])
    before = after - gain
    lv0, lv1 = level_of(before)["level"], level_of(after)["level"]
    unlocked = [x for x in track_rewards(se["n"]) if lv0 < x["level"] <= lv1]
    if lv1 > lv0:
        text = f"Você chegou ao nível {lv1} da {se['name']}!"
        if unlocked:
            text += " Ganhou: " + ", ".join(x["name"] for x in unlocked) + ". Equipe no seu perfil."
        db.execute("INSERT INTO notifications (user_id, text) VALUES (?, ?)", (uid, text))
    return {"gain": gain, "missions": notes, "items": items, "level": lv1, "up": lv1 > lv0,
            "rewards": [x["name"] for x in unlocked], "reward_items": unlocked,
            **{k: v for k, v in level_of(after).items() if k != "level"}}


def summary(uid):
    """Resumo para o lobby e a página da temporada."""
    se = season_of()
    xp = xp_of(uid, se["n"])
    return {**{k: (v.isoformat() if isinstance(v, date) else v) for k, v in se.items()}, **level_of(xp),
            "missions": missions_for(uid), "rank": season_rank(se["n"], uid)}

