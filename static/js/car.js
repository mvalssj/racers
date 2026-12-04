// Carros 3D.
//  1) Se o JSON do carro tiver "model" (arquivo .glb), carrega o modelo real.
//  2) Senão (ou enquanto carrega, ou se falhar), gera um modelo por código a partir da
//     silhueta lateral do tipo de carroceria + medidas reais ("dimensions") + detalhes ("details").
// Frente do carro = +Z local. Unidades em metros.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { canvasTexture } from './util.js';
import { addLights } from './look.js';

// Silhuetas normalizadas: x de -0.5 (traseira) a 0.5 (frente), em fração do comprimento;
// y em fração da altura total. "lower" = linha superior da carroceria, da traseira-baixo até a frente-baixo.
// "glass" = estufa (vidros), da base traseira, subindo, teto, até a base do para-brisa.
const PROFILES = {
  hatch: {
    lower: [[-0.5, 0.24], [-0.497, 0.50], [-0.475, 0.615], [0.30, 0.585], [0.42, 0.53], [0.485, 0.44], [0.5, 0.33], [0.497, 0.2]],
    glass: [[-0.47, 0.6], [-0.445, 0.935], [-0.40, 0.975], [0.07, 0.965], [0.31, 0.59]],
    dims: { length: 3.9, width: 1.75, height: 1.5, wheelbase: 2.5, wheel_radius: 0.31 },
  },
  sedan: {
    lower: [[-0.5, 0.26], [-0.497, 0.55], [-0.45, 0.665], [-0.29, 0.665], [0.29, 0.6], [0.44, 0.53], [0.5, 0.38], [0.497, 0.22]],
    glass: [[-0.36, 0.66], [-0.2, 0.955], [0.03, 0.975], [0.30, 0.605]],
    dims: { length: 4.6, width: 1.8, height: 1.45, wheelbase: 2.7, wheel_radius: 0.32 },
  },
  coupe: {
    lower: [[-0.5, 0.28], [-0.495, 0.58], [-0.43, 0.665], [0.30, 0.6], [0.45, 0.49], [0.5, 0.32], [0.495, 0.2]],
    glass: [[-0.40, 0.66], [-0.18, 0.955], [0.01, 0.975], [0.29, 0.605]],
    dims: { length: 4.4, width: 1.85, height: 1.32, wheelbase: 2.6, wheel_radius: 0.33 },
  },
  suv: {
    lower: [[-0.5, 0.27], [-0.493, 0.58], [-0.475, 0.645], [0.30, 0.625], [0.44, 0.585], [0.495, 0.46], [0.5, 0.3], [0.493, 0.2]],
    glass: [[-0.47, 0.64], [-0.46, 0.955], [-0.42, 0.985], [0.13, 0.98], [0.30, 0.63]],
    dims: { length: 4.5, width: 1.86, height: 1.68, wheelbase: 2.68, wheel_radius: 0.36 },
  },
  pickup: {
    lower: [[-0.5, 0.28], [-0.5, 0.62], [0.33, 0.62], [0.45, 0.585], [0.5, 0.46], [0.5, 0.28], [0.49, 0.2]],
    glass: [[-0.12, 0.62], [-0.11, 0.965], [0.08, 0.985], [0.31, 0.625]],
    dims: { length: 5.3, width: 1.88, height: 1.8, wheelbase: 3.1, wheel_radius: 0.38 },
    bed: [-0.495, -0.13],
  },
  van: {
    lower: [[-0.5, 0.22], [-0.5, 0.55], [0.36, 0.55], [0.46, 0.46], [0.5, 0.3], [0.49, 0.16]],
    glass: [[-0.49, 0.55], [-0.49, 0.965], [-0.46, 0.99], [0.24, 0.98], [0.40, 0.56]],
    dims: { length: 4.9, width: 1.9, height: 1.95, wheelbase: 3.0, wheel_radius: 0.34 },
  },
};

