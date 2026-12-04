// Terminal em alto-mar (Porto-Ilha da Intersal, em Areia Branca/RN), ligado com "offshore": true no bloco "port".
// O terminal real é uma ilha artificial de estrutura de aço, com uma ponte de ~450 m até o sistema de
// atracação e carregamento de navios. O sal chega em barcaças, puxadas por rebocadores desde Areia Branca,
// e é descarregado por guindastes de caçamba. Aqui ficam:
//  - o mar alguns metros abaixo do piso ("sea_level"), com a borda da plataforma, as estacas, as defensas e os cabeços;
//  - a pista e a ponte sobre tabuleiros apoiados em estacas de aço, com contraventamento em X;
//  - a plataforma do carregador, os dolfins de atracação ligados por passarelas e as amarras do navio;
//  - as barcaças com sal sob os guindastes de descarga, os rebocadores e um comboio a caminho da costa;
//  - o prédio de operação, a oficina, a caixa d'água, as torres de iluminação e as luzes de navegação (piscando);
//  - navios graneleiros fundeados esperando a vez.
import * as THREE from 'three';
import { rng } from './util.js';
import { pointInPoly } from './map.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const UP = V(0, 1, 0);

/** Acumula instâncias de uma mesma geometria e cria um InstancedMesh no fim (poucas chamadas de desenho). */
class Batch {
  constructor(geo, mat, opts = {}) { this.geo = geo; this.mat = mat; this.list = []; this.opts = opts; }
  add(pos, quat, scale) { this.list.push(new THREE.Matrix4().compose(pos, quat || new THREE.Quaternion(), scale || V(1, 1, 1))); }
  /** Caixa/cilindro entre dois pontos (estacas inclinadas, travessas, cabos). */
  between(a, b, thick) {
    const d = b.clone().sub(a), len = d.length();
    if (len < 0.01) return;
    const q = new THREE.Quaternion().setFromUnitVectors(UP, d.normalize());
    this.add(a.clone().add(b).multiplyScalar(0.5), q, V(thick, len, thick));
  }
  flush(G) {
    if (!this.list.length) return;
    const m = new THREE.InstancedMesh(this.geo, this.mat, this.list.length);
    this.list.forEach((mt, i) => m.setMatrixAt(i, mt));
    m.castShadow = !!this.opts.cast; m.receiveShadow = !!this.opts.receive;
    G.add(m);
  }
}

/** Graneleiro (mesmo desenho do navio atracado), com a linha d'água em y = 0 do grupo. */
export function bulkShip(labelMat) {
  const ship = new THREE.Group();
  const hullMat = new THREE.MeshLambertMaterial({ color: 0x23324a });
  const hull = new THREE.Mesh(new THREE.BoxGeometry(32, 13, 190), hullMat);
  hull.position.y = 7.5;
  const bottom = new THREE.Mesh(new THREE.BoxGeometry(32.2, 4, 190.2), new THREE.MeshLambertMaterial({ color: 0x9c2a2a }));
  bottom.position.y = 0.5;
  const bow = new THREE.Mesh(new THREE.CylinderGeometry(16, 16, 13, 16, 1, false, 0, Math.PI), hullMat);
  bow.position.set(0, 7.5, 95);
  bow.rotation.y = -Math.PI / 2;
  ship.add(hull, bottom, bow);
  const hatchMat = new THREE.MeshLambertMaterial({ color: 0x5d6b3a });
  for (let k = 0; k < 7; k++) {
    const h = new THREE.Mesh(new THREE.BoxGeometry(22, 1.6, 17), hatchMat);
    h.position.set(0, 14.8, 70 - k * 22);
    ship.add(h);
  }
  const sup = new THREE.Mesh(new THREE.BoxGeometry(28, 16, 14), new THREE.MeshLambertMaterial({ color: 0xf2f2f2 }));
  sup.position.set(0, 22, -82);
  const funnel = new THREE.Mesh(new THREE.BoxGeometry(5, 7, 5), new THREE.MeshLambertMaterial({ color: 0xc0392b }));
  funnel.position.set(0, 33, -86);
  ship.add(sup, funnel);
  // guindastes de bordo (os graneleiros "handymax" que usam o terminal costumam ter 4)
  const craneMat = new THREE.MeshLambertMaterial({ color: 0xd9a21b });
  for (let k = 0; k < 4; k++) {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 1.1, 8, 8), craneMat);
    post.position.set(0, 18, 59 - k * 44);
    const jib = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.8, 22), craneMat);
    jib.position.set(0, 20.5, 59 - k * 44 - 10);
    jib.rotation.x = -0.35;
    ship.add(post, jib);
  }
  if (labelMat) {
    for (const side of [-1, 1]) {
      const plate = new THREE.Mesh(new THREE.PlaneGeometry(60, 8), labelMat);
      plate.position.set(side * 16.05, 9, 20);
      plate.rotation.y = side * Math.PI / 2;
      ship.add(plate);
    }
  }
  // o casco começa em y = -1.5: sobe 2 m para a faixa vermelha ficar na linha d'água
  ship.children.forEach(c => { c.position.y -= 2; c.castShadow = true; });
  return ship;
}

