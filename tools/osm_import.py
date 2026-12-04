"""Importa o mapa real (OpenStreetMap) ao redor de uma pista.

Uso:
    python tools/osm_import.py inter1_porto_salvador              # baixa da API do OSM
    python tools/osm_import.py inter1_porto_salvador --osm a.osm  # usa um arquivo .osm já baixado
    python tools/osm_import.py inter1_porto_salvador --radius 900

Gera content/tracks/maps/<pista>.json com prédios (formato e altura), ruas, píeres,
água (mar fechado a partir da linha da costa), áreas verdes e árvores, em lat/lng.
O jogo projeta para metros com a mesma origem da pista.
Dados © colaboradores do OpenStreetMap, licença ODbL.
"""
import argparse
import json
import math
import sys
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
K = 111_320.0

ROAD_WIDTH = {"motorway": 16, "trunk": 14, "primary": 12, "secondary": 10, "tertiary": 9,
              "unclassified": 7, "residential": 7, "service": 6, "living_street": 6,
              "trunk_link": 8, "primary_link": 8, "secondary_link": 7, "tertiary_link": 7, "pedestrian": 5}
BUILDING_HEIGHT = {"house": 6, "residential": 12, "apartments": 24, "commercial": 12, "retail": 7,
                   "warehouse": 11, "industrial": 11, "church": 16, "school": 9, "hospital": 15,
                   "roof": 5, "ruins": 4, "garage": 3, "shed": 4}
GREEN = {("leisure", "park"), ("landuse", "grass"), ("natural", "wood"), ("landuse", "forest"),
         ("leisure", "pitch"), ("landuse", "recreation_ground"), ("natural", "scrub")}


def r7(v):
    return round(v, 7)


def building_height(t):
    for key in ("height", "building:height"):
        try:
            return max(3.0, min(150.0, float(t[key].replace("m", "").strip())))
        except (KeyError, ValueError):
            pass
    try:
        return max(3.0, min(150.0, float(t["building:levels"]) * 3.2 + 1))
    except (KeyError, ValueError):
        return float(BUILDING_HEIGHT.get(t.get("building"), 8))


def point_in_poly(pt, poly):
    x, y = pt
    inside = False
    for i in range(len(poly)):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % len(poly)]
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            inside = not inside
    return inside


def chain_lines(lines):
    """Junta trechos de costa que compartilham pontas (por id do nó)."""
    lines = [list(l) for l in lines]
    merged = True
    while merged:
        merged = False
        for i in range(len(lines)):
            for j in range(len(lines)):
                if i != j and lines[i] and lines[j] and lines[i][-1][0] == lines[j][0][0]:
                    lines[i] = lines[i] + lines[j][1:]
                    lines[j] = []
                    merged = True
        lines = [l for l in lines if l]
    return lines