const tireMat = new THREE.MeshLambertMaterial({ color: 0x141414 });
const glassMat = new THREE.MeshPhongMaterial({ color: 0x141b24, shininess: 90, specular: 0x667788 });
const trimMat = new THREE.MeshLambertMaterial({ color: 0x15171a });
const headMat = new THREE.MeshBasicMaterial({ color: 0xf4f8ff });
const shadowTex = canvasTexture(64, 64, (c, w, h) => {
  const g = c.createRadialGradient(w / 2, h / 2, 4, w / 2, h / 2, w / 2);
  g.addColorStop(0, 'rgba(0,0,0,.55)'); g.addColorStop(1, 'rgba(0,0,0,0)');
  c.fillStyle = g; c.fillRect(0, 0, w, h);
});
const rimTextures = {};
function rimTexture(style) {
  // desenho da roda (vista lateral) em canvas
  if (rimTextures[style]) return rimTextures[style];
  const tex = canvasTexture(128, 128, (c, w, h) => {
    c.translate(w / 2, h / 2);
    c.fillStyle = '#141414'; c.beginPath(); c.arc(0, 0, 64, 0, Math.PI * 2); c.fill();
    c.fillStyle = '#c3c8ce'; c.beginPath(); c.arc(0, 0, 58, 0, Math.PI * 2); c.fill();
    if (style === 'aero') {
      // roda "aero" fechada, com recortes curvos (comum em elétricos)
      c.fillStyle = '#2a2d31';
      for (let i = 0; i < 5; i++) {
        c.rotate(Math.PI * 2 / 5);
        c.beginPath(); c.ellipse(34, 0, 16, 7, 0.5, 0, Math.PI * 2); c.fill();
      }
    } else {
      c.fillStyle = '#2a2d31';
      for (let i = 0; i < 5; i++) {
        c.rotate(Math.PI * 2 / 5);
        c.beginPath(); c.moveTo(14, -9); c.lineTo(54, -16); c.lineTo(54, 16); c.lineTo(14, 9); c.fill();
      }
    }
    c.fillStyle = '#9aa1a8'; c.beginPath(); c.arc(0, 0, 13, 0, Math.PI * 2); c.fill();
  });
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return (rimTextures[style] = tex);
}

/** Extruda uma silhueta (pontos [x, y] em metros, x = comprimento) na largura do carro, com bordas arredondadas. */
function extrudeProfile(points, width, bevel, continuePath = null) {
  const shape = new THREE.Shape();
  points.forEach(([x, y], i) => (i ? shape.lineTo(x, y) : shape.moveTo(x, y)));
  if (continuePath) continuePath(shape);   // ex.: contorno inferior com as caixas de roda
  shape.closePath();
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: width - bevel * 2, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel,
    bevelSegments: 3, curveSegments: 10,
  });
  g.translate(0, 0, -(width - bevel * 2) / 2);
  g.rotateY(-Math.PI / 2);   // x do perfil -> +Z (frente); extrusão -> largura (X)
  g.computeVertexNormals();
  return g;
}

/** x (em metros) da superfície da carroceria numa altura y, na frente (dir=1) ou na traseira (dir=-1). */
function surfaceX(lower, y, dir) {
  let best = 0;
  for (let i = 0; i < lower.length - 1; i++) {
    const [x1, y1] = lower[i], [x2, y2] = lower[i + 1];
    if ((y - y1) * (y - y2) <= 0 && y1 !== y2) {
      const x = x1 + (x2 - x1) * (y - y1) / (y2 - y1);
      if (dir > 0 ? x > best : x < best) best = x;
    }
  }
  return best;
}

