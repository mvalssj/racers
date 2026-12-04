"""Carrega carros, pistas e torneios a partir de arquivos JSON em content/.

Cada arquivo é um item; o nome do arquivo (sem .json) é o id.
Os arquivos são relidos automaticamente quando mudam, sem reiniciar o servidor.
Erros de validação não derrubam o jogo: o item é ignorado e aparece em /status.
"""
import json
import math
import threading
from datetime import date
from pathlib import Path

BODY_TYPES = {"hatch", "sedan", "suv", "pickup", "coupe", "van"}
STAT_KEYS = ("speed", "acceleration", "handling", "grip")
STAT_BUDGET = 28  # soma máxima dos 4 atributos, para manter o equilíbrio

_store = None
_projections = {}
_extra_buildings = {}   # prédios desenhados à mão (o que o OSM não tem), em lat/lng   # id da pista -> (função lat/lng -> metros, escala)


class ContentError(ValueError):
    pass


def _require(data, key, kind, where):
    if key not in data:
        raise ContentError(f"{where}: campo obrigatório '{key}' ausente")
    if not isinstance(data[key], kind):
        raise ContentError(f"{where}: campo '{key}' tem tipo inválido")
    return data[key]


# faixas largas o bastante para caminhão-trator (cavalo mecânico) também caber
DIMENSION_KEYS = {"length": (2.5, 7.5), "width": (1.4, 2.6), "height": (1.0, 4.2),
                  "wheelbase": (1.8, 4.5), "wheel_radius": (0.25, 0.6), "front_overhang": (0.4, 1.5),
                  "tire_width": (0.12, 0.35)}
ENGINE_TYPES = ("gasoline", "diesel", "electric")
DETAIL_KEYS = {"rims", "rear_light_bar", "roof_spoiler", "floating_roof", "roof_color", "mirror_color"}


def validate_car(cid, d, models_dir=None):
    w = f"cars/{cid}.json"
    for k in ("brand", "model", "owner", "story"):
        _require(d, k, str, w)
    body = d.get("body", "hatch")
    if body not in BODY_TYPES:
        raise ContentError(f"{w}: body '{body}' inválido (use {', '.join(sorted(BODY_TYPES))})")
    stats = _require(d, "stats", dict, w)
    for k in STAT_KEYS:
        v = stats.get(k)
        if not isinstance(v, (int, float)) or not 1 <= v <= 10:
            raise ContentError(f"{w}: stats.{k} deve ser um número de 1 a 10")
    total = sum(stats[k] for k in STAT_KEYS)
    if total > STAT_BUDGET:
        raise ContentError(f"{w}: soma dos stats = {total}, máximo permitido = {STAT_BUDGET}")
    dims = d.get("dimensions", {})
    for k, v in dims.items():
        if k not in DIMENSION_KEYS:
            raise ContentError(f"{w}: dimensions.{k} desconhecido (use {', '.join(DIMENSION_KEYS)})")
        lo, hi = DIMENSION_KEYS[k]
        if not isinstance(v, (int, float)) or not lo <= v <= hi:
            raise ContentError(f"{w}: dimensions.{k} = {v} fora do intervalo {lo}–{hi} m")
    details = d.get("details", {})
    unknown = set(details) - DETAIL_KEYS
    if unknown:
        raise ContentError(f"{w}: details com campo desconhecido: {', '.join(sorted(unknown))}")
    engine = d.get("engine", {})
    if not isinstance(engine, dict):
        raise ContentError(f"{w}: engine deve ser um objeto, ex.: {{\"type\": \"electric\"}}")
    etype = engine.get("type", "gasoline")
    if etype not in ENGINE_TYPES:
        raise ContentError(f"{w}: engine.type '{etype}' inválido (use {', '.join(ENGINE_TYPES)})")
    cyl = engine.get("cylinders", 4)
    if etype != "electric" and cyl not in (2, 3, 4, 5, 6, 8, 10, 12):
        raise ContentError(f"{w}: engine.cylinders = {cyl} inválido (use 3, 4, 6, 8...)")
    model3d = d.get("model_3d")
    if model3d is not None:
        if not isinstance(model3d, dict) or not str(model3d.get("file", "")).lower().endswith(".glb"):
            raise ContentError(f"{w}: model_3d.file deve ser um arquivo .glb")
        if models_dir is not None and not (Path(models_dir) / model3d["file"]).is_file():
            # não é erro fatal: o carro usa o modelo gerado até o arquivo aparecer
            model3d = None
    return {
        "id": cid,
        "brand": d["brand"], "model": d["model"], "year": d.get("year"),
        "dimensions": dims, "details": details,
        "engine": {"type": etype, "cylinders": cyl if etype != "electric" else 0},
        "model_3d": model3d,  # renomeado para "model" no cliente
        "credit": d.get("credit", ""),
        "owner": d["owner"], "story": d["story"],
        "nickname": d.get("nickname", ""),
        "body": body,
        "color": d.get("color", "#c0392b"),
        "accent": d.get("accent", "#222222"),
        "stats": {k: stats[k] for k in STAT_KEYS},
    }


