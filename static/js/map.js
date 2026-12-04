// Mapa real (OpenStreetMap) ao redor da pista: mar, prédios, ruas, píeres, áreas verdes e árvores.
// Cada camada vira UMA malha (geometrias mescladas) para manter o jogo leve.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { rng } from './util.js';
import { facadeMaterial, setKind, waterMaterial, asphaltDetail, groundDetail } from './look.js';

// tons de fachada (Salvador tem casario colorido) e de galpões
const HOUSE_COLORS = ['#efe3c8', '#e8c9a0', '#d9a5a0', '#a9c6dc', '#f3efe6', '#c9d6a3', '#e7b98a', '#d8d0c4', '#f1d27a'];
const SHED_COLORS = ['#b9bec4', '#a7adb3', '#cfd3d6', '#9fa8b0'];

function shapeFrom(pts) {
  // pontos [x, z] -> Shape no plano XY (y = -z), para depois deitar no chão com rotateX(-90°)
  const s = new THREE.Shape();
  pts.forEach(([x, z], i) => (i ? s.lineTo(x, -z) : s.moveTo(x, -z)));
  return s;
}

function flatArea(polys, y) {
  const geos = polys.filter(p => p.length >= 3).map(p => {
    const g = new THREE.ShapeGeometry(shapeFrom(p));
    g.rotateX(-Math.PI / 2);
    g.translate(0, y, 0);
    g.deleteAttribute('uv');   // todas as camadas mescladas precisam dos mesmos atributos
    return g;
  });
  return geos.length ? mergeGeometries(geos) : null;
}

function ribbon(points, width, y) {
  // faixa ao longo de uma polilinha (ruas, quebra-mar)
  const pos = [], idx = [];
  const half = width / 2;
  for (let i = 0; i < points.length; i++) {
    const [x, z] = points[i];
    const [ax, az] = points[Math.max(0, i - 1)], [bx, bz] = points[Math.min(points.length - 1, i + 1)];
    let dx = bx - ax, dz = bz - az;
    const len = Math.hypot(dx, dz) || 1;
    dx /= len; dz /= len;
    pos.push(x - dz * half, y, z + dx * half, x + dz * half, y, z - dx * half);
    if (i < points.length - 1) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  // garante normal para cima
  if (g.attributes.normal.getY(0) < 0) {
    for (let k = 0; k < idx.length; k += 3) [idx[k + 1], idx[k + 2]] = [idx[k + 2], idx[k + 1]];
    g.setIndex(idx);
    g.computeVertexNormals();
  }
  return g;
}

/** Índice espacial simples dos prédios, para o cenário não colocar nada dentro deles. */
function buildingIndex(buildings) {
  const cell = 50, grid = new Map();
  for (const b of buildings) {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const [x, z] of b.p) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
    b.box = [x0, x1, z0, z1];
    for (let i = Math.floor(x0 / cell); i <= Math.floor(x1 / cell); i++)
      for (let j = Math.floor(z0 / cell); j <= Math.floor(z1 / cell); j++) {
        const k = i + ',' + j;
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(b);
      }
  }
  return (x, z, pad = 2) => {
    const list = grid.get(Math.floor(x / cell) + ',' + Math.floor(z / cell)) || [];
    return list.some(b => x > b.box[0] - pad && x < b.box[1] + pad && z > b.box[2] - pad && z < b.box[3] + pad);
  };
}

