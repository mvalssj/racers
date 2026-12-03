"""Deixa um modelo .glb mais leve para o jogo, só com numpy (sem Node nem Blender).

    python tools/glb_slim.py original.glb content/cars/models/carro.glb [--cell 0.012] [--interior 0.04]

- Reduz os triângulos por agrupamento de vértices (vertex clustering): vértices na mesma
  célula de `--cell` metros e com normal parecida viram um só. Materiais com "interior" ou
  "int_" no nome usam a célula maior `--interior` (quase não se vê pelo vidro).
- Remove coordenadas de textura quando o modelo não tem imagens.
- Mantém nós, materiais e cena. Modelos com textura, pele (skin) ou animação: use o
  gltf-transform do README.
"""
import argparse
import json
import struct
import sys

import numpy as np

COMP = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
NCOMP = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def read_glb(path):
    b = open(path, "rb").read()
    if b[:4] != b"glTF":
        sys.exit("não é um arquivo .glb")
    jl, = struct.unpack("<I", b[12:16])
    j = json.loads(b[20:20 + jl])
    off = 20 + jl
    bl, = struct.unpack("<I", b[off:off + 4])
    return j, b[off + 8:off + 8 + bl]


def accessor(j, binb, i):
    a = j["accessors"][i]
    bv = j["bufferViews"][a["bufferView"]]
    dt = np.dtype(COMP[a["componentType"]])
    n = NCOMP[a["type"]]
    start = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
    stride = bv.get("byteStride", 0)
    if stride and stride != dt.itemsize * n:
        raw = np.frombuffer(binb, np.uint8, a["count"] * stride, start).reshape(a["count"], stride)
        arr = raw[:, :dt.itemsize * n].copy().view(dt)
    else:
        arr = np.frombuffer(binb, dt, a["count"] * n, start)
    return arr.reshape(a["count"], n) if n > 1 else arr


def mat4(node):
    if "matrix" in node:
        return np.array(node["matrix"], np.float64).reshape(4, 4).T
    t = np.eye(4)
    x, y, z, w = node.get("rotation", [0, 0, 0, 1])
    r = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                  [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                  [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])
    t[:3, :3] = r * np.array(node.get("scale", [1, 1, 1]))
    t[:3, 3] = node.get("translation", [0, 0, 0])
    return t


def mesh_scales(j):
    """Escala do mundo de cada malha (para a célula ficar em metros reais)."""
    out = {}
    def walk(n, m):
        node = j["nodes"][n]
        m = m @ mat4(node)
        if "mesh" in node:
            s = np.cbrt(abs(np.linalg.det(m[:3, :3]))) or 1
            out[node["mesh"]] = min(out.get(node["mesh"], s), s)
        for c in node.get("children", []):
            walk(c, m)
    for n in j["scenes"][j.get("scene", 0)]["nodes"]:
        walk(n, np.eye(4))
    return out