def _geo_projection(geo_points):
    """Projeção equiretangular local (boa para áreas de poucos km), centrada na média dos pontos."""
    lat0 = sum(p[0] for p in geo_points) / len(geo_points)
    lng0 = sum(p[1] for p in geo_points) / len(geo_points)
    k = 111_320.0
    return lambda p: [(p[1] - lng0) * k * math.cos(math.radians(lat0)), -(p[0] - lat0) * k]


def validate_port(d, project, scale, where):
    """Cenário portuário opcional: mar além da linha do cais, navio, guindastes, contêineres, pátio de carros."""
    port = d.get("port")
    if port is None:
        return None
    if not isinstance(port, dict):
        raise ContentError(f"{where}: port deve ser um objeto")
    if port.get("quay") is not None and (not isinstance(port["quay"], list) or len(port["quay"]) != 2):
        raise ContentError(f"{where}: port.quay deve ter 2 pontos (início e fim da linha do cais)")
    if port.get("quay") is None and not port.get("yard"):
        raise ContentError(f"{where}: terminal sem cais precisa de port.yard (polígono do pátio)")
    quay = [project(p) if project else p for p in port["quay"]] if port.get("quay") else None
    yard = port.get("yard")
    if yard:
        yard = [[round(q[0] * scale, 1), round(q[1] * scale, 1)] for q in (project(p) if project else p for p in yard)]
    return {
        "yard": yard,            # polígono onde ficam contêineres e carros (opcional)
        "water": bool(port.get("water", True)),  # False quando o mapa real já tem o mar
        "quay": [[round(q[0] * scale, 2), round(q[1] * scale, 2)] for q in quay] if quay else None,
        "water_side": port.get("water_side", "left"),
        "cranes": int(port.get("cranes", 4)),
        "ship": bool(port.get("ship", True)),
        "ship_name": port.get("ship_name", ""),
        "containers": int(port.get("containers", 250)),
        "parked_cars": int(port.get("parked_cars", 150)),
        "water_color": port.get("water_color", "#1f6f9a"),
        "quay_edge": bool(port.get("quay_edge", True)),         # faixa amarela na borda do cais
        "crane_style": port.get("crane_style", "sts"),          # sts (contêineres) | shiploader (granéis)
        "ship_type": port.get("ship_type", "roro"),             # roro (veículos) | bulk (graneleiro)
        "stockpiles": int(port.get("stockpiles", 0)),           # pilhas de granel no pátio
        "stockpile_colors": port.get("stockpile_colors", ["#6b5a48", "#a89272"]),
        "offshore": bool(port.get("offshore", False)),          # terminal em alto-mar: estacas, dolfins, barcaças
        "sea_level": float(port.get("sea_level", -4.5)),        # altura do mar em relação ao piso (offshore)
        "anchored": port.get("anchored"),                      # navios fundeados [[x, z, rumo], ...] (offshore)
        "conveyor": ([[round(q[0] * scale, 1), round(q[1] * scale, 1)]
                      for q in (project(p) if project else p for p in port["conveyor"])]
                     if port.get("conveyor") else None),     # esteira elevada (polilinha)
    }


