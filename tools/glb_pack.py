"""Compacta um modelo .glb para carregar mais rápido no jogo, sem mudar o visual.

    python tools/glb_pack.py content/cars/models/carro.glb [--tex 1024] [--out outro.glb]

- Posições viram inteiros de 16 bits (precisão de ~0,1 mm num carro de 4 m), normais de 8 bits e
  coordenadas de textura de 16 bits: a geometria cai para menos da metade e comprime melhor no gzip.
  O jogo desfaz a conversão ao carregar (static/js/car.js, dequantize). Os limites de cada malha
  ficam em "extras.qpos" da primitiva.
- Índices viram 16 bits quando a malha tem menos de 65 536 vértices.
- --tex N: reduz texturas maiores que N pixels; PNG sem transparência vira JPEG.
- Rodar de novo num arquivo já compactado não faz nada.
Precisa de numpy (e Pillow, para --tex).
"""
import argparse
import io
import json
import struct
import sys
from pathlib import Path

import numpy as np

COMP = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
NCOMP = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def read_glb(path):
    b = Path(path).read_bytes()
    if b[:4] != b"glTF":
        sys.exit("não é um arquivo .glb")
    jlen = struct.unpack("<I", b[12:16])[0]
    j = json.loads(b[20:20 + jlen])
    off = 20 + jlen
    blen = struct.unpack("<I", b[off:off + 4])[0]
    return j, b[off + 8:off + 8 + blen]


def read_accessor(j, binb, i):
    a = j["accessors"][i]
    if "bufferView" not in a or a.get("sparse"):
        return None
    v = j["bufferViews"][a["bufferView"]]
    dt = np.dtype(COMP[a["componentType"]])
    nc = NCOMP[a["type"]]
    stride = v.get("byteStride") or dt.itemsize * nc
    start = v.get("byteOffset", 0) + a.get("byteOffset", 0)
    raw = np.frombuffer(binb, dtype=np.uint8, count=stride * (a["count"] - 1) + dt.itemsize * nc, offset=start)
    if stride == dt.itemsize * nc:
        arr = raw.view(dt).reshape(a["count"], nc)
    else:
        arr = np.lib.stride_tricks.as_strided(raw.view(dt), (a["count"], nc), (stride, dt.itemsize))
    arr = np.array(arr)
    if a.get("normalized"):
        arr = arr.astype(np.float32) / float(np.iinfo(dt).max)
    return arr


class Out:
    def __init__(self):
        self.buf = bytearray()
        self.views = []

    def add(self, data, stride=None, target=None):
        while len(self.buf) % 4:
            self.buf.append(0)
        v = {"buffer": 0, "byteOffset": len(self.buf), "byteLength": len(data)}
        if stride:
            v["byteStride"] = stride
        if target:
            v["target"] = target
        self.buf += data
        self.views.append(v)
        return len(self.views) - 1