export function pointInPoly(x, z, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

function offsetLine(pts, off) {
  return pts.map(([x, z], i) => {
    const [ax, az] = pts[Math.max(0, i - 1)], [bx, bz] = pts[Math.min(pts.length - 1, i + 1)];
    const len = Math.hypot(bx - ax, bz - az) || 1;
    return [x - (bz - az) / len * off, z + (bx - ax) / len * off];
  });
}

/** Trem de carga parado na ferrovia mais próxima da pista: locomotiva + vagões (contêiner e granel). */
function buildTrain(track, rails, r) {
  const n = track.def.scenery.train_wagons || 0;
  if (!n) return;
  const c = track.samples.reduce((a, s) => a.add(s), new THREE.Vector3()).divideScalar(track.samples.length);
  let best = null;
  for (const line of rails) for (let i = 0; i < line.length; i++) {
    const d = Math.hypot(line[i][0] - c.x, line[i][1] - c.z);
    if (!best || d < best.d) best = { d, line, i };
  }
  // caminha pela linha a partir do ponto mais próximo, um veículo a cada 16 m
  const pts = best.line, along = [];
  let acc = 0;
  for (let i = best.i; i < pts.length - 1 && along.length <= n; i++) {
    const [x1, z1] = pts[i], [x2, z2] = pts[i + 1];
    const seg = Math.hypot(x2 - x1, z2 - z1);
    while (acc <= seg && along.length <= n) {
      const t = acc / seg;
      along.push({ x: x1 + (x2 - x1) * t, z: z1 + (z2 - z1) * t, h: Math.atan2(x2 - x1, z2 - z1) });
      acc += 16;
    }
    acc -= seg;
  }
  const loco = new THREE.MeshLambertMaterial({ color: '#e5a823' });
  const dark = new THREE.MeshLambertMaterial({ color: '#2d2f33' });
  const hopper = new THREE.MeshLambertMaterial({ color: '#7d6a55' });
  const boxColors = ['#c0392b', '#2e86de', '#27ae60', '#7f8c8d', '#e67e22'];
  along.forEach((p, k) => {
    if (track.distanceToTrack(p.x, p.z) < track.wallDist + 2) return;
    const g = new THREE.Group();
    const base = new THREE.Mesh(new THREE.BoxGeometry(2.9, 0.9, 14.6), dark);
    base.position.y = 1.2;
    g.add(base);
    if (k === 0) {
      const body = new THREE.Mesh(new THREE.BoxGeometry(2.9, 3.0, 14), loco);
      body.position.y = 3.1;
      const cab = new THREE.Mesh(new THREE.BoxGeometry(2.9, 1.0, 3), dark);
      cab.position.set(0, 5.1, 5);
      g.add(body, cab);
    } else if (r() < 0.55) {
      const box = new THREE.Mesh(new THREE.BoxGeometry(2.45, 2.6, 12.2),
        new THREE.MeshLambertMaterial({ color: boxColors[Math.floor(r() * boxColors.length)] }));
      box.position.y = 2.95;
      g.add(box);
    } else {
      const hop = new THREE.Mesh(new THREE.BoxGeometry(2.9, 3.2, 13), hopper);
      hop.position.y = 3.25;
      g.add(hop);
    }
    g.position.set(p.x, 0, p.z);
    g.rotation.y = p.h;
    g.traverse(o => { if (o.isMesh) o.castShadow = true; });
    track.group.add(g);
  });
}

/**
 * Telhado de duas águas (gable) ou em arco (arch) sobre um prédio de 4 cantos, ao longo do lado maior.
 * Geometria não indexada com position/normal/color, para juntar com as paredes num só mesh.
 */
function roofGeometry(p, h, kind, color) {
  if (p.length !== 4) return null;
  let [a, b, c, d] = p.map(([x, z]) => new THREE.Vector2(x, z));
  if (a.distanceTo(b) < b.distanceTo(c)) [a, b, c, d] = [b, c, d, a];   // a-b passa a ser o lado maior
  const span = b.distanceTo(c);
  const rise = kind === 'arch' ? span * 0.32 : span * 0.13;
  const steps = kind === 'arch' ? 8 : 2;
  // perfil transversal: t de 0 (lado a-b) a 1 (lado d-c)
  const prof = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, u = t * 2 - 1;
    prof.push([t, kind === 'arch' ? Math.sqrt(Math.max(0, 1 - u * u)) * rise : (1 - Math.abs(u)) * rise]);
  }
  const lerp2 = (u, v, t) => new THREE.Vector2().lerpVectors(u, v, t);
  const pos = [];
  const tri = (...vs) => vs.forEach(v => pos.push(v.x, v.y, v.z));
  const V = (v2, y) => new THREE.Vector3(v2.x, h + y, v2.y);
  for (let i = 0; i < steps; i++) {
    const [t0, y0] = prof[i], [t1, y1] = prof[i + 1];
    const s0 = lerp2(a, d, t0), s1 = lerp2(a, d, t1), e0 = lerp2(b, c, t0), e1 = lerp2(b, c, t1);
    tri(V(s0, y0), V(s1, y1), V(e0, y0)); tri(V(e0, y0), V(s1, y1), V(e1, y1));
    // oitões (fechamento das pontas)
    const ms = lerp2(a, d, 0.5), me = lerp2(b, c, 0.5);
    tri(V(s0, y0), V(ms, 0), V(s1, y1)); tri(V(e0, y0), V(e1, y1), V(me, 0));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  // garante normais para cima (o sentido do polígono pode variar)
  const n = g.attributes.normal;
  let up = 0;
  for (let i = 0; i < n.count; i++) up += n.getY(i);
  if (up < 0) {
    for (let i = 0; i < pos.length; i += 9) for (let k = 0; k < 3; k++) [pos[i + 3 + k], pos[i + 6 + k]] = [pos[i + 6 + k], pos[i + 3 + k]];
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
  }
  const cols = new Float32Array(g.attributes.position.count * 3);
  for (let i = 0; i < cols.length; i += 3) { cols[i] = color.r; cols[i + 1] = color.g; cols[i + 2] = color.b; }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  return g;
}

export function buildMap(track, data) {
  const G = track.group;
  const nearTrack = (x, z, pad) => track.distanceToTrack(x, z) < track.wallDist + pad;

  // mar e bacias
  const water = flatArea(data.water, track.def.port?.offshore ? (track.def.port.sea_level ?? -4.5) : -0.03);
  if (water) {
    const wm = waterMaterial(track.def.port?.water_color || '#1f6f9a');
    track.tickers = [...(track.tickers || []), wm.userData.tick];
    G.add(new THREE.Mesh(water, wm));
  }
  // ilhas: terra dentro do mar (o mar é desenhado por baixo, a ilha por cima)
  const islands = (data.islands || []).filter(p => p.length >= 3);
  const isle = flatArea(islands, -0.028);
  if (isle) {
    const m = new THREE.Mesh(isle, groundDetail(new THREE.MeshLambertMaterial({ color: track.def.theme.island || '#bdb8ab' })));
    m.receiveShadow = true;
    G.add(m);
  }
  track.inWater = (x, z) => data.water.some(p => pointInPoly(x, z, p)) && !islands.some(p => pointInPoly(x, z, p));

  // áreas verdes
  const green = data.landcover ? null : flatArea(data.green, -0.04);   // a cobertura real substitui as áreas verdes do OSM
  if (green) {
    const m = new THREE.Mesh(green, groundDetail(new THREE.MeshLambertMaterial({ color: '#6f9a55' })));
    m.receiveShadow = true;
    G.add(m);
  }

  // ruas (abaixo da pista de corrida, que fica por cima)
  const roads = data.roads.filter(r => r.p.length >= 2).map(r => ribbon(r.p, r.w, -0.035));
  if (roads.length) {
    const m = new THREE.Mesh(mergeGeometries(roads), asphaltDetail(new THREE.MeshLambertMaterial({ color: '#55585d' })));
    m.receiveShadow = true;
    G.add(m);
  }

  // píeres e quebra-mar
  const pierGeos = [];
  for (const p of data.piers) {
    if (p.poly) { const g = flatArea([p.poly], -0.025); if (g) pierGeos.push(g); }
    else if (p.p.length >= 2) pierGeos.push(ribbon(p.p, p.w, 0.3));
  }
  if (pierGeos.length) G.add(new THREE.Mesh(mergeGeometries(pierGeos), new THREE.MeshLambertMaterial({ color: '#9a9c9e' })));

  // prédios extrudados com a altura real (ou estimada pelos andares)
  const r = rng(track.def.scenery.seed + 7);
  const geos = [];
  const color = new THREE.Color();
  for (const b of data.buildings) {
    // prédios do OSM perto da pista são descartados; os desenhados à mão (manual) são confiáveis e ficam
    if (b.p.length < 3 || (!b.manual && b.p.some(([x, z]) => nearTrack(x, z, 1.5)))) continue;
    const g = new THREE.ExtrudeGeometry(shapeFrom(b.p), { depth: b.h, bevelEnabled: false });
    g.rotateX(-Math.PI / 2);   // extrusão (z) vira altura (y)
    const big = Math.abs(THREE.ShapeUtils.area(b.p.map(([x, z]) => new THREE.Vector2(x, z)))) > 600;
    const pal = big ? SHED_COLORS : HOUSE_COLORS;
    color.set(b.color || pal[Math.floor(r() * pal.length)]);
    const n = g.attributes.position.count, cols = new Float32Array(n * 3);
    const top = color.clone().multiplyScalar(0.82);
    for (let i = 0; i < n; i++) {
      const c = g.attributes.position.getY(i) > b.h - 0.01 && g.attributes.normal.getY(i) > 0.5 ? top : color;
      cols[i * 3] = c.r; cols[i * 3 + 1] = c.g; cols[i * 3 + 2] = c.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    g.deleteAttribute('uv');
    setKind(g, big ? 1 : 0);
    geos.push(g);
    if (b.roof === 'gable' || b.roof === 'arch') {
      const roof = roofGeometry(b.p, b.h, b.roof, b.roof_color ? new THREE.Color(b.roof_color) : top);
      if (roof) geos.push(setKind(roof, 1));
    }
  }
  if (geos.length) {
    const m = new THREE.Mesh(mergeGeometries(geos), facadeMaterial());
    m.castShadow = m.receiveShadow = true;
    G.add(m);
  }
  track.inBuilding = buildingIndex(data.buildings);

  // ferrovias: lastro + 2 trilhos
  const rails = (data.rails || []).filter(l => l.length >= 2);
  if (rails.length) {
    const ballast = new THREE.Mesh(mergeGeometries(rails.map(l => ribbon(l, 3.4, -0.01))),
      new THREE.MeshLambertMaterial({ color: '#7a7368' }));
    ballast.receiveShadow = true;
    const steel = [];
    for (const l of rails) for (const off of [-0.55, 0.55]) steel.push(ribbon(offsetLine(l, off), 0.12, 0.16));
    G.add(ballast, new THREE.Mesh(mergeGeometries(steel), new THREE.MeshLambertMaterial({ color: '#b8bcc0' })));
    buildTrain(track, rails, r);
  }

  // árvores mapeadas
  const trees = data.trees.filter(([x, z]) => !nearTrack(x, z, 2));
  if (trees.length) {
    const trunks = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.3, 0.4, 2.5, 6), new THREE.MeshLambertMaterial({ color: 0x6b4f2a }), trees.length);
    const crowns = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(2.6, 1), new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true }), trees.length);
    const tc = new THREE.Color();
    const mt = new THREE.Matrix4();
    trees.forEach(([x, z], i) => {
      const s = 0.8 + r() * 0.6;
      mt.makeScale(s, s, s).setPosition(x, 1.25 * s, z); trunks.setMatrixAt(i, mt);
      mt.makeScale(s, s * 1.1, s).setPosition(x, 4 * s, z); crowns.setMatrixAt(i, mt);
      crowns.setColorAt(i, tc.setHSL(0.24 + r() * 0.1, 0.38 + r() * 0.2, 0.2 + r() * 0.12));
    });
    crowns.castShadow = true;
    G.add(trunks, crowns);
  }
}