def validate_track(tid, d):
    w = f"tracks/{tid}.json"
    _require(d, "name", str, w)
    _require(d, "unit", str, w)
    scale = float(d.get("scale", 1.0))
    project = None
    if "geo_points" in d:
        raw = _require(d, "geo_points", list, w)
        project = _geo_projection(raw)
        pts = [project(p) for p in raw]
    else:
        pts = _require(d, "points", list, w)
    if len(pts) < 4:
        raise ContentError(f"{w}: a pista precisa de pelo menos 4 pontos")
    points = []
    for i, p in enumerate(pts):
        if not isinstance(p, (list, tuple)) or len(p) not in (2, 3):
            raise ContentError(f"{w}: ponto {i} deve ser [x, z] ou [x, z, altura]")
        y = p[2] if len(p) == 3 else 0
        points.append([round(p[0] * scale, 2), round(y, 2), round(p[1] * scale, 2)])

    length = sum(math.dist(points[i], points[(i + 1) % len(points)]) for i in range(len(points)))
    _projections[tid] = (project, scale)
    extra = []
    for i, b in enumerate(d.get("extra_buildings", [])):
        if not isinstance(b, dict) or not isinstance(b.get("p"), list) or len(b["p"]) < 3:
            raise ContentError(f"{w}: extra_buildings[{i}] precisa de p com 3+ pontos [lat, lng]")
        if b.get("roof", "flat") not in ("flat", "gable", "arch"):
            raise ContentError(f"{w}: extra_buildings[{i}].roof deve ser flat, gable ou arch")
        extra.append({"p": b["p"], "h": float(b.get("h", 8)), "color": b.get("color"), "name": b.get("name", ""),
                      "roof": b.get("roof", "flat"), "roof_color": b.get("roof_color")})
    _extra_buildings[tid] = extra
    return {
        "id": tid,
        "name": d["name"], "unit": d["unit"],
        "description": d.get("description", ""),
        "address": d.get("address", ""),
        "photo": d.get("photo"),  # arquivo em content/tracks/img/
        "points": points,
        "width": float(d.get("width", 14)),
        "runoff": float(d.get("runoff", 9)),     # área de escape até a barreira (m)
        "map": bool(d.get("map", False)),        # usa content/tracks/maps/<id>.json
        "laps": int(d.get("laps", 3)),
        # tempo mínimo aceitável de volta (anti-trapaça); padrão: média de 300 km/h
        "min_lap_ms": int(d.get("min_lap_ms", length / 83.0 * 1000)),
        "length_m": round(length),
        "theme": {"ground": "#5b8c3e", "sky": "#9fd3f5", "road": "#3a3a3e", "runoff": "#6f7a5e", **d.get("theme", {})},
        "scenery": {"trees": 120, "buildings": 18, "seed": 7, "train_wagons": 0, **d.get("scenery", {})},
        "unit_building": {"at": 0.02, "side": "left", "offset": 22, **d.get("unit_building", {})},
        "port": validate_port(d, project, scale, w),
        "geo_center": d.get("geo_center"),
    }


def validate_tournament(tid, d, tracks):
    w = f"tournaments/{tid}.json"
    _require(d, "name", str, w)
    stages = _require(d, "stages", list, w)
    out = []
    for i, s in enumerate(stages):
        if s.get("track") not in tracks:
            raise ContentError(f"{w}: etapa {i + 1} usa pista inexistente '{s.get('track')}'")
        try:
            start, end = date.fromisoformat(s["start"]), date.fromisoformat(s["end"])
        except (KeyError, ValueError):
            raise ContentError(f"{w}: etapa {i + 1} precisa de 'start' e 'end' no formato AAAA-MM-DD")
        out.append({"track": s["track"], "start": start.isoformat(), "end": end.isoformat()})
    return {
        "id": tid,
        "name": d["name"],
        "description": d.get("description", ""),
        "format": "time_attack",
        "points": d.get("points", [25, 18, 15, 12, 10, 8, 6, 4, 2, 1]),
        "stages": out,
    }


class ContentStore:
    def __init__(self, root):
        self.root = Path(root)
        self._lock = threading.Lock()
        self._signature = None
        self.cars, self.tracks, self.tournaments, self.errors = {}, {}, {}, []

    def _scan_signature(self):
        files = (sorted(self.root.glob("*/*.json")) + sorted(self.root.glob("tracks/maps/*.json"))
                 + sorted(self.root.glob("cars/models/*.glb")))
        return tuple((str(f), f.stat().st_mtime_ns) for f in files)

    def _load_dir(self, sub, fn, *extra):
        items = {}
        for f in sorted((self.root / sub).glob("*.json")):
            iid = f.stem
            try:
                data = json.loads(f.read_text(encoding="utf-8"))
                items[iid] = fn(iid, data, *extra)
            except json.JSONDecodeError as e:
                self.errors.append(f"{sub}/{f.name}: JSON inválido (linha {e.lineno}): {e.msg}")
            except ContentError as e:
                self.errors.append(str(e))
        return items

    def refresh(self):
        sig = self._scan_signature()
        if sig == self._signature:
            return
        with self._lock:
            if sig == self._signature:
                return
            self.errors = []
            self.cars = self._load_dir("cars", validate_car, self.root / "cars" / "models")
            self.tracks = self._load_dir("tracks", validate_track)
            self.tournaments = self._load_dir("tournaments", validate_tournament, self.tracks)
            self._signature = sig