function buildProcedural(def) {
  const P = PROFILES[def.body] || PROFILES.hatch;
  const D = { ...P.dims, ...(def.dimensions || {}) };
  const det = { rims: 'spoke', rear_light_bar: false, roof_spoiler: def.body === 'hatch', floating_roof: false, ...(def.details || {}) };
  const L = D.length, W = D.width, H = D.height, wr = D.wheel_radius, wb = D.wheelbase;
  const bevel = Math.min(0.09, W * 0.05);
  const bottomY = wr * 0.62;
  const frontOverhang = D.front_overhang ?? (L - wb) * 0.55;
  const xf = L / 2 - frontOverhang, xr = xf - wb;           // centros das rodas
  const ra = wr * 1.2;                                        // raio da caixa de roda

  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const paint = new THREE.MeshPhongMaterial({ color: def.color, shininess: 70, specular: 0x444444 });
  const accent = new THREE.MeshLambertMaterial({ color: def.accent });

  // ---- carroceria (silhueta + caixas de roda recortadas)
  const lower = P.lower.map(([x, y]) => [x * L, Math.max(y * H, bottomY)]);
  const pts = [...lower];
  const [fx, fy] = lower[lower.length - 1];
  pts.push([Math.max(xf + ra, Math.min(fx, xf + ra + 0.05)), bottomY]);
  const g = extrudeProfile(pts, W, bevel, (shape) => {
    shape.lineTo(xf + ra, wr);
    shape.absarc(xf, wr, ra, 0, Math.PI, false);
    shape.lineTo(xf - ra, bottomY);
    shape.lineTo(xr + ra, bottomY);
    shape.lineTo(xr + ra, wr);
    shape.absarc(xr, wr, ra, 0, Math.PI, false);
    shape.lineTo(xr - ra, bottomY);
    shape.lineTo(lower[0][0], bottomY);
  });
  body.add(new THREE.Mesh(g, paint));

  // saia/para-choques na cor de detalhe
  const skirt = new THREE.Mesh(new THREE.BoxGeometry(W + 0.01, 0.1, wb - ra * 2 - 0.1), accent);
  skirt.position.set(0, bottomY + 0.05, (xf + xr) / 2);
  body.add(skirt);

  // ---- estufa: vidros escuros (as colunas ficam pretas -> efeito "teto flutuante")
  const glass = P.glass.map(([x, y]) => [x * L, y * H]);
  body.add(new THREE.Mesh(extrudeProfile(glass, W * 0.84, 0.06), glassMat));

  // teto (cor do carro ou cor própria)
  const top = glass.filter(([, y]) => y >= H * 0.94);
  if (top.length >= 2) {
    const x0 = Math.min(...top.map(p => p[0])), x1 = Math.max(...top.map(p => p[0]));
    const roofMat = det.roof_color ? new THREE.MeshPhongMaterial({ color: det.roof_color, shininess: 70 }) : paint;
    const roof = new THREE.Mesh(new THREE.BoxGeometry(W * 0.8, 0.06, (x1 - x0) + 0.12), roofMat);
    roof.position.set(0, Math.max(...top.map(p => p[1])) + 0.035, (x0 + x1) / 2);
    body.add(roof);
    if (!det.floating_roof) {
      // coluna B na cor do carro (carros comuns); "floating_roof" deixa tudo preto
      const bx = x0 + (x1 - x0) * 0.55;
      const bp = new THREE.Mesh(new THREE.BoxGeometry(W * 0.845, (top[0][1] - glass[0][1]) * 0.9, 0.12), paint);
      bp.position.set(0, (glass[0][1] + top[0][1]) / 2, bx);
      body.add(bp);
    }
    if (det.roof_spoiler) {
      const sp = new THREE.Mesh(new THREE.BoxGeometry(W * 0.78, 0.05, 0.3), det.roof_color ? roofMat : paint);
      sp.position.set(0, roof.position.y - 0.01, x0 - 0.12);
      sp.rotation.x = -0.12;
      body.add(sp);
    }
  }

  // ---- iluminação
  const hlY = Math.min(lower.reduce((m, p) => Math.max(m, p[1]), 0) - 0.07, H * 0.5);
  const hlZ = surfaceX(lower, hlY, 1) - 0.02;
  for (const s of [-1, 1]) {
    const hl = new THREE.Mesh(new THREE.BoxGeometry(W * 0.27, 0.07, 0.12), headMat);
    hl.position.set(s * W * 0.31, hlY, hlZ);
    hl.rotation.y = s * 0.18;
    hl.rotation.z = -s * 0.08;
    body.add(hl);
  }
  // grade inferior preta
  const gY = bottomY + 0.16;
  const grille = new THREE.Mesh(new THREE.BoxGeometry(W * 0.5, 0.16, 0.1), trimMat);
  grille.position.set(0, gY, surfaceX(lower, gY, 1) - 0.01);
  body.add(grille);

  const tailMat = new THREE.MeshBasicMaterial({ color: 0x7a0b0b });
  const tlY = H * (P.lower[2]?.[1] ?? 0.6) - 0.12;
  const tlZ = surfaceX(lower, tlY, -1) + 0.02;
  for (const s of [-1, 1]) {
    const tl = new THREE.Mesh(new THREE.BoxGeometry(W * 0.2, 0.12, 0.1), tailMat);
    tl.position.set(s * W * 0.36, tlY, tlZ);
    body.add(tl);
  }
  if (det.rear_light_bar) {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(W * 0.55, 0.035, 0.1), tailMat);
    bar.position.set(0, tlY + 0.02, tlZ);
    body.add(bar);
  }

  // retrovisores
  const mY = glass[glass.length - 1][1] + 0.08, mZ = glass[glass.length - 1][0] - 0.12;
  for (const s of [-1, 1]) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.11, 0.14), det.mirror_color ? new THREE.MeshLambertMaterial({ color: det.mirror_color }) : trimMat);
    m.position.set(s * (W / 2 + 0.06), mY, mZ);
    body.add(m);
  }

  // ---- rodas
  const wheels = [], frontPivots = [];
  const tireW = D.tire_width ?? 0.2;
  const rimMat = new THREE.MeshLambertMaterial({ map: rimTexture(det.rims) });
  const tireGeo = new THREE.CylinderGeometry(wr, wr, tireW, 18).rotateZ(Math.PI / 2);
  const rimGeo = new THREE.CircleGeometry(wr * 0.98, 24).rotateY(Math.PI / 2);
  const wx = W / 2 - tireW / 2 - 0.02;
  for (const [sx, z] of [[-1, xf], [1, xf], [-1, xr], [1, xr]]) {
    const pivot = new THREE.Group();
    pivot.position.set(sx * wx, wr, z);
    const wheel = new THREE.Group();
    wheel.add(new THREE.Mesh(tireGeo, tireMat));
    const rim = new THREE.Mesh(rimGeo, rimMat);
    rim.position.x = sx * (tireW / 2 + 0.005);
    if (sx < 0) rim.rotation.y = Math.PI;
    wheel.add(rim);
    pivot.add(wheel);
    root.add(pivot);
    wheels.push(wheel);
    if (z === xf) frontPivots.push(pivot);
  }

  if (P.bed) {
    // caçamba: tampa escura rebaixada simulando o vão aberto
    const [b0, b1] = P.bed.map(v => v * L);
    const bed = new THREE.Mesh(new THREE.BoxGeometry(W * 0.86, 0.02, b1 - b0 - 0.1), trimMat);
    bed.position.set(0, P.lower[1][1] * H + bevel + 0.005, (b0 + b1) / 2);
    body.add(bed);
  }

  root.traverse((o) => { if (o.isMesh) o.castShadow = true; });
  root.userData = { body, wheels, frontPivots, tailMat, wheelRadius: wr, length: L, height: H };
  return root;
}