function windowsTexture(cols, rows, wall, glass) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = wall; g.fillRect(0, 0, 256, 128);
  g.fillStyle = '#1f5fa8'; g.fillRect(0, 0, 256, 10);          // faixa azul (cor da empresa) no topo
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    g.fillStyle = glass;
    g.fillRect(8 + i * (240 / cols), 22 + j * (100 / rows), 240 / cols - 10, 100 / rows - 16);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function buildOffshore(track) {
  const P = track.def.port, G = track.group, data = track.mapData || {};
  const SEA = P.sea_level ?? -4.5;
  const r = rng(track.def.scenery.seed + 303);
  const island = (data.islands || [])[0];
  if (!island) return;
  const inIsland = (x, z) => pointInPoly(x, z, island);
  const { A, u, n, len } = track.quay;
  const at = (s, c, y = 0) => V(A.x + u.x * s + n.x * c, y, A.z + u.z * s + n.z * c);
  const qHeading = Math.atan2(u.x, u.z);
  const yawQ = (a) => new THREE.Quaternion().setFromAxisAngle(UP, a);

  const steel = new THREE.MeshLambertMaterial({ color: 0x4d555d });
  const concrete = new THREE.MeshLambertMaterial({ color: 0x9fa1a0 });
  const deckMat = new THREE.MeshLambertMaterial({ color: 0x8d8f90 });
  const dark = new THREE.MeshLambertMaterial({ color: 0x1c2226 });
  const black = new THREE.MeshLambertMaterial({ color: 0x151515 });
  const yellow = new THREE.MeshLambertMaterial({ color: 0xf0b323 });
  const white = new THREE.MeshLambertMaterial({ color: 0xf1f1ee });

  const box = new THREE.BoxGeometry(1, 1, 1);
  const cyl = new THREE.CylinderGeometry(0.5, 0.5, 1, 10);
  const piles = new Batch(cyl, steel);
  const braces = new Batch(box, steel);
  const decks = new Batch(box, deckMat, { receive: true });
  const darkB = new Batch(box, dark);
  const fenders = new Batch(box, black);
  const bollards = new Batch(new THREE.CylinderGeometry(0.3, 0.38, 0.7, 8), black);
  const concB = new Batch(box, concrete, { cast: true, receive: true });
  const yellowB = new Batch(box, yellow);
  const PILE_R = 1.1;   // diâmetro da estaca (m)

  // ---- borda da ilha: laje com 2,5 m de espessura, estacas por baixo, defensas e cabeços na beirada
  for (let i = 0; i < island.length; i++) {
    const [x1, z1] = island[i], [x2, z2] = island[(i + 1) % island.length];
    const L = Math.hypot(x2 - x1, z2 - z1);
    if (L < 1) continue;
    const ang = Math.atan2(x2 - x1, z2 - z1), q = yawQ(ang);
    const tx = (x2 - x1) / L, tz = (z2 - z1) / L;
    // normal para fora: testa um ponto ao lado
    let ox = tz, oz = -tx;
    const mx = (x1 + x2) / 2, mz = (z1 + z2) / 2;
    if (inIsland(mx + ox * 2, mz + oz * 2)) { ox = -ox; oz = -oz; }
    concB.add(V(mx - ox * 0.6, -1.3, mz - oz * 0.6), q, V(1.2, 2.5, L + 1.2));             // face da laje
    darkB.add(V(mx - ox * 5, (SEA - 1 - 2.5) / 2, mz - oz * 5), q, V(1, -SEA - 1.5, L));     // sombra sob a laje
    // faixa de segurança em trechos: some onde a pista cruza a borda (saída para a ponte)
    for (let d = 0; d < L; d += 3.5) {
      const seg = Math.min(3.5, L - d), px = x1 + tx * (d + seg / 2), pz = z1 + tz * (d + seg / 2);
      if (track.distanceToTrack(px, pz) < track.wallDist + 1.5) continue;
      yellowB.add(V(px - ox * 0.5, 0.12, pz - oz * 0.5), q, V(0.5, 0.25, seg));
    }
    for (let d = 3; d < L - 1; d += 7) {
      const px = x1 + tx * d, pz = z1 + tz * d;
      const onTrack = track.distanceToTrack(px, pz) < track.wallDist + 1.5;
      piles.add(V(px - ox * 1.6, (SEA - 3 - 2.5) / 2, pz - oz * 1.6), null, V(PILE_R, -SEA + 0.5, PILE_R));
      piles.add(V(px - ox * 4.5, (SEA - 3 - 2.5) / 2, pz - oz * 4.5), null, V(PILE_R, -SEA + 0.5, PILE_R));
      if (onTrack) continue;
      fenders.add(V(px + ox * 0.15, -1.4, pz + oz * 0.15), q, V(0.5, 2.0, 1.4));
      if ((d / 7 | 0) % 2 === 0) bollards.add(V(px - ox * 1.3, 0.35, pz - oz * 1.3));
    }
  }

  // ---- tabuleiros sobre estacas: a pista (fora da ilha) e a ponte real do mapa
  const deckRun = (pts, width, top, bent = 15) => {
    // pts: lista de Vector3 (x, z) ao longo do eixo; cobre só o trecho sobre a água
    let acc = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const L = Math.hypot(b.x - a.x, b.z - a.z);
      if (L < 0.01) continue;
      const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2;
      acc += L;
      if (inIsland(mx, mz)) continue;
      const ang = Math.atan2(b.x - a.x, b.z - a.z), q = yawQ(ang);
      decks.add(V(mx, top - 0.8, mz), q, V(width, 1.6, L + 0.6));
      if (acc >= bent) {
        acc = 0;
        const nx = Math.cos(ang), nz = -Math.sin(ang);      // lateral
        const hw = width / 2 - 1.2;
        const y0 = SEA - 3, y1 = top - 1.6;
        const pA = V(mx + nx * hw, 0, mz + nz * hw), pB = V(mx - nx * hw, 0, mz - nz * hw);
        piles.add(pA.clone().setY((y0 + y1) / 2), null, V(PILE_R, y1 - y0, PILE_R));
        piles.add(pB.clone().setY((y0 + y1) / 2), null, V(PILE_R, y1 - y0, PILE_R));
        braces.add(V(mx, y1 - 0.5, mz), q, V(width, 1.0, 1.2));                     // travessa
        braces.between(pA.clone().setY(y1 - 1), pB.clone().setY(SEA + 0.6), 0.35);  // X
        braces.between(pB.clone().setY(y1 - 1), pA.clone().setY(SEA + 0.6), 0.35);
      }
    }
  };
  const step = 2;   // amostras de ~2 m: tabuleiro em trechos de ~4 m
  const tp = [];
  for (let i = 0; i <= track.samples.length; i += step) tp.push(track.samples[i % track.samples.length]);
  deckRun(tp, track.wallDist * 2 + 1.2, -0.03);
  for (const p of data.piers || []) if (p.p && p.p.length >= 2) deckRun(p.p.map(([x, z]) => V(x, 0, z)), p.w + 1, 0.28, 12);

  // ---- plataforma do carregador de navios (ao longo do cais) e trilhos do carregador
  if (!track.quay.none) {
    const s0 = -8, s1 = len + 8, c0 = -14, c1 = 0.6;
    const mid = at((s0 + s1) / 2, (c0 + c1) / 2);
    decks.add(mid.clone().setY(-0.9), yawQ(qHeading), V(c1 - c0, 1.8, s1 - s0));
    for (let s = s0 + 3; s <= s1 - 3; s += 8) for (const c of [c0 + 1.5, c1 - 1.5, (c0 + c1) / 2]) {
      const p = at(s, c);
      piles.add(p.setY((SEA - 3 - 1.8) / 2), null, V(PILE_R, -SEA + 1.2, PILE_R));
    }
    for (const c of [-4.2, -0.4]) braces.add(at(len / 2, c, 0.05), yawQ(qHeading), V(0.25, 0.12, s1 - s0 - 4));
    for (let s = s0 + 2; s < s1; s += 6) {
      fenders.add(at(s, c1 + 0.2, -1.2), yawQ(qHeading), V(0.6, 2.2, 1.6));
      bollards.add(at(s + 3, c1 - 1.2, 0.35));
    }

    // dolfins de atracação (com defensas) e de amarração, ligados por passarelas
    const capGeo = new THREE.CylinderGeometry(3, 3, 1, 16);
    const caps = new Batch(capGeo, concrete, { cast: true, receive: true });
    const walk = new Batch(box, steel);
    const dolphins = [];
    for (const k of [-1, 1]) {
      for (const [ds, dc, kind] of [[50, 2.6, 'b'], [80, 2.6, 'b'], [118, -6, 'm'], [150, -10, 'm']]) {
        const s = len / 2 + k * ds;
        const p = at(s, dc);
        caps.add(p.clone().setY(1.0), null, V(1, 2.6, 1));
        for (const [a, b] of [[1.6, 1.6], [-1.6, 1.6], [1.6, -1.6], [-1.6, -1.6]])
          piles.add(V(p.x + a, (SEA - 3 - 0.3) / 2, p.z + b), null, V(PILE_R, -SEA + 2.7, PILE_R));
        if (kind === 'b') fenders.add(at(s, dc + 3.2, 0.2), yawQ(qHeading), V(0.8, 3.4, 3.2));
        bollards.add(p.clone().setY(2.6));
        dolphins.push({ s, p, k });
      }
    }
    // passarelas: plataforma -> dolfins, dolfim -> dolfim
    for (const k of [-1, 1]) {
      const list = dolphins.filter(d => d.k === k).sort((a, b) => Math.abs(a.s - len / 2) - Math.abs(b.s - len / 2));
      let prev = at(k < 0 ? s0 : s1, -2, 0);
      for (const d of list) {
        const a = prev.clone().setY(1.8), b = d.p.clone().setY(1.8);
        const Lw = a.distanceTo(b) - 5.5;
        if (Lw > 1) {
          const q = yawQ(Math.atan2(b.x - a.x, b.z - a.z));
          walk.add(a.clone().lerp(b, 0.5), q, V(1.4, 0.3, Lw));
          for (const side of [-0.7, 0.7]) {
            const off = V(Math.cos(Math.atan2(b.x - a.x, b.z - a.z)) * side, 1.0, -Math.sin(Math.atan2(b.x - a.x, b.z - a.z)) * side);
            walk.add(a.clone().lerp(b, 0.5).add(off), q, V(0.06, 0.06, Lw));   // corrimão
          }
        }
        prev = d.p;
      }
    }
    caps.flush(G); walk.flush(G);

    // amarras do navio atracado (proa, popa e "springs") até os dolfins
    if (P.ship) {
      const lines = new Batch(new THREE.CylinderGeometry(0.5, 0.5, 1, 4), new THREE.MeshLambertMaterial({ color: 0xd8d2bf }));
      const deckY = SEA + 9.5;
      for (const d of dolphins) {
        const onShip = at(len / 2 + Math.sign(d.s - len / 2) * Math.min(88, Math.abs(d.s - len / 2) * 0.55), 7, deckY);
        lines.between(onShip, d.p.clone().setY(2.8), 0.14);
      }
      lines.flush(G);
    }
  }

  // ---- descarga de barcaças: pórtico com lança sobre o mar, caçamba, moega e barcaça com sal embaixo
  const edges = [];
  for (let i = 0; i < island.length; i++) {
    const [x1, z1] = island[i], [x2, z2] = island[(i + 1) % island.length];
    const L = Math.hypot(x2 - x1, z2 - z1);
    if (L < 40) continue;
    const tx = (x2 - x1) / L, tz = (z2 - z1) / L;
    let ox = tz, oz = -tx;
    if (inIsland((x1 + x2) / 2 + ox * 2, (z1 + z2) / 2 + oz * 2)) { ox = -ox; oz = -oz; }
    // o lado da ponte (cais de navios) não recebe barcaça
    if (!track.quay.none && Math.hypot((x1 + x2) / 2 - A.x, (z1 + z2) / 2 - A.z) < 120) continue;
    edges.push({ x1, z1, tx, tz, ox, oz, L });
  }
  const clearOf = (x, z, m) => track.distanceToTrack(x, z) > track.wallDist + m &&
    !(track.unitBuildingPos && Math.hypot(x - track.unitBuildingPos.x, z - track.unitBuildingPos.z) < 18);
  const spots = [];
  for (const e of edges) for (let d = 15; d < e.L - 15; d += 4) {
    const sx = e.x1 + e.tx * d - e.ox * 1.8, sz = e.z1 + e.tz * d - e.oz * 1.8;
    if (!clearOf(sx, sz, 0.8)) continue;
    let span = 0;
    for (let w = 20; w <= 46; w += 2) {
      const ix = sx - e.ox * w, iz = sz - e.oz * w;
      if (inIsland(ix, iz) && clearOf(ix, iz, 1.5)) { span = w; break; }
    }
    if (span) spots.push({ e, d, sx, sz, span });
  }
  // até 2 guindastes, afastados entre si
  const cranes = [];
  for (const s of spots.sort((a, b) => a.span - b.span)) {
    if (cranes.length >= 2) break;
    if (cranes.some(c => Math.hypot(c.sx - s.sx, c.sz - s.sz) < 34)) continue;
    cranes.push(s);
  }
  const craneMat = new THREE.MeshLambertMaterial({ color: 0x2f6db5 });
  const cB = new Batch(box, craneMat, { cast: true });
  const cable = new Batch(box, new THREE.MeshLambertMaterial({ color: 0x222222 }));
  const barges = [];
  for (const c of cranes) {
    const { e, sx, sz, span } = c;
    const yaw = Math.atan2(e.ox, e.oz), q = yawQ(yaw);                // +Z local aponta para o mar
    const local = (lx, y, lz) => V(sx + Math.cos(yaw) * lx + e.ox * lz, y, sz - Math.sin(yaw) * lx + e.oz * lz);
    const H = 19;
    for (const lx of [-5, 5]) for (const lz of [0, -span]) {
      cB.add(local(lx, H / 2, lz), q, V(1.3, H, 1.3));
      yellowB.add(local(lx, 0.6, lz), q, V(1.6, 1.2, 3.2));           // truque das rodas (trilho)
    }
    for (const lx of [-5, 5]) cB.add(local(lx, H + 0.8, (-span + 30) / 2), q, V(1.5, 1.8, span + 30));   // vigas + lança
    for (const lz of [0, -span]) cB.add(local(0, H + 0.8, lz), q, V(11.5, 1.6, 1.4));
    cB.add(local(0, H + 4, -span + 4), q, V(9, 5, 7));                    // casa de máquinas
    cB.add(local(0, H + 6.5, 10), q, V(1, 8, 1));                         // torre do tirante
    cable.between(local(0, H + 10.5, 10), local(0, H + 1.7, 29), 0.12);
    cable.between(local(0, H + 10.5, 10), local(0, H + 1.7, -span + 2), 0.12);
    const trolleyZ = 10 + r() * 14;
    cB.add(local(0, H + 2.2, trolleyZ), q, V(4, 1.6, 3));                 // carro da caçamba
    const grabY = SEA + 6 + r() * 6;
    cable.between(local(-0.6, H + 1.4, trolleyZ), local(-0.6, grabY + 1.2, trolleyZ), 0.06);
    cable.between(local(0.6, H + 1.4, trolleyZ), local(0.6, grabY + 1.2, trolleyZ), 0.06);
    yellowB.add(local(0, grabY, trolleyZ), q, V(2.6, 2.2, 2.2));          // caçamba
    // moega (funil) em terra, sob a lança, alimentando a esteira
    cB.add(local(0, 7, -3.5), q, V(6, 4, 6));
    for (const lx of [-2.6, 2.6]) for (const lz of [-1, -6]) cB.add(local(lx, 2.5, lz), q, V(0.5, 5, 0.5));
    barges.push({ p: local(0, 0, 13), yaw });
  }
  cB.flush(G); cable.flush(G);

  // barcaças (casco, braçola do porão e sal) e rebocadores
  const hullMat = new THREE.MeshLambertMaterial({ color: 0x3e4a3c });
  const saltMat = new THREE.MeshLambertMaterial({ color: 0xf3f2ec });
  const hullB = new Batch(box, hullMat, { cast: true });
  const saltB = new Batch(new THREE.CylinderGeometry(0.5, 1, 1, 4, 1), saltMat, { cast: true });
  const tugHull = new Batch(box, new THREE.MeshLambertMaterial({ color: 0xb23a2a }), { cast: true });
  const tugTop = new Batch(box, white, { cast: true });
  const barge = (p, yaw, loaded = 1) => {
    const q = yawQ(yaw + Math.PI / 2);                       // comprida ao longo da borda
    hullB.add(p.clone().setY(SEA + 0.7), q, V(13, 3.4, 62));
    for (const side of [-1, 1]) {
      const off = V(Math.cos(yaw + Math.PI / 2) * side * 5.6, 0, -Math.sin(yaw + Math.PI / 2) * side * 5.6);
      hullB.add(p.clone().add(off).setY(SEA + 2.9), q, V(0.6, 1.0, 58));
    }
    // pirâmide de 4 lados girada 45° para as faces ficarem alinhadas com o casco
    if (loaded > 0) saltB.add(p.clone().setY(SEA + 2.2 + loaded * 1.2), yawQ(yaw + Math.PI / 2 + Math.PI / 4), V(7, loaded * 2.4, 7));
  };
  const tug = (p, yaw) => {
    const q = yawQ(yaw);
    tugHull.add(p.clone().setY(SEA + 0.9), q, V(8, 3, 24));
    tugTop.add(p.clone().add(V(Math.sin(yaw) * -2, 0, Math.cos(yaw) * -2)).setY(SEA + 4.2), q, V(6, 3.6, 8));
    tugTop.add(p.clone().add(V(Math.sin(yaw) * -3, 0, Math.cos(yaw) * -3)).setY(SEA + 7), q, V(4, 2, 4));
  };
  barges.forEach((b, i) => {
    barge(b.p, b.yaw, i === 0 ? 0.55 : 1);
    if (i === barges.length - 1) {
      // rebocador encostado na popa da barcaça
      const along = V(Math.cos(b.yaw), 0, -Math.sin(b.yaw));
      tug(b.p.clone().addScaledVector(along, 44), b.yaw + Math.PI / 2);
    }
  });
  // comboio vindo de Areia Branca (a costa fica a sudoeste)
  const c0 = V(-380, 0, 520), cy = Math.atan2(380, -520);
  barge(c0, cy - Math.PI / 2, 1);
  tug(c0.clone().add(V(Math.sin(cy) * -46, 0, Math.cos(cy) * -46)), cy);
  hullB.flush(G); saltB.flush(G); tugHull.flush(G); tugTop.flush(G);

  // ---- prédios de apoio dentro da ilha (fora do pátio de sal e da pista)
  const yard = P.yard;
  const fits = (x, z, hw, hd) => {
    for (const [a, b] of [[0, 0], [hw, hd], [-hw, hd], [hw, -hd], [-hw, -hd]]) {
      const px = x + a, pz = z + b;
      if (!inIsland(px, pz) || (yard && pointInPoly(px, pz, yard)) || !clearOf(px, pz, 2)) return false;
      if (cranes.some(c => Math.hypot(c.sx - px, c.sz - pz) < c.span + 6)) return false;
    }
    return true;
  };
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of island) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); }
  const taken = [];
  const place = (hw, hd) => {
    for (let k = 0; k < 900; k++) {
      const x = minX + r() * (maxX - minX), z = minZ + r() * (maxZ - minZ);
      if (!fits(x, z, hw, hd)) continue;
      if (taken.some(t => Math.abs(t.x - x) < t.hw + hw + 4 && Math.abs(t.z - z) < t.hd + hd + 4)) continue;
      taken.push({ x, z, hw, hd });
      return V(x, 0, z);
    }
    return null;
  };
  const ops = place(10, 6);
  if (ops) {
    const tex = windowsTexture(8, 2, '#eceae4', '#2a3d52');
    const mats = [new THREE.MeshLambertMaterial({ map: tex }), new THREE.MeshLambertMaterial({ map: tex }),
      new THREE.MeshLambertMaterial({ color: 0xcfcfc9 }), white,
      new THREE.MeshLambertMaterial({ map: tex }), new THREE.MeshLambertMaterial({ map: tex })];
    const b = new THREE.Mesh(new THREE.BoxGeometry(20, 8, 12), mats);
    b.position.copy(ops).setY(4);
    b.castShadow = b.receiveShadow = true;
    const ant = new THREE.Mesh(new THREE.BoxGeometry(0.3, 9, 0.3), steel);
    ant.position.copy(ops).add(V(7, 12.5, 3));
    G.add(b, ant);
  }
  const shop = place(9, 7);
  if (shop) {
    const b = new THREE.Mesh(new THREE.BoxGeometry(18, 7, 14), new THREE.MeshLambertMaterial({ color: 0xa9b0b5 }));
    b.position.copy(shop).setY(3.5);
    const door = new THREE.Mesh(new THREE.BoxGeometry(6, 5, 0.2), new THREE.MeshLambertMaterial({ color: 0x5a6168 }));
    door.position.copy(shop).add(V(0, 2.5, 7.05));
    b.castShadow = b.receiveShadow = true;
    G.add(b, door);
  }
  const tank = place(3.5, 3.5);
  if (tank) {
    const t = new THREE.Mesh(new THREE.CylinderGeometry(3, 3, 5, 16), white);
    t.position.copy(tank).setY(10.5);
    t.castShadow = true;
    G.add(t);
    for (const [a, b] of [[2, 2], [-2, 2], [2, -2], [-2, -2]]) braces.add(tank.clone().add(V(a, 4, b)), null, V(0.35, 8, 0.35));
  }

  // ---- torres de iluminação do pátio e luzes de navegação
  const lampMat = new THREE.MeshBasicMaterial({ color: 0xfff1c9 });
  const lamps = new Batch(box, lampMat);
  for (let k = 0; k < 4; k++) {
    const p = place(1.2, 1.2);
    if (!p) break;
    piles.add(p.clone().setY(12.5), null, V(0.7, 25, 0.7));
    braces.add(p.clone().setY(25.3), null, V(3.6, 0.5, 1.2));
    lamps.add(p.clone().setY(24.9), null, V(3.2, 0.3, 0.9));
  }
  const red = new THREE.MeshBasicMaterial({ color: 0xff2a1a });
  const green = new THREE.MeshBasicMaterial({ color: 0x1aff5a });
  const amber = new THREE.MeshBasicMaterial({ color: 0xffc21a });
  const bulb = new THREE.SphereGeometry(0.45, 10, 8);
  const navGroup = new THREE.Group();
  const nav = (p, mat, h = 4) => {
    braces.add(p.clone().setY(h / 2), null, V(0.25, h, 0.25));
    const s = new THREE.Mesh(bulb, mat);
    s.position.copy(p).setY(h + 0.3);
    navGroup.add(s);
  };
  // cantos da ilha: vermelho a bombordo de quem chega pelo sul, verde do outro lado
  const ic = island.reduce((a, [x, z]) => [a[0] + x / island.length, a[1] + z / island.length], [0, 0]);
  for (const [x, z] of island) {
    const dx = x - ic[0], dz = z - ic[1], dl = Math.hypot(dx, dz) || 1;
    const p = V(x - dx / dl * 1.5, 0, z - dz / dl * 1.5);
    if (!clearOf(p.x, p.z, 0.5)) continue;
    nav(p, x < ic[0] ? red : green);
  }
  if (!track.quay.none) for (const s of [-8, len + 8]) nav(at(s, -1), amber, 5);
  G.add(navGroup);
  track.tickers = [...(track.tickers || []), (t) => { navGroup.visible = (t % 2) < 1.1; }];   // pisca (1,1 s aceso)

  piles.flush(G); braces.flush(G); decks.flush(G); darkB.flush(G); fenders.flush(G);
  bollards.flush(G); concB.flush(G); yellowB.flush(G); lamps.flush(G);

  // ---- graneleiros fundeados esperando atracação
  for (const [x, z, a] of P.anchored || [[760, -620, 0.6], [-980, -260, 2.3]]) {
    const s = bulkShip(null);
    s.position.set(x, SEA, z);
    s.rotation.y = a;
    G.add(s);
  }
}
