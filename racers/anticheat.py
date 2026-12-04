"""Verificações do servidor contra trapaça, pensadas para não atrapalhar quem joga limpo.

A física roda no navegador (é o que deixa o carro responsivo), então o servidor não refaz a simulação:
ele confere se o que chegou é *fisicamente possível* para aquele carro naquela pista, com folga para
lag e diferenças de arredondamento. Nada aqui expulsa ninguém: uma volta impossível só não vale, e um
recorde bom demais vai para análise de um admin em vez de entrar direto.
"""
import math
import threading
import time

# ------------------------------------------------------------------ física de referência (igual a static/js/physics.js)


def max_speed(car):
    """Velocidade máxima do carro (m/s), como em physics.js, com folga para vácuo, largada e descida."""
    stats = (car or {}).get("stats") or {}
    base = 36 + float(stats.get("speed", 10)) * 1.5
    return base * 1.25 + 4


def limits(car):
    """Curva máxima (m/s²) e giro máximo (rad/s) do carro, como em physics.js, com folga."""
    st = (car or {}).get("stats") or {}
    g = lambda k: float(st.get(k, 5))
    latg = 13 + g("grip") * 0.9 + g("handling") * 0.5
    turn = 1.9 + g("handling") * 0.07
    return {"lat": latg * 1.55 + 2, "turn": turn * 1.25 + 0.3}


def car_min_lap_ms(track, car):
    """Volta impossível de bater: a pista inteira na velocidade máxima (com folga), sem frear."""
    return track["length_m"] / max_speed(car) * 1000


# ------------------------------------------------------------------ traçado da pista (Catmull-Rom fechada, como no cliente)
_paths = {}


def _path(track):
    """Linha central densa (um ponto a cada ~2 m) a partir dos pontos de controle da pista."""
    key = (track["id"], len(track["points"]))
    if key in _paths:
        return _paths[key]
    P = [(p[0], p[2]) for p in track["points"]]
    n = len(P)
    out = []
    for i in range(n):
        p0, p1, p2, p3 = P[(i - 1) % n], P[i], P[(i + 1) % n], P[(i + 2) % n]
        seg = math.dist(p1, p2)
        steps = max(2, int(seg / 2))
        for s in range(steps):
            t = s / steps
            t2, t3 = t * t, t * t * t
            out.append(tuple(0.5 * ((2 * p1[k]) + (-p0[k] + p2[k]) * t + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2
                                    + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t3) for k in (0, 1)))
    _paths[key] = out
    return out


def _dist_seg(px, pz, a, b):
    ax, az = a
    bx, bz = b
    dx, dz = bx - ax, bz - az
    L = dx * dx + dz * dz or 1e-9
    t = max(0.0, min(1.0, ((px - ax) * dx + (pz - az) * dz) / L))
    return math.hypot(px - (ax + t * dx), pz - (az + t * dz))


def dist_to_center(path, x, z, hint=None):
    """Distância (m) do ponto à linha central. hint = índice aproximado (acelera a busca)."""
    n = len(path)
    rng = range(n) if hint is None else (i % n for i in range(hint - 60, hint + 60))
    best, bi = 1e9, 0
    for i in rng:
        d = _dist_seg(x, z, path[i], path[(i + 1) % n])
        if d < best:
            best, bi = d, i
    if hint is not None and best > 40:          # o "hint" estava longe: procura em tudo
        return dist_to_center(path, x, z)
    return best, bi


