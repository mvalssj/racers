// Cenário portuário (opcional por pista, via "port" no JSON):
// mar além da linha do cais, navio atracado, guindastes, pilhas de contêineres e pátio de veículos.
import * as THREE from 'three';
import { rng, labelTexture } from './util.js';
import { pointInPoly } from './map.js';
import { buildOffshore } from './offshore.js';

const CONTAINER_COLORS = ['#c0392b', '#2e86de', '#27ae60', '#e67e22', '#8e44ad', '#7f8c8d', '#d35400', '#16a085', '#f1c40f'];
const CAR_COLORS = ['#f4f4f4', '#f4f4f4', '#f4f4f4', '#c9ccd1', '#9aa0a8', '#2b2d31', '#1f3b73', '#a8d5ba', '#f2b8c6'];

/** Prepara a geometria do cais. Chamado antes de montar o cenário (para as árvores evitarem o mar). */
export function setupPort(track) {
  const P = track.def.port;
  if (!P.quay) {
    // terminal em terra: sem mar; alinha contêineres com a primeira borda do pátio
    const [a, b] = P.yard;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const u = { x: (b[0] - a[0]) / len, z: (b[1] - a[1]) / len };
    track.quay = { A: { x: a[0], z: a[1] }, u, n: { x: u.z, z: -u.x }, len: 0, none: true };
    track.waterDist = () => -1e9;
    return;
  }
  const [A, B] = P.quay;
  const len = Math.hypot(B[0] - A[0], B[1] - A[1]);
  const u = { x: (B[0] - A[0]) / len, z: (B[1] - A[1]) / len };
  let n = { x: u.z, z: -u.x };                       // esquerda de A->B
  if (P.water_side === 'right') n = { x: -n.x, z: -n.z };
  track.quay = { A: { x: A[0], z: A[1] }, u, n, len };
  // > 0 = sobre a água; < 0 = em terra
  track.waterDist = (x, z) => (x - A[0]) * n.x + (z - A[1]) * n.z;
}