def close_sea(chain, box):
    """Fecha uma costa aberta pela borda do retângulo, do lado da água (à direita da linha, padrão OSM)."""
    minx, miny, maxx, maxy = box
    pts = [(p[2], p[1]) for p in chain]          # (x=lng, y=lat)
    corners = [(minx, miny), (maxx, miny), (maxx, maxy), (minx, maxy)]  # anti-horário

    def perim_pos(p):
        x, y = min(max(p[0], minx), maxx), min(max(p[1], miny), maxy)
        w, h = maxx - minx, maxy - miny
        d = [abs(y - miny), abs(x - maxx), abs(y - maxy), abs(x - minx)]
        e = d.index(min(d))
        return [x - minx, w + (y - miny), w + h + (maxx - x), 2 * w + h + (maxy - y)][e]

    def walk(a, b, ccw):
        """Cantos do perímetro entre as posições a e b."""
        total = 2 * ((maxx - minx) + (maxy - miny))
        cpos = [perim_pos(c) for c in corners]
        out = []
        if ccw:
            dist = (b - a) % total
            for c, cp in sorted(zip(corners, cpos), key=lambda q: (q[1] - a) % total):
                if 0 < (cp - a) % total < dist:
                    out.append(c)
        else:
            dist = (a - b) % total
            for c, cp in sorted(zip(corners, cpos), key=lambda q: (a - q[1]) % total):
                if 0 < (a - cp) % total < dist:
                    out.append(c)
        return out

    def clamp(p):
        return (min(max(p[0], minx), maxx), min(max(p[1], miny), maxy))

    end, start = clamp(pts[-1]), clamp(pts[0])
    a, b = perim_pos(end), perim_pos(start)
    mid = len(pts) // 2
    (x1, y1), (x2, y2) = pts[max(0, mid - 1)], pts[min(len(pts) - 1, mid)]
    dx, dy = x2 - x1, y2 - y1
    n = math.hypot(dx, dy) or 1
    probe = ((x1 + x2) / 2 + dy / n * 2e-5, (y1 + y2) / 2 - dx / n * 2e-5)   # 2 m à direita
    for ccw in (True, False):
        poly = pts + [end] + walk(a, b, ccw) + [start]
        if point_in_poly(probe, poly):
            return [[r7(y), r7(x)] for x, y in poly]
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("track")
    ap.add_argument("--osm", help="arquivo .osm já baixado")
    ap.add_argument("--radius", type=float, default=800, help="raio em metros a partir do centro da pista")
    args = ap.parse_args()

    tfile = ROOT / "content" / "tracks" / f"{args.track}.json"
    track = json.loads(tfile.read_text(encoding="utf-8"))
    gp = track.get("geo_points")
    if not gp:
        sys.exit("A pista precisa ter geo_points (coordenadas) para importar o mapa.")
    lat0 = sum(p[0] for p in gp) / len(gp)
    lng0 = sum(p[1] for p in gp) / len(gp)
    dlat = args.radius / K
    dlng = args.radius / (K * math.cos(math.radians(lat0)))
    box = (lng0 - dlng, lat0 - dlat, lng0 + dlng, lat0 + dlat)

    if args.osm:
        data = Path(args.osm).read_bytes()
    else:
        url = "https://api.openstreetmap.org/api/0.6/map?bbox={:.6f},{:.6f},{:.6f},{:.6f}".format(*box)
        print("Baixando", url)
        req = urllib.request.Request(url, headers={"User-Agent": "racers-track-builder/1.0"})
        data = urllib.request.urlopen(req, timeout=120).read()

    root = ET.fromstring(data)
    nodes = {n.get("id"): (float(n.get("lat")), float(n.get("lon"))) for n in root.iter("node")}

    def inside(lat, lng, margin=1.0):
        return (box[0] - dlng * (margin - 1) <= lng <= box[2] + dlng * (margin - 1)
                and box[1] - dlat * (margin - 1) <= lat <= box[3] + dlat * (margin - 1))

    out = {"attribution": "© colaboradores do OpenStreetMap (ODbL)", "center": [r7(lat0), r7(lng0)],
           "radius": args.radius, "buildings": [], "roads": [], "piers": [], "water": [], "green": [], "trees": [], "rails": [], "islands": []}
    coast = []

    for n in root.iter("node"):
        t = {e.get("k"): e.get("v") for e in n.iter("tag")}
        if t.get("natural") == "tree":
            lat, lng = float(n.get("lat")), float(n.get("lon"))
            if inside(lat, lng):
                out["trees"].append([r7(lat), r7(lng)])

    for w in root.iter("way"):
        t = {e.get("k"): e.get("v") for e in w.iter("tag")}
        refs = [nd.get("ref") for nd in w.iter("nd") if nd.get("ref") in nodes]
        if len(refs) < 2:
            continue
        pts = [nodes[r] for r in refs]
        if not any(inside(*p) for p in pts) and t.get("natural") != "coastline":
            continue
        ll = [[r7(p[0]), r7(p[1])] for p in pts]
        closed = refs[0] == refs[-1] and len(refs) > 3
        if t.get("natural") == "coastline" and closed:
            out["islands"].append(ll[:-1])   # ilha (natural ou artificial): o mar fica em volta
        if "building" in t and closed:
            out["buildings"].append({"h": round(building_height(t), 1), "p": ll[:-1],
                                     **({"name": t["name"]} if "name" in t else {})})
        elif t.get("railway") in ("rail", "narrow_gauge", "light_rail") and t.get("service") != "spur":
            out["rails"].append(ll)
        elif t.get("highway") in ROAD_WIDTH:
            out["roads"].append({"w": ROAD_WIDTH[t["highway"]], "p": ll})
        elif t.get("man_made") in ("pier", "breakwater", "quay", "groyne"):
            if closed and t.get("area") != "no":
                out["piers"].append({"poly": ll[:-1]})
            else:
                out["piers"].append({"w": 8, "p": ll})
        elif t.get("natural") == "coastline":
            coast.append([(r, *nodes[r]) for r in refs])
        elif (t.get("natural") == "water" or t.get("landuse") == "basin") and closed:
            out["water"].append(ll[:-1])
        elif any((k, t.get(k)) in GREEN for k in ("leisure", "landuse", "natural")) and closed:
            out["green"].append(ll[:-1])

    # mar: costa encadeada e fechada pela borda (um pouco além do raio)
    big = (box[0] - dlng, box[1] - dlat, box[2] + dlng, box[3] + dlat)
    open_coast = False
    for chain in chain_lines(coast):
        if chain[0][0] == chain[-1][0]:
            continue  # ilha fechada: tratada em "islands"
        open_coast = True
        poly = close_sea(chain, big)
        if poly:
            out["water"].append(poly)
    if out["islands"] and not open_coast:
        # só ilhas no raio (terminal em alto-mar): tudo em volta é mar
        out["water"].append([[r7(big[1]), r7(big[0])], [r7(big[1]), r7(big[2])], [r7(big[3]), r7(big[2])], [r7(big[3]), r7(big[0])]])

    dest = ROOT / "content" / "tracks" / "maps" / f"{args.track}.json"
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"{dest.relative_to(ROOT)}: {len(out['buildings'])} prédios, {len(out['roads'])} vias, "
          f"{len(out['piers'])} píeres, {len(out['water'])} áreas de água, {len(out['green'])} áreas verdes, "
          f"{len(out['rails'])} ferrovias, {len(out['trees'])} árvores ({dest.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
