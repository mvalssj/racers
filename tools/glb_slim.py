"""Deixa um modelo .glb mais leve para o jogo, só com numpy (sem Node nem Blender).

    python tools/glb_slim.py original.glb content/cars/models/carro.glb [--cell 0.012] [--interior 0.04]

- Reduz os triângulos por agrupamento de vértices (vertex clustering): vértices na mesma
  célula de `--cell` metros e com normal parecida viram um só. Materiais com "interior" ou
  "int_" no nome usam a célula maior `--interior` (quase não se vê pelo vidro).
- Modelos com textura: mantém as coordenadas de textura (a costura das texturas é preservada) e
  reduz as imagens para no máximo `--tex` pixels (JPEG; PNG quando tem transparência). Precisa do Pillow.
- `--length`: comprimento real do carro em metros. Use sempre: muitos modelos vêm em centímetros,
  milímetros ou numa escala qualquer, e a célula precisa estar em metros de verdade.
- Mantém nós, materiais e cena. Modelos com pele (skin), animação ou compressão Draco/meshopt: use o
  gltf-transform do README.
"""
import argparse
import io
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


def face_normals(pos, idx):
    """Normais por vértice calculadas das faces (para modelos que vêm sem NORMAL)."""
    f = idx.reshape(-1, 3)
    n = np.cross(pos[f[:, 1]] - pos[f[:, 0]], pos[f[:, 2]] - pos[f[:, 0]])
    out = np.zeros_like(pos)
    for k in range(3):
        np.add.at(out, f[:, k], n)
    return out / np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-12)


def world_bbox(j, binb=None):
    """Caixa do modelo no mundo (pelos min/max dos acessores e transformações dos nós)."""
    lo, hi = np.full(3, np.inf), np.full(3, -np.inf)
    def walk(n, m):
        nonlocal lo, hi
        node = j["nodes"][n]
        m = m @ mat4(node)
        if "mesh" in node:
            for p in j["meshes"][node["mesh"]]["primitives"]:
                a = j["accessors"][p["attributes"]["POSITION"]]
                if "min" not in a:
                    continue
                c = np.array([[x, y, z, 1] for x in (a["min"][0], a["max"][0]) for y in (a["min"][1], a["max"][1]) for z in (a["min"][2], a["max"][2])]) @ m.T
                lo, hi = np.minimum(lo, c[:, :3].min(0)), np.maximum(hi, c[:, :3].max(0))
        for c in node.get("children", []):
            walk(c, m)
    for n in j["scenes"][j.get("scene", 0)]["nodes"]:
        walk(n, np.eye(4))
    return lo, hi


def cluster(pos, nor, idx, cell, uv=None, uvcell=0.06, by_normal=True):
    """Agrupa vértices por célula + direção da normal (preserva cantos vivos e chapas duplas).
    Com uv, vértices de lados diferentes de uma costura de textura (salto grande de uv) não se juntam."""
    q = np.floor(pos / cell).astype(np.int64)
    # 26 direções: sinal arredondado de cada componente
    d = np.rint(nor * 1.2).clip(-1, 1).astype(np.int64) + 1 if by_normal else np.ones_like(q)
    cols = [q[:, 0], q[:, 1], q[:, 2], d[:, 0] * 9 + d[:, 1] * 3 + d[:, 2]]
    if uv is not None:
        # quanto a textura "anda" por metro: em texturas repetidas (uv grande) a célula de uv cresce junto,
        # assim só uma costura de verdade (salto de uv) separa os vértices
        f = idx.reshape(-1, 3)
        du = np.linalg.norm(uv[f[:, 1]] - uv[f[:, 0]], axis=1)
        dp = np.linalg.norm(pos[f[:, 1]] - pos[f[:, 0]], axis=1)
        ok = dp > 1e-12
        rate = float(np.median(du[ok] / dp[ok])) if ok.any() else 0.0
        uvcell = max(uvcell, rate * cell * 3)
        qu = np.floor(uv / uvcell).astype(np.int64)
        cols += [qu[:, 0], qu[:, 1]]
    # chave exata (sem hash: um hash pode juntar vértices distantes e criar triângulos esticados)
    key = np.stack(cols, 1)
    _, inv = np.unique(key, axis=0, return_inverse=True)
    inv = inv.ravel()
    k = inv.max() + 1
    cnt = np.bincount(inv, minlength=k)[:, None]
    npos = np.stack([np.bincount(inv, pos[:, c], k) for c in range(3)], 1) / cnt
    nnor = np.stack([np.bincount(inv, nor[:, c], k) for c in range(3)], 1)
    nuv = np.stack([np.bincount(inv, uv[:, c], k) for c in range(2)], 1) / cnt if uv is not None else None
    f = inv[idx.reshape(-1, 3)]
    f = f[(f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 0] != f[:, 2])]
    if len(f):  # triângulos repetidos (mesmos 3 vértices) viram um só
        f = f[np.sort(np.unique(np.sort(f, 1), axis=0, return_index=True)[1])]
    used = np.unique(f) if len(f) else np.array([], np.int64)
    remap = np.full(k, -1, np.int64)
    remap[used] = np.arange(len(used))
    nn = nnor[used]
    nn /= np.maximum(np.linalg.norm(nn, axis=1, keepdims=True), 1e-9)
    UV = nuv[used].astype(np.float32) if nuv is not None else None
    return npos[used].astype(np.float32), nn.astype(np.float32), remap[f].astype(np.uint32).ravel(), UV


