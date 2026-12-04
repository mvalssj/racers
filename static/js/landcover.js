// Cobertura do solo real (gerada por tools/landcover.py): pinta o chão por classe
// (asfalto, terra, grama, mata, água) e planta a mata onde ela existe de verdade.
import * as THREE from 'three';
import { rng } from './util.js';
import { groundDetail } from './look.js';

const LOOK = {
  nada: null,
  asfalto: ['#7b7d7f', '#8a8b8c', '#6f7173'],
  terra: ['#a47a52', '#b38a5e', '#97704b'],
  grama: ['#7c9a4a', '#6f8f42', '#88a557'],
  mata: ['#3d5a2a', '#35512a', '#44612f'],
  agua: ['#35586a', '#2f5163', '#3a5f70'],
};

/** Baixa o PNG e devolve a grade de classes (um índice por célula). */
export async function loadLandcover(info) {
  const img = new Image();
  img.src = info.url;
  await img.decode();
  const c = document.createElement('canvas');
  c.width = info.cols; c.height = info.rows;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const px = ctx.getImageData(0, 0, info.cols, info.rows).data;
  const names = Object.keys(info.classes), cols = Object.values(info.classes);
  const grid = new Uint8Array(info.cols * info.rows);
  for (let i = 0; i < grid.length; i++) {
    const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
    let best = 0, bd = Infinity;
    cols.forEach(([cr, cg, cb], k) => { const d = (r - cr) ** 2 + (g - cg) ** 2 + (b - cb) ** 2; if (d < bd) { bd = d; best = k; } });
    grid[i] = best;
  }
  return { ...info, names, grid };
}

export function buildLandcover(track, lc) {
  const G = track.group, r = rng(track.def.scenery.seed + 31);
  const { cols, rows, names, grid } = lc;
  const x0 = lc.x - lc.w / 2, z0 = lc.z - lc.h / 2, cw = lc.w / cols, ch = lc.h / rows;
  const idx = Object.fromEntries(names.map((n, i) => [n, i]));
  track.landClass = (x, z) => {
    const i = Math.floor((x - x0) / cw), j = Math.floor((z - z0) / ch);
    return i < 0 || j < 0 || i >= cols || j >= rows ? null : names[grid[j * cols + i]];
  };

  // ---- textura do chão: cores por célula, ampliada com suavização, mais granulado
  const small = document.createElement('canvas');
  small.width = cols; small.height = rows;
  const sctx = small.getContext('2d');
  const im = sctx.createImageData(cols, rows);
  const base = new THREE.Color(track.def.theme.ground), tmp = new THREE.Color();
  // mesma cor da água do mapa (OSM), para mar e lagos não mudarem de tom na borda
  const wc = track.def.port?.water_color || '#1f6f9a';
  const water = [wc, wc, wc];
  for (let i = 0; i < grid.length; i++) {
    const look = names[grid[i]] === 'agua' ? water : LOOK[names[grid[i]]];
    if (look) tmp.set(look[Math.floor(r() * look.length)]); else tmp.copy(base);
    // borda: funde com a cor do chão do tema para não aparecer o "recorte"
    const cx = i % cols, cy = Math.floor(i / cols);
    const edge = Math.min(cx, cy, cols - 1 - cx, rows - 1 - cy) / (Math.min(cols, rows) * 0.08);
    if (edge < 1) tmp.lerp(base, 1 - Math.max(0, edge));
    im.data[i * 4] = tmp.r * 255; im.data[i * 4 + 1] = tmp.g * 255; im.data[i * 4 + 2] = tmp.b * 255; im.data[i * 4 + 3] = 255;
  }
  sctx.putImageData(im, 0, 0);
  const up = Math.max(1, Math.min(4, Math.floor(4096 / Math.max(cols, rows))));
  const big = document.createElement('canvas');
  big.width = cols * up; big.height = rows * up;
  const b = big.getContext('2d');
  b.imageSmoothingEnabled = true;
  b.imageSmoothingQuality = 'high';
  b.drawImage(small, 0, 0, big.width, big.height);
  for (let k = 0; k < big.width * big.height / 10; k++) {
    b.fillStyle = `rgba(${r() < 0.5 ? '0,0,0' : '255,255,255'},${r() * 0.08})`;
    b.fillRect(r() * big.width, r() * big.height, 1 + r() * 2, 1 + r() * 2);
  }
  const tex = new THREE.CanvasTexture(big);
  tex.anisotropy = 8;
  // polygonOffset: ruas, água e áreas do OSM, desenhadas por cima, sempre ganham na profundidade
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(lc.w, lc.h),
    groundDetail(new THREE.MeshLambertMaterial({ map: tex, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 })));
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(lc.x, -0.045, lc.z);
  ground.receiveShadow = true;
  G.add(ground);

  // ---- mata: árvores onde a classificação diz "mata" (mais densa perto da pista)
  const forest = idx.mata, grass = idx.grama;
  const cand = [];
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const c = grid[j * cols + i];
    if (c !== forest && c !== grass) continue;
    const x = x0 + (i + r()) * cw, z = z0 + (j + r()) * ch;
    const p = c === forest ? 0.11 : 0.006;
    if (r() < p) cand.push([x, z]);
  }
  const MAX = 9000;
  const trees = [];
  const cxT = (track.bounds.minX + track.bounds.maxX) / 2, czT = (track.bounds.minZ + track.bounds.maxZ) / 2;
  const reach = Math.max(track.bounds.maxX - track.bounds.minX, track.bounds.maxZ - track.bounds.minZ) / 2 + 250;
  // mais perto da pista primeiro: se o limite de árvores estourar, quem fica sem é o horizonte
  cand.sort((a, b) => Math.hypot(a[0] - cxT, a[1] - czT) - Math.hypot(b[0] - cxT, b[1] - czT));
  for (const [x, z] of cand) {
    // longe da pista: rareia (a mata continua, mas com menos árvores para economizar)
    const far = Math.hypot(x - cxT, z - czT) > reach;
    if (far && r() > 0.35) continue;
    if (track.distanceToTrack(x, z) < track.wallDist + 3) continue;
    if (track.inBuilding && track.inBuilding(x, z, 2)) continue;
    if (track.inWater && track.inWater(x, z)) continue;
    if (track.unitBuildingPos && Math.hypot(x - track.unitBuildingPos.x, z - track.unitBuildingPos.z) < 20) continue;
    trees.push([x, z]);
    if (trees.length >= MAX) break;
  }
  if (!trees.length) return;
  const trunks = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.25, 0.4, 1, 5),
    new THREE.MeshLambertMaterial({ color: 0x5b4328 }), trees.length);
  const crowns = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1),
    new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true }), trees.length);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), col = new THREE.Color();
  trees.forEach(([x, z], k) => {
    const size = 2.6 + r() * 2.8, trunkH = 2 + r() * 3;
    m.compose(p.set(x, trunkH / 2, z), q, s.set(1, trunkH, 1)); trunks.setMatrixAt(k, m);
    q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, r() * Math.PI);
    m.compose(p.set(x, trunkH + size * 0.6, z), q, s.set(size, size * (0.7 + r() * 0.35), size)); crowns.setMatrixAt(k, m);
    q.identity();
    crowns.setColorAt(k, col.setHSL(0.24 + r() * 0.1, 0.38 + r() * 0.2, 0.2 + r() * 0.12));
  });
  crowns.castShadow = true;
  G.add(trunks, crowns);
  track.forestTrees = trees.length;
}
