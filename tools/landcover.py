"""Gera o mapa de cobertura do solo de uma pista a partir de imagem de satélite.

    python tools/landcover.py cdex1_intermaritima [--pad 350] [--mpp 2]

Classifica cada célula (padrão 2 m x 2 m) em asfalto/concreto, terra, grama ou mata e grava:
    content/tracks/maps/<id>.landcover.png   (uma cor por classe, editável em qualquer editor de imagem)
    content/tracks/maps/<id>.landcover.json  (centro geográfico e metros por pixel)

Só a classificação simplificada é guardada; a foto de satélite não vai para o jogo.
A imagem usada para classificar vem de um provedor de tiles (padrão: Esri World Imagery).
Confira os termos de uso do provedor antes de usar fora do ambiente interno.
Requer Pillow e numpy (só na máquina de quem gera o mapa; o servidor do jogo não precisa).
Se precisar corrigir algo, pinte o PNG com as cores de CLASSES abaixo.
"""
import argparse
import io
import json
import math
import sys
import tempfile
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
TILE_URL = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
UA = "racers-track-builder/1.0"
CACHE = Path(tempfile.gettempdir()) / "racers_tiles"

# classe -> cor no PNG (o jogo usa a mesma tabela em static/js/landcover.js)
CLASSES = {
    "nada": (0, 0, 0),
    "asfalto": (128, 128, 128),
    "terra": (176, 112, 64),
    "grama": (128, 176, 64),
    "mata": (32, 96, 32),
    "agua": (32, 64, 160),
}
IDX = {name: i for i, name in enumerate(CLASSES)}


def tile(z, x, y):
    f = CACHE / f"{z}_{x}_{y}.jpg"
    if not f.is_file():
        CACHE.mkdir(parents=True, exist_ok=True)
        req = urllib.request.Request(TILE_URL.format(z=z, x=x, y=y), headers={"User-Agent": UA})
        f.write_bytes(urllib.request.urlopen(req, timeout=30).read())
    return Image.open(io.BytesIO(f.read_bytes())).convert("RGB")