function addShadow(root, W, L) {
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(W * 1.5, L * 1.2),
    new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false }));
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.04;
  shadow.userData.isShadow = true;
  root.add(shadow);
}

// ---------------------------------------------------------------- modelos .glb
const gltfCache = new Map();   // url -> Promise<gltf scene normalizada>

/**
 * Modelos baixados vêm em dezenas de peças (78 no BYD): cada peça é uma chamada de desenho, o dobro com sombra.
 * Como o modelo é estático (as rodas que giram são as do jogo), junta as peças que usam o mesmo material numa
 * só malha. O visual é idêntico; o carro passa de ~78 para ~1 chamada por material.
 */
function mergeByMaterial(root) {
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const groups = new Map();
  root.traverse((o) => {
    if (!o.isMesh || o.isSkinnedMesh || Array.isArray(o.material) || o.morphTargetInfluences) return;
    if (o.matrixWorld.determinant() < 0) return;     // espelhada: juntar inverteria as faces
    const g = o.geometry;
    if (Object.keys(g.morphAttributes || {}).length) return;
    const key = o.material.uuid + '|' + Object.keys(g.attributes).sort().join(',') + '|' + (g.index ? 'i' : 'n');
    let a = groups.get(key); if (!a) groups.set(key, (a = []));
    a.push(o);
  });
  const rel = new THREE.Matrix4();
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const geos = list.map((o) => o.geometry.clone().applyMatrix4(rel.multiplyMatrices(inv, o.matrixWorld)));
    let merged = null;
    try { merged = mergeGeometries(geos); } catch { merged = null; }
    if (!merged) continue;
    for (const o of list) o.parent.remove(o);
    const mesh = new THREE.Mesh(merged, list[0].material);
    mesh.name = list[0].name;
    root.add(mesh);
  }
}

/**
 * Modelos compactados por tools/glb_pack.py guardam a geometria em inteiros (16 bits nas posições,
 * 8 nas normais). Aqui volta tudo para float: as posições com os limites de "extras.qpos" da primitiva.
 * Assim o resto do código (medidas, junção por material) funciona igual.
 */