def padded(arr, elem_bytes, stride):
    """Linhas de arr (já no tipo final) com preenchimento até 'stride' bytes."""
    rows = arr.view(np.uint8).reshape(len(arr), elem_bytes)
    out = np.zeros((len(arr), stride), np.uint8)
    out[:, :elem_bytes] = rows
    return out.tobytes()


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("glb")
    ap.add_argument("--out")
    ap.add_argument("--tex", type=int, default=0, help="lado máximo das texturas em pixels (0 = não mexe)")
    args = ap.parse_args()
    j, binb = read_glb(args.glb)
    if "KHR_mesh_quantization" in j.get("extensionsUsed", []):
        print(args.glb, "já está compactado")
        return
    size0 = Path(args.glb).stat().st_size

    # quem usa cada accessor (só converte o que for usado por primitivas comuns)
    users = {}
    for m in j.get("meshes", []):
        for p in m["primitives"]:
            ok = not p.get("targets") and p.get("mode", 4) == 4
            for sem, ai in p["attributes"].items():
                users.setdefault(ai, []).append((sem, ok))
            if "indices" in p:
                users.setdefault(p["indices"], []).append(("INDEX", ok))
    for n in j.get("nodes", []):
        if "skin" in n:
            sys.exit("modelo com skin: use o gltf-transform")

    out = Out()
    new_acc = []
    qpos = {}
    remap = {}

    def keep(i):
        """Copia o accessor como está (dados contíguos)."""
        a = dict(j["accessors"][i])
        arr = read_accessor(j, binb, i)
        if arr is None:
            sys.exit("accessor esparso ou sem dados: use o gltf-transform")
        dt = np.dtype(COMP[a["componentType"]])
        if a.get("normalized"):
            arr = np.round(arr * np.iinfo(dt).max)
        arr = np.ascontiguousarray(arr.astype(dt))
        a.pop("byteOffset", None)
        a["bufferView"] = out.add(arr.tobytes())
        return a

    for i, a in enumerate(j["accessors"]):
        sems = users.get(i, [])
        sem = sems[0][0] if sems and all(s == sems[0][0] and ok for s, ok in sems) else None
        arr = read_accessor(j, binb, i) if sem else None
        na = None
        if sem == "POSITION" and arr is not None and a["type"] == "VEC3":
            lo, hi = arr.min(0), arr.max(0)
            c, h = (lo + hi) / 2, np.maximum((hi - lo) / 2, 1e-9)
            q = np.round((arr - c) / h * 32767).astype(np.int16)
            na = {"componentType": 5122, "normalized": True, "type": "VEC3", "count": len(q),
                  "min": q.min(0).tolist(), "max": q.max(0).tolist(),
                  "bufferView": out.add(padded(q, 6, 8), 8, 34962)}
            qpos[i] = [round(float(x), 7) for x in (*c, *h)]
        elif sem == "NORMAL" and arr is not None:
            nrm = arr / np.maximum(np.linalg.norm(arr, axis=1, keepdims=True), 1e-9)
            q = np.round(nrm * 127).astype(np.int8)
            na = {"componentType": 5120, "normalized": True, "type": "VEC3", "count": len(q),
                  "bufferView": out.add(padded(q, 3, 4), 4, 34962)}
        elif sem and sem.startswith("TEXCOORD") and arr is not None and arr.min() >= 0 and arr.max() <= 1:
            q = np.round(arr * 65535).astype(np.uint16)
            na = {"componentType": 5123, "normalized": True, "type": "VEC2", "count": len(q),
                  "bufferView": out.add(q.tobytes(), 4, 34962)}
        elif sem == "INDEX" and arr is not None and arr.max() < 65535:
            q = np.ascontiguousarray(arr.reshape(-1).astype(np.uint16))
            na = {"componentType": 5123, "type": "SCALAR", "count": len(q),
                  "bufferView": out.add(q.tobytes(), None, 34963)}
        if na is None:
            na = keep(i) if "bufferView" in a else dict(a)
        remap[i] = len(new_acc)
        new_acc.append(na)

    for m in j.get("meshes", []):
        for p in m["primitives"]:
            pi = p["attributes"].get("POSITION")
            if pi in qpos:
                p.setdefault("extras", {})["qpos"] = qpos[pi]
            p["attributes"] = {k: remap[v] for k, v in p["attributes"].items()}
            if "indices" in p:
                p["indices"] = remap[p["indices"]]
            for t in p.get("targets", []):
                for k in t:
                    t[k] = remap[t[k]]

    # imagens (opcionalmente reduzidas)
    for im in j.get("images", []):
        if "bufferView" not in im:
            continue
        v = j["bufferViews"][im["bufferView"]]
        data = binb[v.get("byteOffset", 0):v.get("byteOffset", 0) + v["byteLength"]]
        if args.tex:
            from PIL import Image
            img = Image.open(io.BytesIO(data))
            alpha = img.mode in ("RGBA", "LA", "P") and img.convert("RGBA").getextrema()[3][0] < 250
            if max(img.size) > args.tex or (im.get("mimeType") == "image/png" and not alpha and len(data) > 200_000):
                if max(img.size) > args.tex:
                    k = args.tex / max(img.size)
                    img = img.resize((max(1, round(img.width * k)), max(1, round(img.height * k))), Image.LANCZOS)
                bio = io.BytesIO()
                if alpha:
                    img.save(bio, "PNG", optimize=True)
                    im["mimeType"] = "image/png"
                else:
                    img.convert("RGB").save(bio, "JPEG", quality=86, optimize=True)
                    im["mimeType"] = "image/jpeg"
                data = bio.getvalue()
        im["bufferView"] = out.add(data)

    j["accessors"] = new_acc
    j["bufferViews"] = out.views
    while len(out.buf) % 4:
        out.buf.append(0)
    j["buffers"] = [{"byteLength": len(out.buf)}]
    for key in ("extensionsUsed", "extensionsRequired"):
        j[key] = sorted(set(j.get(key, [])) | {"KHR_mesh_quantization"})

    js = json.dumps(j, separators=(",", ":")).encode()
    js += b" " * (-len(js) % 4)
    total = 12 + 8 + len(js) + 8 + len(out.buf)
    glb = (struct.pack("<III", 0x46546C67, 2, total) + struct.pack("<II", len(js), 0x4E4F534A) + js
           + struct.pack("<II", len(out.buf), 0x004E4942) + bytes(out.buf))
    dest = Path(args.out or args.glb)
    dest.write_bytes(glb)
    print(f"{dest}: {size0 // 1024} KB -> {len(glb) // 1024} KB")


if __name__ == "__main__":
    main()