def cluster(pos, nor, idx, cell):
    """Agrupa vértices por célula + direção da normal (preserva cantos vivos e chapas duplas)."""
    q = np.floor(pos / cell).astype(np.int64)
    # 26 direções: sinal arredondado de cada componente
    d = np.rint(nor * 1.2).clip(-1, 1).astype(np.int64) + 1
    key = ((q[:, 0] * 73856093) ^ (q[:, 1] * 19349663) ^ (q[:, 2] * 83492791)) * 27 + d[:, 0] * 9 + d[:, 1] * 3 + d[:, 2]
    _, inv = np.unique(key, return_inverse=True)
    inv = inv.ravel()
    k = inv.max() + 1
    cnt = np.bincount(inv, minlength=k)[:, None]
    npos = np.stack([np.bincount(inv, pos[:, c], k) for c in range(3)], 1) / cnt
    nnor = np.stack([np.bincount(inv, nor[:, c], k) for c in range(3)], 1)
    f = inv[idx.reshape(-1, 3)]
    f = f[(f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 0] != f[:, 2])]
    if len(f):  # triângulos repetidos (mesmos 3 vértices) viram um só
        f = f[np.sort(np.unique(np.sort(f, 1), axis=0, return_index=True)[1])]
    used = np.unique(f) if len(f) else np.array([], np.int64)
    remap = np.full(k, -1, np.int64)
    remap[used] = np.arange(len(used))
    nn = nnor[used]
    nn /= np.maximum(np.linalg.norm(nn, axis=1, keepdims=True), 1e-9)
    return npos[used].astype(np.float32), nn.astype(np.float32), remap[f].astype(np.uint32).ravel()


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("src")
    ap.add_argument("dst")
    ap.add_argument("--cell", type=float, default=0.012, help="tamanho da célula em metros (carroceria)")
    ap.add_argument("--interior", type=float, default=0.04, help="célula para materiais do interior")
    args = ap.parse_args()

    j, binb = read_glb(args.src)
    for k in ("skins", "animations"):
        if j.get(k):
            sys.exit(f"o modelo tem {k}: use o gltf-transform")
    has_img = bool(j.get("images"))
    scales = mesh_scales(j)
    mats = j.get("materials", [])
    out = bytearray()
    views, accs = [], []

    def add(arr, target, kind, minmax=False):
        while len(out) % 4:
            out.append(0)
        views.append({"buffer": 0, "byteOffset": len(out), "byteLength": arr.nbytes, "target": target})
        out.extend(arr.tobytes())
        ctype = {np.dtype(np.float32): 5126, np.dtype(np.uint32): 5125, np.dtype(np.uint16): 5123}[arr.dtype]
        a = {"bufferView": len(views) - 1, "componentType": ctype, "count": len(arr) if arr.ndim > 1 else arr.size, "type": kind}
        if minmax:
            a["min"], a["max"] = arr.min(0).tolist(), arr.max(0).tolist()
        accs.append(a)
        return len(accs) - 1

    before = after = 0
    for mi, mesh in enumerate(j["meshes"]):
        s = scales.get(mi, 1.0)
        prims = []
        for p in mesh["primitives"]:
            if p.get("mode", 4) != 4 or "indices" not in p or "NORMAL" not in p["attributes"] or (has_img and "TEXCOORD_0" in p["attributes"]):
                sys.exit("primitiva sem índices/normais ou com textura: use o gltf-transform")
            pos = accessor(j, binb, p["attributes"]["POSITION"]).astype(np.float64)
            nor = accessor(j, binb, p["attributes"]["NORMAL"]).astype(np.float64)
            idx = accessor(j, binb, p["indices"]).astype(np.int64)
            name = (mats[p["material"]].get("name", "") if "material" in p else "").lower()
            cell = (args.interior if ("interior" in name or name.startswith("int_")) else args.cell) / s
            before += len(idx) // 3
            P, N, I = cluster(pos, nor, idx, cell)
            if not len(I):
                continue
            after += len(I) // 3
            I = I.astype(np.uint16) if len(P) < 65536 else I
            np_ = {"attributes": {"POSITION": add(P, 34962, "VEC3", True), "NORMAL": add(N, 34962, "VEC3")},
                   "indices": add(I, 34963, "SCALAR")}
            if "material" in p:
                np_["material"] = p["material"]
            prims.append(np_)
        mesh["primitives"] = prims
    # malhas que ficaram vazias: tira a referência do nó
    for node in j["nodes"]:
        if "mesh" in node and not j["meshes"][node["mesh"]]["primitives"]:
            del node["mesh"]
    j["meshes"] = [m if m["primitives"] else {"primitives": [{"attributes": {"POSITION": add(np.zeros((3, 3), np.float32), 34962, "VEC3", True)}}]} for m in j["meshes"]]
    while len(out) % 4:
        out.append(0)
    j["accessors"], j["bufferViews"] = accs, views
    j["buffers"] = [{"byteLength": len(out)}]
    j.get("asset", {})["generator"] = "racers glb_slim"
    js = json.dumps(j, separators=(",", ":")).encode()
    js += b" " * (-len(js) % 4)
    total = 12 + 8 + len(js) + 8 + len(out)
    with open(args.dst, "wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, total))
        f.write(struct.pack("<I4s", len(js), b"JSON") + js)
        f.write(struct.pack("<I4s", len(out), b"BIN\x00") + out)
    print(f"{before:,} -> {after:,} triângulos · {total / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
