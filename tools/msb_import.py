"""Completa os prédios do mapa de uma pista com o Microsoft Global ML Building Footprints.

    python tools/msb_import.py tmg_terminal_graneis --src regiao.csv.gz [--radius 1300] [--max 3000]

Onde o OpenStreetMap tem poucos prédios mapeados (áreas industriais e bairros fora do centro),
os contornos detectados por IA em imagens de satélite preenchem o resto. Rode depois do osm_import.py:
os prédios do OSM têm prioridade e os detectados que se sobrepõem a eles (ou aos extra_buildings da
pista) são descartados.

O arquivo --src é o .csv.gz da região (quadkey nível 9). A lista está em
https://minedbuildings.z5.web.core.windows.net/global-buildings/dataset-links.csv
(procure Location=Brazil e o quadkey que cobre a pista). Dados da Microsoft, licença ODbL.
A altura vem do arquivo quando existe; senão é estimada pelo tamanho da planta.
"""
import argparse
import gzip
import json
import math
import random
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
K = 111_320.0


def r7(v):
    return round(v, 7)


def point_in_poly(x, y, poly):
    inside = False
    for i in range(len(poly)):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % len(poly)]
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            inside = not inside
    return inside


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("track")
    ap.add_argument("--src", required=True, help=".csv.gz da região (GeoJSON por linha)")
    ap.add_argument("--radius", type=float, default=None, help="raio em metros (padrão: o do mapa)")
    ap.add_argument("--max", type=int, default=3000, help="no máximo N prédios detectados (os mais perto ficam)")
    ap.add_argument("--min-area", type=float, default=14, help="descarta plantas menores que isso (m²)")
    args = ap.parse_args()

    mfile = ROOT / "content" / "tracks" / "maps" / f"{args.track}.json"
    tfile = ROOT / "content" / "tracks" / f"{args.track}.json"
    m = json.loads(mfile.read_text(encoding="utf-8"))
    track = json.loads(tfile.read_text(encoding="utf-8"))
    lat0, lng0 = m["center"]
    radius = args.radius or m["radius"]
    cosl = math.cos(math.radians(lat0))
    to_xy = lambda lat, lng: ((lng - lng0) * K * cosl, (lat - lat0) * K)

    # remove os que vieram de uma importação anterior (rodar de novo não duplica)
    m["buildings"] = [b for b in m["buildings"] if b.get("src") != "ml"]
    known = [[to_xy(*p) for p in b["p"]] for b in m["buildings"]]
    known += [[to_xy(*p) for p in b["p"]] for b in (track.get("extra_buildings") or [])]
    boxes = [(min(x for x, _ in p), max(x for x, _ in p), min(y for _, y in p), max(y for _, y in p)) for p in known]

    def overlaps(poly, c):
        bx = (min(x for x, _ in poly), max(x for x, _ in poly), min(y for _, y in poly), max(y for _, y in poly))
        for p, b in zip(known, boxes):
            if bx[1] < b[0] or bx[0] > b[1] or bx[3] < b[2] or bx[2] > b[3]:
                continue
            if point_in_poly(*c, p) or any(point_in_poly(*q, p) for q in poly) or any(point_in_poly(*q, poly) for q in p):
                return True
        return False

    dlat = radius / K
    dlng = radius / (K * cosl)
    rnd = random.Random(sum(map(ord, args.track)))
    found = []
    with gzip.open(args.src, "rt", encoding="utf-8") as f:
        for line in f:
            # filtro barato antes de decodificar: primeira coordenada dentro do quadrado
            i = line.find("[[[")
            if i < 0:
                continue
            try:
                lng, lat = (float(v) for v in line[i + 3:line.find("]", i)].split(","))
            except ValueError:
                continue
            if abs(lat - lat0) > dlat or abs(lng - lng0) > dlng:
                continue
            feat = json.loads(line)
            g = feat["geometry"]
            if g["type"] != "Polygon":
                continue
            ring = g["coordinates"][0][:-1]
            poly = [to_xy(la, ln) for ln, la in ring]
            area = abs(sum(poly[k][0] * poly[k - 1][1] - poly[k - 1][0] * poly[k][1] for k in range(len(poly)))) / 2
            if area < args.min_area or area > 60000:
                continue
            c = (sum(x for x, _ in poly) / len(poly), sum(y for _, y in poly) / len(poly))
            d = math.hypot(*c)
            if d > radius or overlaps(poly, c):
                continue
            h = feat["properties"].get("height", -1)
            if not h or h <= 0:
                # sem altura no arquivo: casas baixas, sobrados, galpões
                if area < 60: h = 3.2 + rnd.random() * 1.2
                elif area < 160: h = rnd.choice((3.8, 4.5, 6.4, 6.4, 7.0))
                elif area < 600: h = rnd.choice((6.5, 7.5, 9.6, 12.8))
                elif area < 3000: h = 8 + rnd.random() * 4
                else: h = 10 + rnd.random() * 5
            found.append((d, {"h": round(max(3.0, min(80.0, h)), 1), "src": "ml",
                              "p": [[r7(la), r7(ln)] for ln, la in ring]}))

    found.sort(key=lambda t: t[0])
    added = [b for _, b in found[:args.max]]
    m["buildings"].extend(added)
    m["radius"] = max(m["radius"], radius)
    attr = "© colaboradores do OpenStreetMap (ODbL) · prédios: Microsoft Building Footprints (ODbL)"
    m["attribution"] = attr
    mfile.write_text(json.dumps(m, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"{mfile.relative_to(ROOT)}: +{len(added)} prédios detectados (de {len(found)} no raio), "
          f"{len(m['buildings'])} no total ({mfile.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