function dequantize(root) {
  const done = new Set();
  root.traverse((o) => {
    if (!o.isMesh || done.has(o.geometry)) return;
    const g = o.geometry;
    done.add(g);
    const q = g.userData.qpos;
    for (const name of Object.keys(g.attributes)) {
      const a = g.attributes[name];
      if (a.array instanceof Float32Array && !(name === 'position' && q)) continue;
      const n = a.count, k = a.itemSize, f = new Float32Array(n * k);
      for (let i = 0; i < n; i++) for (let c = 0; c < k; c++) f[i * k + c] = a.getComponent(i, c);
      if (name === 'position' && q && !(a.array instanceof Float32Array)) {
        for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) f[i * 3 + c] = q[c] + f[i * 3 + c] * q[3 + c];
      }
      g.setAttribute(name, new THREE.BufferAttribute(f, k));
    }
    g.computeBoundingBox(); g.computeBoundingSphere();
  });
}

/** Começa a baixar o modelo 3D do carro já (antes de montar a pista). Resolve quando ele está pronto, ou null. */
export function preloadCarModel(def) {
  if (!def?.model_3d?.file) return Promise.resolve(null);
  return loadModel(def).catch(() => null);
}

/** true se o carro não tem modelo 3D ou se o modelo já está carregado (aparece completo na hora). */
export function carModelReady(def) {
  return !def?.model_3d?.file || readyModels.has(modelUrl(def));
}

const readyModels = new Set();
const modelUrl = (def) => `/content/cars/models/${encodeURIComponent(def.model_3d.file)}`;

function loadModel(def) {
  const url = `/content/cars/models/${encodeURIComponent(def.model_3d.file)}`;
  if (!gltfCache.has(url)) {
    gltfCache.set(url, new GLTFLoader().loadAsync(url).then((gltf) => {
      const model = gltf.scene;
      dequantize(model);
      let box = new THREE.Box3().setFromObject(model);
      let size = box.getSize(new THREE.Vector3());
      // gira para o comprimento ficar no eixo Z; "rotate_y": 180 no JSON se ficar de ré
      const autoTurn = def.model_3d.rotate_y == null && size.x > size.z * 1.2 ? 90 : 0;
      model.rotation.y = THREE.MathUtils.degToRad((def.model_3d.rotate_y || 0) + autoTurn);
      model.updateMatrixWorld(true);
      // normaliza: comprimento real, apoiado no chão, centralizado
      box = new THREE.Box3().setFromObject(model);
      size = box.getSize(new THREE.Vector3());
      const targetLen = def.dimensions?.length ?? (PROFILES[def.body] || PROFILES.hatch).dims.length;
      model.scale.multiplyScalar(targetLen / size.z);
      model.updateMatrixWorld(true);
      box = new THREE.Box3().setFromObject(model);
      const c = box.getCenter(new THREE.Vector3());
      model.position.x -= c.x; model.position.z -= c.z; model.position.y -= box.min.y;
      const wrap = new THREE.Group();
      wrap.add(model);
      mergeByMaterial(wrap);
      readyModels.add(url);
      return wrap;
    }));
  }
  return gltfCache.get(url);
}