def store():
    _store.refresh()
    return _store


def init_app(app):
    global _store
    _store = ContentStore(app.config["CONTENT_DIR"])
    _store.refresh()
    for err in _store.errors:
        app.logger.warning("Conteúdo: %s", err)


def _inside(pt, poly):
    x, z = pt
    inside = False
    for i in range(len(poly)):
        (x1, z1), (x2, z2) = poly[i], poly[i - 1]
        if (z1 > z) != (z2 > z) and x < (x2 - x1) * (z - z1) / (z2 - z1) + x1:
            inside = not inside
    return inside


def _merge_buildings(osm, manual):
    """Prédios desenhados à mão substituem os do OSM no mesmo lugar (evita prédio duplicado)."""
    def centroid(p):
        return (sum(q[0] for q in p) / len(p), sum(q[1] for q in p) / len(p))
    keep = [b for b in osm if not any(_inside(centroid(b["p"]), m["p"]) for m in manual)]
    return keep + manual


def load_map(track_id):
    """Mapa real (OSM) da pista, projetado em metros com a mesma origem do traçado. None se não houver."""
    st = store()
    track = st.tracks.get(track_id)
    if not track or not track["map"]:
        return None
    cache = getattr(st, "_maps", None)
    if cache is None:
        cache = st._maps = {}
    f = st.root / "tracks" / "maps" / f"{track_id}.json"
    if not f.is_file():
        return None
    lcf = st.root / "tracks" / "maps" / f"{track_id}.landcover.json"
    key = (track_id, f.stat().st_mtime_ns, id(_extra_buildings.get(track_id)),
           lcf.stat().st_mtime_ns if lcf.is_file() else 0)
    if key in cache:
        return cache[key]
    project, scale = _projections[track_id]
    if project is None:
        return None
    raw = json.loads(f.read_text(encoding="utf-8"))

    def P(pts):
        out = []
        for p in pts:
            x, z = project(p)
            out.append([round(x * scale, 1), round(z * scale, 1)])
        return out

    data = {
        "attribution": raw.get("attribution", ""),
        "buildings": _merge_buildings([{"h": b["h"], "p": P(b["p"])} for b in raw.get("buildings", [])],
                                      [{"h": b["h"], "p": P(b["p"]), "color": b["color"], "manual": True,
                                        "roof": b["roof"], "roof_color": b["roof_color"]}
                                       for b in _extra_buildings.get(track_id, [])]),
        "roads": [{"w": r["w"] * scale, "p": P(r["p"])} for r in raw.get("roads", [])],
        "piers": [({"poly": P(x["poly"])} if "poly" in x else {"w": x["w"] * scale, "p": P(x["p"])})
                  for x in raw.get("piers", [])],
        "water": [P(w) for w in raw.get("water", [])],
        "islands": [P(i) for i in raw.get("islands", [])],
        "green": [P(g) for g in raw.get("green", [])],
        "trees": P(raw.get("trees", [])),
        "rails": [P(r) for r in raw.get("rails", [])],
        "landcover": None,
    }
    if lcf.is_file():
        # mapa de cobertura do solo (tools/landcover.py): retângulo em metros na mesma origem da pista
        lc = json.loads(lcf.read_text(encoding="utf-8"))
        cx, cz = project(lc["center"])
        data["landcover"] = {
            "url": f"/api/tracks/{track_id}/landcover.png?v={lcf.stat().st_mtime_ns}",
            "x": round(cx * scale, 2), "z": round(cz * scale, 2),
            "w": lc["width"] * lc["mpp"] * scale, "h": lc["height"] * lc["mpp"] * scale,
            "cols": lc["width"], "rows": lc["height"], "classes": lc["classes"],
        }
    cache.clear()
    cache[key] = data
    return data