export function buildPort(track) {
  const P = track.def.port, G = track.group, { A, u, n, len } = track.quay;
  const r = rng(track.def.scenery.seed + 101);
  const heading = Math.atan2(u.x, u.z);               // gira o +Z local para a direção do cais
  const at = (s, c) => new THREE.Vector3(A.x + u.x * s + n.x * c, 0, A.z + u.z * s + n.z * c);

  const hasQuay = !track.quay.none;
  // água (só quando a pista não tem o mapa real com o mar)
  if (hasQuay && P.water !== false) {
  const water = new THREE.Mesh(new THREE.PlaneGeometry(1400, len + 1600),
    new THREE.MeshLambertMaterial({ color: P.water_color }));
  water.rotation.set(-Math.PI / 2, heading, 0, 'YXZ');
  water.position.copy(at(len / 2, 700)).setY(-0.01);
  G.add(water);
  }

  // borda do cais (faixa amarela)
  if (hasQuay && P.quay_edge !== false) {
  const edge = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.5, len), new THREE.MeshLambertMaterial({ color: 0xf1c40f }));
  edge.position.copy(at(len / 2, -0.6)).setY(0.25);
  edge.rotation.y = heading;
  G.add(edge);
  }

  // graneleiro: casco baixo, tampas de porão no convés e superestrutura na popa
  if (hasQuay && P.ship && P.ship_type === 'bulk') {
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
    if (P.ship_name) {
      const nameMat = new THREE.MeshBasicMaterial({ map: labelTexture(P.ship_name.toUpperCase(), '#23324a', '#ffffff') });
      for (const side of [-1, 1]) {
        const plate = new THREE.Mesh(new THREE.PlaneGeometry(60, 8), nameMat);
        plate.position.set(side * 16.05, 9, 20);
        plate.rotation.y = side * Math.PI / 2;
        ship.add(plate);
      }
    }
    ship.position.copy(at(len / 2, 16 + 6));
    ship.position.y = P.offshore ? (P.sea_level ?? -4.5) + 2 : 0;   // em alto-mar o mar fica abaixo do piso
    ship.rotation.y = heading;
    G.add(ship);
  }

  // navio ro-ro (transportador de veículos), atracado no meio do cais
  if (hasQuay && P.ship && P.ship_type !== 'bulk') {
    const ship = new THREE.Group();
    const hullMat = new THREE.MeshLambertMaterial({ color: 0x1d2b4a });
    const hull = new THREE.Mesh(new THREE.BoxGeometry(30, 30, 190), hullMat);
    hull.position.y = 13;
    const bottom = new THREE.Mesh(new THREE.BoxGeometry(30.2, 5, 190.2), new THREE.MeshLambertMaterial({ color: 0x9c2a2a }));
    bottom.position.y = 0.5;
    const bow = new THREE.Mesh(new THREE.CylinderGeometry(15, 15, 30, 16, 1, false, 0, Math.PI), hullMat);
    bow.position.set(0, 13, 95);
    bow.rotation.y = -Math.PI / 2;
    const bridge = new THREE.Mesh(new THREE.BoxGeometry(30, 6, 12), new THREE.MeshLambertMaterial({ color: 0xf2f2f2 }));
    bridge.position.set(0, 31, 78);
    ship.add(hull, bottom, bow, bridge);
    if (P.ship_name) {
      const nameMat = new THREE.MeshBasicMaterial({ map: labelTexture(P.ship_name.toUpperCase(), '#1d2b4a', '#ffffff') });
      for (const side of [-1, 1]) {
        const plate = new THREE.Mesh(new THREE.PlaneGeometry(90, 11), nameMat);
        plate.position.set(side * 15.05, 18, 0);
        plate.rotation.y = side * Math.PI / 2;
        ship.add(plate);
      }
    }
    ship.position.copy(at(len / 2, 15 + 8));
    ship.rotation.y = heading;
    G.add(ship);
  }

  // carregador de navios (granéis): pórtico no cais, lança sobre o porão e bica de descarga
  if (hasQuay && P.crane_style === 'shiploader') {
    const yellow = new THREE.MeshLambertMaterial({ color: 0xf0b323 });
    const grey = new THREE.MeshLambertMaterial({ color: 0x8a8f94 });
    for (let i = 0; i < P.cranes; i++) {
      const sl = new THREE.Group();
      for (const lz of [-5, 5]) for (const lx of [-4, -0.6]) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(1.2, 20, 1.2), yellow);
        leg.position.set(lx, 10, lz);
        sl.add(leg);
      }
      const deck = new THREE.Mesh(new THREE.BoxGeometry(7, 3, 12), yellow);
      deck.position.set(-2.3, 21, 0);
      const boom = new THREE.Mesh(new THREE.BoxGeometry(40, 2.4, 3.2), yellow);
      boom.position.set(18, 23, 0);
      const belt = new THREE.Mesh(new THREE.BoxGeometry(40, 0.6, 1.6), grey);
      belt.position.set(18, 24.5, 0);
      const chute = new THREE.Mesh(new THREE.BoxGeometry(2, 9, 2), grey);
      chute.position.set(36, 17.5, 0);
      sl.add(deck, boom, belt, chute);
      sl.position.copy(at(len / 2 + (i - (P.cranes - 1) / 2) * 30, 0));
      sl.rotation.y = Math.atan2(n.x, n.z) - Math.PI / 2;   // +X local aponta para o mar
      G.add(sl);
    }
  }

  // guindastes de cais (STS): a lança passa por cima da pista
  const craneMat = new THREE.MeshLambertMaterial({ color: 0xd63031 });
  const craneMat2 = new THREE.MeshLambertMaterial({ color: 0xf5f6fa });
  for (let i = 0; i < (P.crane_style === 'shiploader' || !hasQuay ? 0 : P.cranes); i++) {
    const crane = new THREE.Group();
    for (const lx of [-7, 7]) for (const lc of [-4, -0.6]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(1.4, 34, 1.4), craneMat);
      leg.position.set(lc, 17, lx);
      crane.add(leg);
    }
    const top = new THREE.Mesh(new THREE.BoxGeometry(8, 3, 16), craneMat2);
    top.position.set(-2.3, 35, 0);
    const boom = new THREE.Mesh(new THREE.BoxGeometry(80, 2.2, 3), craneMat);
    boom.position.set(12, 38, 0);       // de 28 m sobre a terra (pista) até 52 m sobre o mar
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(3, 3, 3), craneMat2);
    cabin.position.set(20, 35.5, 0);
    crane.add(top, boom, cabin);
    const s = len / 2 + (i - (P.cranes - 1) / 2) * 60;
    crane.position.copy(at(s, 0));
    crane.rotation.y = Math.atan2(n.x, n.z) - Math.PI / 2;   // +X local aponta para o mar
    G.add(crane);
  }

  // checagem de espaço livre (longe da pista, do prédio da unidade e fora d'água)
  const free = (p, margin) =>
    track.waterDist(p.x, p.z) < -4 &&
    (!P.yard || pointInPoly(p.x, p.z, P.yard)) &&
    !(track.inWater && track.inWater(p.x, p.z)) &&
    !(track.inBuilding && track.inBuilding(p.x, p.z, 3)) &&
    track.distanceToTrack(p.x, p.z) > track.wallDist + margin &&
    !(track.unitBuildingPos && Math.hypot(p.x - track.unitBuildingPos.x, p.z - track.unitBuildingPos.z) < 32);

  // sorteia pontos no pátio (polígono "yard" do JSON) ou ao redor da pista
  let { minX, maxX, minZ, maxZ } = track.bounds;
  let pad = 120;
  if (P.yard) {
    minX = Math.min(...P.yard.map(p => p[0])); maxX = Math.max(...P.yard.map(p => p[0]));
    minZ = Math.min(...P.yard.map(p => p[1])); maxZ = Math.max(...P.yard.map(p => p[1]));
    pad = 0;
  }
  const randomPoint = () => new THREE.Vector3(minX - pad + r() * (maxX - minX + pad * 2), 0, minZ - pad + r() * (maxZ - minZ + pad * 2));
  const m = new THREE.Matrix4(), q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), heading);
  const one = new THREE.Vector3(1, 1, 1);

  // contêineres em blocos
  const cont = new THREE.InstancedMesh(new THREE.BoxGeometry(2.45, 2.6, 12.2), new THREE.MeshLambertMaterial(), P.containers);
  let nc = 0;
  for (let tries = 0; tries < 600 && nc < P.containers; tries++) {
    const c0 = randomPoint();
    const rows = 3 + Math.floor(r() * 5), cols = 2 + Math.floor(r() * 3);
    for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) {
      const p = c0.clone().addScaledVector(new THREE.Vector3(u.x, 0, u.z), col * 12.8).addScaledVector(new THREE.Vector3(n.x, 0, n.z), row * 2.7);
      if (!free(p, 4)) continue;
      const levels = 1 + Math.floor(r() * 4);
      for (let lv = 0; lv < levels && nc < P.containers; lv++) {
        m.compose(p.clone().setY(1.3 + lv * 2.62), q, one);
        cont.setMatrixAt(nc, m);
        cont.setColorAt(nc, new THREE.Color(CONTAINER_COLORS[Math.floor(r() * CONTAINER_COLORS.length)]));
        nc++;
      }
    }
  }
  cont.count = nc;
  cont.castShadow = cont.receiveShadow = true;
  G.add(cont);

  // pátio de veículos (carros novos enfileirados)
  const carQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), heading + Math.PI / 2);
  const bodies = new THREE.InstancedMesh(new THREE.BoxGeometry(1.75, 0.75, 4.0), new THREE.MeshLambertMaterial(), P.parked_cars);
  const roofs = new THREE.InstancedMesh(new THREE.BoxGeometry(1.5, 0.55, 2.1), new THREE.MeshLambertMaterial({ color: 0x2a3440 }), P.parked_cars);
  let np = 0;
  for (let tries = 0; tries < 400 && np < P.parked_cars; tries++) {
    const c0 = randomPoint();
    const rows = 2 + Math.floor(r() * 3), cols = 6 + Math.floor(r() * 10);
    for (let row = 0; row < rows; row++) for (let col = 0; col < cols && np < P.parked_cars; col++) {
      const p = c0.clone().addScaledVector(new THREE.Vector3(u.x, 0, u.z), col * 2.6).addScaledVector(new THREE.Vector3(n.x, 0, n.z), row * 5.5);
      if (!free(p, 3)) continue;
      m.compose(p.clone().setY(0.6), carQ, one); bodies.setMatrixAt(np, m);
      m.compose(p.clone().setY(1.25), carQ, one); roofs.setMatrixAt(np, m);
      bodies.setColorAt(np, new THREE.Color(CAR_COLORS[Math.floor(r() * CAR_COLORS.length)]));
      np++;
    }
  }
  bodies.count = roofs.count = np;
  bodies.castShadow = true;
  G.add(bodies, roofs);

  // pilhas de granel (cones alongados) no pátio
  if (P.stockpiles) {
    let made = 0;
    for (let tries = 0; tries < 300 && made < P.stockpiles; tries++) {
      const p = randomPoint();
      const L = 16 + r() * 18, Wd = 9 + r() * 5, H = 5 + r() * 5;
      const ok = [-0.5, 0, 0.5].every(k => free(p.clone().addScaledVector(new THREE.Vector3(u.x, 0, u.z), k * L), Wd / 2 + 2));
      if (!ok) continue;
      const color = P.stockpile_colors[Math.floor(r() * P.stockpile_colors.length)];
      const pile = new THREE.Mesh(new THREE.ConeGeometry(1, 1, 10), new THREE.MeshLambertMaterial({ color }));
      pile.scale.set(Wd / 2, H, L / 2);
      pile.position.copy(p).setY(H / 2);
      pile.rotation.y = heading;
      pile.castShadow = pile.receiveShadow = true;
      G.add(pile);
      made++;
    }
  }

  // esteira transportadora elevada (galeria sobre pilares)
  if (P.conveyor && P.conveyor.length >= 2) {
    const galMat = new THREE.MeshLambertMaterial({ color: 0xb8bcc0 });
    const pillarMat = new THREE.MeshLambertMaterial({ color: 0x6e7378 });
    const H = 7;
    for (let i = 0; i < P.conveyor.length - 1; i++) {
      const [x1, z1] = P.conveyor[i], [x2, z2] = P.conveyor[i + 1];
      const segLen = Math.hypot(x2 - x1, z2 - z1), ang = Math.atan2(x2 - x1, z2 - z1);
      const gal = new THREE.Mesh(new THREE.BoxGeometry(2.6, 2.2, segLen), galMat);
      gal.position.set((x1 + x2) / 2, H, (z1 + z2) / 2);
      gal.rotation.y = ang;
      gal.castShadow = true;
      G.add(gal);
      const nP = Math.max(1, Math.floor(segLen / 25));
      const pillars = new THREE.InstancedMesh(new THREE.BoxGeometry(0.8, H - 1, 0.8), pillarMat, nP);
      const mt = new THREE.Matrix4();
      let np2 = 0;
      for (let k = 0; k < nP; k++) {
        const t = (k + 0.5) / nP;
        const px = x1 + (x2 - x1) * t, pz = z1 + (z2 - z1) * t;
        if (track.distanceToTrack(px, pz) < track.half + 1.5) continue;   // vão livre sobre a pista
        mt.makeTranslation(px, (H - 1) / 2, pz);
        pillars.setMatrixAt(np2++, mt);
      }
      pillars.count = np2;
      G.add(pillars);
    }
  }

  if (P.offshore) buildOffshore(track);
}