/** Cria o carro. Com "model", começa com o procedural e troca pelo .glb quando ele carregar. */
export function buildCar(def, opts = {}) {
  // opts.paint: cor escolhida no perfil · opts.number: número no teto (opts.plate: cores da placa) · opts.ghost: fantasma
  if (opts.paint) def = { ...def, color: opts.paint };
  const root = buildProcedural(def);
  const D = { ...(PROFILES[def.body] || PROFILES.hatch).dims, ...(def.dimensions || {}) };
  addShadow(root, D.width, D.length);
  if (def.model_3d?.file) {
    loadModel(def).then((wrap) => {
      const u = root.userData;
      const clone = wrap.clone(true);
      const M = def.model_3d;
      // materiais por instância: lanterna (acende ao frear) e pintura (cor do JSON, se "recolor": true)
      const own = new Map();
      clone.traverse((o) => {
        if (!o.isMesh) return;
        o.castShadow = true;
        const name = o.material?.name;
        if (name && (name === M.brake_material || ((M.recolor || opts.paint) && name === M.paint_material))) {
          if (!own.has(o.material)) {
            const m = o.material.clone();
            if (name === M.paint_material) m.color.set(def.color);
            own.set(o.material, m);
          }
          o.material = own.get(o.material);
        }
      });
      u.brakeMats = [...own.values()].filter(m => m.name === M.brake_material && m.emissive);
      // esconde a carroceria e as rodas procedurais; o modelo real assume
      u.body.visible = false;
      for (const w of u.wheels) w.parent.visible = false;
      u.body = clone;               // rolagem/arfagem passam a inclinar o modelo
      u.wheels = []; u.frontPivots = [];
      addLights(clone);   // postes e faróis também iluminam o modelo 3D
      root.add(clone);
      if (opts.ghost) ghostify(root);
    }).catch((e) => console.warn('[racers] modelo 3D não carregou, usando o gerado:', def.model_3d.file, e));
  }
  if (opts.number) {
    const tex = canvasTexture(128, 128, (c, w, h) => {
      // placa: branca por padrão; o passe da temporada libera outras cores (opts.plate = { bg, fg })
      const pl = opts.plate || { bg: '#fff', fg: '#111' };
      c.fillStyle = pl.bg; c.beginPath(); c.arc(w / 2, h / 2, 60, 0, Math.PI * 2); c.fill();
      c.lineWidth = 5; c.strokeStyle = pl.fg; c.globalAlpha = 0.35; c.stroke(); c.globalAlpha = 1;
      c.fillStyle = pl.fg; c.font = 'bold 76px system-ui, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText(String(opts.number), w / 2, h / 2 + 4);
    });
    const plate = new THREE.Mesh(new THREE.PlaneGeometry(0.85, 0.85),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, polygonOffset: true, polygonOffsetFactor: -2 }));
    plate.rotation.x = -Math.PI / 2;
    plate.position.set(0, root.userData.height + 0.02, -0.1);
    root.add(plate);
  }
  if (opts.ghost) ghostify(root);
  addLights(root);
  return root;
}

/** Deixa o carro translúcido e sem sombra (fantasma da melhor volta). */
export function ghostify(root) {
  const u = root.userData, made = new Map();
  root.traverse((o) => {
    if (!o.isMesh && !o.isSprite) return;
    o.castShadow = false; o.receiveShadow = false;
    if (o.userData.isShadow) { o.visible = false; return; }
    const conv = (m) => {
      if (m.userData.ghost) return m;
      if (!made.has(m)) {
        const g = m.clone();
        Object.assign(g, { transparent: true, opacity: 0.32, depthWrite: false });
        g.userData.ghost = true;
        made.set(m, g);
      }
      return made.get(m);
    };
    o.material = Array.isArray(o.material) ? o.material.map(conv) : conv(o.material);
  });
  if (made.has(u.tailMat)) u.tailMat = made.get(u.tailMat);
  if (u.brakeMats) u.brakeMats = u.brakeMats.map(m => made.get(m) || m);
}

/** Atualiza animações visuais: giro das rodas, esterço, freio, inclinação. */
export function animateCar(mesh, { speed, steer, braking, roll = 0, pitch = 0 }, dt) {
  const u = mesh.userData;
  const spin = (speed / u.wheelRadius) * dt;
  for (const w of u.wheels) w.rotation.x += spin;
  for (const p of u.frontPivots) p.rotation.y = steer * 0.5;
  u.tailMat.color.setHex(braking ? 0xff2020 : 0x7a0b0b);
  if (u.brakeMats) for (const m of u.brakeMats) m.emissive.setHex(braking ? 0xff1010 : 0x000000);
  u.body.rotation.z += (roll - u.body.rotation.z) * Math.min(1, dt * 6);
  u.body.rotation.x += (pitch - u.body.rotation.x) * Math.min(1, dt * 6);
}

export function nameTag(text, color = '#ffffff') {
  const tex = canvasTexture(256, 64, (c, w, h) => {
    c.font = 'bold 30px system-ui, sans-serif';
    const tw = c.measureText(text).width + 24;
    c.fillStyle = 'rgba(0,0,0,.55)';
    c.beginPath(); c.roundRect((w - tw) / 2, 8, tw, 46, 10); c.fill();
    c.fillStyle = color; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText(text, w / 2, 32);
  });
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  sprite.scale.set(4, 1, 1);
  sprite.renderOrder = 10;
  return sprite;
}