def shrink_image(data, mime, maxpx):
    """Reduz a imagem para maxpx no maior lado. JPEG se for opaca, PNG se tiver transparência."""
    from PIL import Image
    im = Image.open(io.BytesIO(data))
    im.load()
    if max(im.size) > maxpx:
        k = maxpx / max(im.size)
        im = im.resize((max(1, round(im.width * k)), max(1, round(im.height * k))), Image.LANCZOS)
    alpha = im.mode in ("RGBA", "LA", "P") and im.convert("RGBA").getchannel("A").getextrema()[0] < 250
    out = io.BytesIO()
    if alpha:
        im.convert("RGBA").save(out, "PNG", optimize=True)
        return out.getvalue(), "image/png"
    im.convert("RGB").save(out, "JPEG", quality=85, optimize=True)
    return out.getvalue(), "image/jpeg"


WHEEL_WORDS = ("roda", "wheel", "tire", "tyre", "pneu", "rim", "brake", "freio")
INTERIOR_WORDS = ("interior", "int_", "interno", "banco", "seat", "cuir", "tissu", "moket", "volante", "steering", "carpet",
                  "dashboard", "ceinture", "siege", "sige", "compteur", "ciel", "case_base")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("src")
    ap.add_argument("dst")
    ap.add_argument("--cell", type=float, default=0.012, help="tamanho da célula em metros (carroceria)")
    ap.add_argument("--interior", type=float, default=0.04, help="célula para materiais do interior")
    ap.add_argument("--wheel", type=float, default=0.03, help="célula para rodas e pneus (o desenho do pneu pesa muito)")
    ap.add_argument("--coarse", default="", help="materiais (nomes separados por vírgula) tratados como interior, ex.: Noir,black")
    ap.add_argument("--drop-nodes", default="", help="índices de nós a remover (caixas, chão, cenário que veio junto), ex.: 27,31")
    ap.add_argument("--length", type=float, help="comprimento real em metros (corrige a escala do modelo)")
    ap.add_argument("--tex", type=int, default=1024, help="tamanho máximo das texturas em pixels")
    args = ap.parse_args()

    j, binb = read_glb(args.src)
    for k in ("skins", "animations"):
        if j.get(k):
            sys.exit(f"o modelo tem {k}: use o gltf-transform")
    for ext in ("KHR_draco_mesh_compression", "EXT_meshopt_compression"):
        if ext in j.get("extensionsUsed", []):
            sys.exit(f"o modelo usa {ext}: use o gltf-transform")
    for n in [int(x) for x in args.drop_nodes.split(",") if x.strip()]:
        j["nodes"][n].pop("mesh", None)
    has_img = bool(j.get("images"))
    scales = mesh_scales(j)
    unit = 1.0   # metros por unidade do mundo do modelo
    if args.length:
        lo, hi = world_bbox(j)
        unit = args.length / max(hi[0] - lo[0], hi[2] - lo[2])
        print(f"escala: 1 unidade = {unit:.6g} m")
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
        if mi not in scales:   # malha que nenhum nó usa (ou removida com --drop-nodes)
            mesh["primitives"] = []
            continue
        s = scales[mi]
        prims = []
        for p in mesh["primitives"]:
            if p.get("mode", 4) != 4:
                continue   # linhas e pontos não aparecem no jogo
            if any("sparse" in j["accessors"][a] for a in p["attributes"].values()):
                sys.exit("acessor esparso: use o gltf-transform")
            pos = accessor(j, binb, p["attributes"]["POSITION"]).astype(np.float64)
            idx = accessor(j, binb, p["indices"]).astype(np.int64) if "indices" in p else np.arange(len(pos))
            nor = accessor(j, binb, p["attributes"]["NORMAL"]).astype(np.float64) if "NORMAL" in p["attributes"] else face_normals(pos, idx)
            mat = mats[p["material"]] if "material" in p else {}
            uses_tex = has_img and "TEXCOORD_0" in p["attributes"] and '"index"' in json.dumps(mat)   # material com textura
            uv = accessor(j, binb, p["attributes"]["TEXCOORD_0"]).astype(np.float64) if uses_tex else None
            if uv is not None and j["accessors"][p["attributes"]["TEXCOORD_0"]]["componentType"] != 5126:
                acc = j["accessors"][p["attributes"]["TEXCOORD_0"]]
                if acc.get("normalized"):
                    uv = uv / np.iinfo(COMP[acc["componentType"]]).max
            name = mat.get("name", "").lower()
            coarse = [w.strip().lower() for w in args.coarse.split(",") if w.strip()]
            inside = any(w in name for w in INTERIOR_WORDS) or name.split(".")[0] in coarse
            wheel = any(w in name for w in WHEEL_WORDS)
            cell = (args.interior if inside else args.wheel if wheel else args.cell) / s / unit
            before += len(idx) // 3
            # interior e rodas: sem separar por normal (superfícies curvas e cheias de detalhe)
            P, N, I, UV = cluster(pos, nor, idx, cell, uv, by_normal=not (inside or wheel))
            if not len(I):
                continue
            after += len(I) // 3
            I = I.astype(np.uint16) if len(P) < 65536 else I
            attrs = {"POSITION": add(P, 34962, "VEC3", True), "NORMAL": add(N, 34962, "VEC3")}
            if UV is not None:
                attrs["TEXCOORD_0"] = add(UV, 34962, "VEC2")
            np_ = {"attributes": attrs, "indices": add(I, 34963, "SCALAR")}
            if "material" in p:
                np_["material"] = p["material"]
            prims.append(np_)
        mesh["primitives"] = prims
    # malhas que ficaram vazias: tira a referência do nó
    for node in j["nodes"]:
        if "mesh" in node and not j["meshes"][node["mesh"]]["primitives"]:
            del node["mesh"]
    j["meshes"] = [m if m["primitives"] else {"primitives": [{"attributes": {"POSITION": add(np.zeros((3, 3), np.float32), 34962, "VEC3", True)}}]} for m in j["meshes"]]
    # texturas: reduz e regrava no buffer novo
    tex_before = tex_after = 0
    for img in j.get("images", []):
        if "bufferView" not in img:
            continue
        bv = j["bufferViews"][img["bufferView"]]
        data = binb[bv.get("byteOffset", 0): bv.get("byteOffset", 0) + bv["byteLength"]]
        tex_before += len(data)
        new, mime = shrink_image(data, img.get("mimeType", ""), args.tex)
        tex_after += len(new)
        while len(out) % 4:
            out.append(0)
        views.append({"buffer": 0, "byteOffset": len(out), "byteLength": len(new)})
        out.extend(new)
        img["bufferView"], img["mimeType"] = len(views) - 1, mime
    if tex_before:
        print(f"texturas: {tex_before / 1e6:.1f} -> {tex_after / 1e6:.1f} MB")
    while len(out) % 4:
        out.append(0)
    j["accessors"], j["bufferViews"] = accs, views   # (as imagens já apontam para views novas)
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