def merc(lat, lng, z):
    n = 2 ** z
    return (lng + 180) / 360 * n * 256, (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n * 256


def classify(rgb):
    """rgb: float array HxWx3 (0..1) -> índices de classe."""
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    mx, mn = rgb.max(-1), rgb.min(-1)
    v = mx
    s = np.where(mx > 0, (mx - mn) / np.maximum(mx, 1e-6), 0)
    out = np.full(r.shape, IDX["asfalto"], np.uint8)
    green = (g >= r * 0.98) & (g > b * 1.05) & (s > 0.12)
    out[green & (v < 0.36)] = IDX["mata"]
    out[green & (v >= 0.36)] = IDX["grama"]
    dirt = (r > g * 1.04) & (g > b * 0.95) & (s > 0.2) & (v > 0.3)
    out[dirt] = IDX["terra"]
    # vegetação muito escura (sombra de copa) conta como mata
    out[(v < 0.16) & (g >= r) & (g > b)] = IDX["mata"]
    # água por último: tom azul-esverdeado (b >= g) e saturado; mar e lagos escuros caem aqui, não na mata
    water = (b > r * 1.12) & (b >= g * 0.92) & (v < 0.5) & (s > 0.3)
    # água rasa/esverdeada: escura, saturada e LISA (a copa das árvores é granulada)
    water |= (v < 0.3) & (s > 0.3) & (local_std(v, 15) < 0.02) & (b > r * 1.3)
    out[water] = IDX["agua"]
    return out


def local_std(a, k):
    """Desvio padrão numa janela k x k (via somas acumuladas)."""
    pad = k // 2
    p = np.pad(a, pad, mode="edge").astype(np.float64)
    def box(x):
        c = np.cumsum(np.cumsum(x, 0), 1)
        c = np.pad(c, ((1, 0), (1, 0)))
        return (c[k:, k:] - c[:-k, k:] - c[k:, :-k] + c[:-k, :-k]) / (k * k)
    m = box(p)
    return np.sqrt(np.maximum(box(p * p) - m * m, 0))


def mode_filter(a, k, n):
    """Classe mais frequente numa janela k x k (suaviza ruído)."""
    pad = k // 2
    p = np.pad(a, pad, mode="edge")
    counts = np.zeros((n,) + a.shape, np.int32)
    for dy in range(k):
        for dx in range(k):
            win = p[dy:dy + a.shape[0], dx:dx + a.shape[1]]
            for c in range(n):
                counts[c] += win == c
    return counts.argmax(0).astype(np.uint8)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("track_id")
    ap.add_argument("--pad", type=float, default=350, help="margem além da pista, em metros")
    ap.add_argument("--mpp", type=float, default=2.0, help="metros por pixel do mapa de classes")
    args = ap.parse_args()

    tf = ROOT / "content" / "tracks" / f"{args.track_id}.json"
    pts = json.loads(tf.read_text(encoding="utf-8")).get("geo_points")
    if not pts:
        sys.exit("a pista precisa de geo_points")
    lat0 = sum(p[0] for p in pts) / len(pts)
    lng0 = sum(p[1] for p in pts) / len(pts)
    k = 111_320.0
    cos = math.cos(math.radians(lat0))
    xs = [(p[1] - lng0) * k * cos for p in pts]
    zs = [-(p[0] - lat0) * k for p in pts]
    x0, x1 = min(xs) - args.pad, max(xs) + args.pad
    z0, z1 = min(zs) - args.pad, max(zs) + args.pad
    # zoom: ~1 m/px de imagem, limitado a ~400 tiles
    z = 17
    while z > 14:
        tx0, ty0 = merc(lat0 - z0 / k, lng0 + x0 / (k * cos), z)
        tx1, ty1 = merc(lat0 - z1 / k, lng0 + x1 / (k * cos), z)
        if (tx1 // 256 - tx0 // 256 + 1) * (ty1 // 256 - ty0 // 256 + 1) <= 400:
            break
        z -= 1
    print(f"área {round(x1 - x0)} x {round(z1 - z0)} m, zoom {z}")
    tx0, ty0, tx1, ty1 = int(tx0 // 256), int(ty0 // 256), int(tx1 // 256), int(ty1 // 256)
    mosaic = Image.new("RGB", ((tx1 - tx0 + 1) * 256, (ty1 - ty0 + 1) * 256))
    total = (tx1 - tx0 + 1) * (ty1 - ty0 + 1)
    done = 0
    for tx in range(tx0, tx1 + 1):
        for ty in range(ty0, ty1 + 1):
            mosaic.paste(tile(z, tx, ty), ((tx - tx0) * 256, (ty - ty0) * 256))
            done += 1
            print(f"\r  tiles {done}/{total}", end="", flush=True)
    print()
    img = np.asarray(mosaic, np.float32) / 255

    # reamostra para uma grade local em metros (x leste, z sul) a partir do centro da pista
    w, h = int((x1 - x0) / args.mpp), int((z1 - z0) / args.mpp)
    sub = 3  # amostras por célula em cada eixo (classificação por maioria)
    gx = x0 + (np.arange(w * sub) + 0.5) * args.mpp / sub
    gz = z0 + (np.arange(h * sub) + 0.5) * args.mpp / sub
    lng = lng0 + gx / (k * cos)
    lat = lat0 - gz / k
    n = 2 ** z
    px = ((lng + 180) / 360 * n * 256 - tx0 * 256).astype(int).clip(0, mosaic.width - 1)
    py = ((1 - np.arcsinh(np.tan(np.radians(lat))) / np.pi) / 2 * n * 256 - ty0 * 256).astype(int).clip(0, mosaic.height - 1)
    fine = classify(img[py[:, None], px[None, :]])
    cells = fine.reshape(h, sub, w, sub).transpose(0, 2, 1, 3).reshape(h, w, sub * sub)
    counts = np.stack([(cells == c).sum(-1) for c in range(len(CLASSES))])
    grid = counts.argmax(0).astype(np.uint8)
    grid = mode_filter(grid, 5, len(CLASSES))

    pal = np.array(list(CLASSES.values()), np.uint8)
    out = ROOT / "content" / "tracks" / "maps"
    Image.fromarray(pal[grid]).save(out / f"{args.track_id}.landcover.png", optimize=True)
    meta = {
        "center": [round(lat0 - (z0 + z1) / 2 / k, 7), round(lng0 + (x0 + x1) / 2 / (k * cos), 7)],
        "mpp": args.mpp, "width": w, "height": h,
        "classes": {name: list(rgb) for name, rgb in CLASSES.items()},
        "source": "classificação gerada de imagem de satélite (Esri World Imagery) por tools/landcover.py",
    }
    (out / f"{args.track_id}.landcover.json").write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")
    share = {name: f"{(grid == i).mean() * 100:.0f}%" for name, i in IDX.items() if (grid == i).any()}
    print(f"{out / (args.track_id + '.landcover.png')}: {w}x{h} px · {share}")


if __name__ == "__main__":
    main()