# ------------------------------------------------------------------ volta
def check_lap(track, car, trace, ms):
    """Confere a trajetória de uma volta: [[t_ms, x, z, rumo, u], ...] (u = progresso 0..1).

    Devolve (ok, motivo). ok=False só para o que é impossível ou corte claro de pista; o cliente
    honesto também marca a volta como inválida nesses casos, então quem joga limpo não sente nada.
    """
    if not isinstance(trace, list) or len(trace) < max(8, ms / 1000 * 4):
        return False, "trajetória incompleta"
    try:
        pts = [(float(p[0]), float(p[1]), float(p[2]), float(p[4])) for p in trace]
    except (TypeError, ValueError, IndexError):
        return False, "trajetória inválida"
    if abs(pts[-1][0] - ms) > 1500 or pts[0][0] > 1500:
        return False, "trajetória não bate com o tempo"
    if ms < car_min_lap_ms(track, car):
        return False, "rápida demais para o carro"
    vmax = max_speed(car)
    path = _path(track)
    half = track["width"] / 2 + 2.4 + 2.0            # mesma regra do cliente (carro todo fora da zebra) com 2 m de folga
    L = track["length_m"]
    jumps, off, run, worst, covered = 0, 0.0, 0.0, 0.0, set()
    hint = None
    for i, (t, x, z, u) in enumerate(pts):
        if i:
            pt, px, pz, pu = pts[i - 1]
            dt = (t - pt) / 1000
            if dt <= 0:
                return False, "trajetória fora de ordem"
            if math.hypot(x - px, z - pz) > vmax * dt + 6:       # teletransporte / velocidade impossível
                jumps += 1
            if (u - pu) * L > vmax * dt + 25:                     # progresso que pula pedaço da pista
                jumps += 1
        d, hint = dist_to_center(path, x, z, hint)
        if d > half and i:
            step_s = (t - pts[i - 1][0]) / 1000
            off += step_s
            run += step_s
            worst = max(worst, run)
        elif d <= half:
            run = 0.0
        if 0 <= u <= 1:
            covered.add(int(u * 20))                               # 20 trechos de 5%
    if jumps > 2:                                                  # 1–2 picos de lag são tolerados
        return False, "movimento impossível"
    # curva: em janelas de ~0,25 s. Não há checagem de aceleração de propósito: quando o navegador engasga,
    # a física anda menos que o relógio e a velocidade "salta" depois (falso positivo em PC fraco). Uma
    # travada só *diminui* o giro aparente, então esta checagem não pune ninguém por isso.
    lim, k = limits(car), 5
    hs = [float(p[3]) for p in trace]
    turn_bad = 0
    for i in range(k, len(pts)):
        dt = (pts[i][0] - pts[i - k][0]) / 1000
        if dt <= 0.05:
            continue
        d = sum(math.hypot(pts[j][1] - pts[j - 1][1], pts[j][2] - pts[j - 1][2]) for j in range(i - k + 1, i + 1))
        v = d / dt
        dh = (hs[i] - hs[i - k] + math.pi) % (2 * math.pi) - math.pi
        w = abs(dh) / dt
        if v > 3 and (w > lim["turn"] or v * w > lim["lat"]):
            turn_bad += 1
    if turn_bad > 4:
        return False, "curva impossível para o carro"
    if len(covered) < 18:
        return False, "não passou pela pista toda"
    if worst > 2.5 or off > 6.0:                                   # o cliente invalida com 1,5 s seguidos / 4 s no total
        return False, "saiu da pista"
    return True, ""


def suspicious_record(ms, current_record_ms):
    """Recorde de pista bom demais para entrar direto (vai para análise de um admin)."""
    return current_record_ms is not None and ms < current_record_ms * 0.95


# ------------------------------------------------------------------ progresso na corrida online e drift
def clamp_progress(car, track, new_progress, go_wall, now=None):
    """O progresso informado pelo navegador nunca passa do que o carro percorreria na velocidade máxima
    desde a largada (+30 m). Não depende da frequência das mensagens, então não acumula folga."""
    if go_wall is None:
        return min(new_progress, 30 / track["length_m"])
    elapsed = max(0.0, (now or time.time()) - go_wall)
    return min(new_progress, (max_speed(car) * elapsed + 30) / track["length_m"])


def clamp_drift(player, score, now=None):
    """Pontos de drift possíveis desde o último envio (~3.500 pontos/s no máximo, como na física)."""
    now = now or time.time()
    last = getattr(player, "_drift_t", None)
    player._drift_t = now
    if last is None:
        return min(score, 20000)
    return min(score, int((now - last) * 3500))


# ------------------------------------------------------------------ login
_fails = {}
_fail_lock = threading.Lock()
MAX_FAILS, WINDOW = 6, 600


def login_blocked(key):
    with _fail_lock:
        ts = [t for t in _fails.get(key, []) if time.time() - t < WINDOW]
        _fails[key] = ts
        return len(ts) >= MAX_FAILS


def login_failed(key):
    with _fail_lock:
        _fails.setdefault(key, []).append(time.time())


def login_ok(key):
    with _fail_lock:
        _fails.pop(key, None)
