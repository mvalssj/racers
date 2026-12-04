// Constrói a pista 3D a partir da definição JSON (pontos de controle -> spline fechada).
import * as THREE from 'three';
import { canvasTexture, labelTexture, rng } from './util.js';
import { setupPort, buildPort } from './port.js';
import { buildMap } from './map.js';
import { buildLandcover } from './landcover.js';
import { groundDetail, asphaltDetail, facadeMaterial, setKind } from './look.js';

const CURB_W = 1.4;

export class Track {
  constructor(def, photoUrl, mapData = null) {
    this.def = def;
    this.mapData = mapData;
    this.half = def.width / 2;
    this.wallDist = this.half + (def.runoff ?? 9);   // borda da pista + área de escape = barreira
    const pts = def.points.map(p => new THREE.Vector3(p[0], p[1], p[2]));
    this.curve = new THREE.CatmullRomCurve3(pts, true, 'centripetal');
    this.length = this.curve.getLength();
    this.N = Math.max(300, Math.round(this.length / 2));   // uma amostra a cada ~2 m
    this.samples = [];
    this.normals = [];   // vetor "lateral" (aponta para a esquerda da direção da pista)
    this.tangents = [];
    for (let i = 0; i < this.N; i++) {
      const u = i / this.N;
      const p = this.curve.getPointAt(u);
      const t = this.curve.getTangentAt(u).setY(0).normalize();
      this.samples.push(p);
      this.tangents.push(t);
      this.normals.push(new THREE.Vector3(t.z, 0, -t.x));
    }
    this.group = new THREE.Group();
    this.photoUrl = photoUrl;
    if (def.port) setupPort(this);
    this.build();
  }

  // ------------------------------------------------------------ consulta
  /** Amostra mais próxima de pos. hint = índice anterior (busca local, rápida). */
  locate(pos, hint = -1) {
    let best = -1, bestD = Infinity;
    const scan = (i) => {
      const s = this.samples[i];
      const d = (s.x - pos.x) ** 2 + (s.z - pos.z) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    };
    if (hint >= 0) {
      for (let k = -25; k <= 25; k++) scan((hint + k + this.N) % this.N);
    }
    if (hint < 0 || bestD > (this.wallDist + 10) ** 2) {
      bestD = Infinity;
      for (let i = 0; i < this.N; i++) scan(i);
    }
    const s = this.samples[best], n = this.normals[best];
    const lat = (pos.x - s.x) * n.x + (pos.z - s.z) * n.z;
    return { idx: best, lat, point: s, normal: n, tangent: this.tangents[best] };
  }

  distanceToTrack(x, z) {
    let bestD = Infinity;
    for (let i = 0; i < this.N; i += 2) {
      const s = this.samples[i];
      const d = (s.x - x) ** 2 + (s.z - z) ** 2;
      if (d < bestD) bestD = d;
    }
    return Math.sqrt(bestD);
  }

  /** Posição de largada k (0 = pole). Duas filas, 9 m entre linhas. */
  gridSlot(k) {
    const back = Math.round((10 + Math.floor(k / 2) * 9) / (this.length / this.N));
    const i = (this.N - back) % this.N;
    const s = this.samples[i], n = this.normals[i], t = this.tangents[i];
    const side = (k % 2 === 0 ? 1 : -1) * this.half * 0.4;
    return {
      pos: new THREE.Vector3(s.x + n.x * side, s.y, s.z + n.z * side),
      heading: Math.atan2(t.x, t.z),
      idx: i,
    };
  }

  // ------------------------------------------------------------ geometria
  strip(offsetA, offsetB, y, vScale, material) {
    // Faixa paralela ao eixo da pista entre dois deslocamentos laterais.
    const pos = [], uv = [], idx = [];
    let dist = 0;
    for (let i = 0; i <= this.N; i++) {
      const j = i % this.N;
      const s = this.samples[j], n = this.normals[j];
      if (i > 0) dist += this.samples[j].distanceTo(this.samples[(j - 1 + this.N) % this.N]);
      pos.push(s.x + n.x * offsetA, s.y + y, s.z + n.z * offsetA);
      pos.push(s.x + n.x * offsetB, s.y + y, s.z + n.z * offsetB);
      uv.push(0, dist / vScale, 1, dist / vScale);
      if (i < this.N) {
        const a = i * 2;
        idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);  // normais para cima
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    return new THREE.Mesh(g, material);
  }

  wall(offset, height, material) {
    const pos = [], uv = [], idx = [];
    let dist = 0;
    for (let i = 0; i <= this.N; i++) {
      const j = i % this.N;
      const s = this.samples[j], n = this.normals[j];
      if (i > 0) dist += this.samples[j].distanceTo(this.samples[(j - 1 + this.N) % this.N]);
      const x = s.x + n.x * offset, z = s.z + n.z * offset;
      pos.push(x, s.y, z, x, s.y + height, z);
      uv.push(dist / 4, 0, dist / 4, 1);
      if (i < this.N) {
        const a = i * 2;
        idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    return new THREE.Mesh(g, material);
  }

  build() {
    const d = this.def, G = this.group, half = this.half;

    // chão
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const s of this.samples) { minX = Math.min(minX, s.x); maxX = Math.max(maxX, s.x); minZ = Math.min(minZ, s.z); maxZ = Math.max(maxZ, s.z); }
    this.bounds = { minX, maxX, minZ, maxZ };
    const size = Math.max(maxX - minX, maxZ - minZ) + (this.mapData ? 2600 : 700);
    const grassTex = canvasTexture(256, 256, (c, w, h) => {
      c.fillStyle = d.theme.ground; c.fillRect(0, 0, w, h);
      const r = rng(3);
      for (let i = 0; i < 2500; i++) {
        c.fillStyle = `rgba(${r() < .5 ? '0,0,0' : '255,255,255'},${r() * 0.07})`;
        c.fillRect(r() * w, r() * h, 2 + r() * 3, 2 + r() * 3);
      }
    });
    grassTex.repeat.set(size / 20, size / 20);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(size, size),
      groundDetail(new THREE.MeshLambertMaterial({ map: grassTex })));
    ground.rotation.x = -Math.PI / 2;
    ground.position.set((minX + maxX) / 2, d.port?.offshore ? (d.port.sea_level ?? -4.5) - 0.3 : -0.12, (minZ + maxZ) / 2);
    G.add(ground);

    // asfalto (faixa de acostamento cinza até a barreira + pista)
    const runoff = groundDetail(new THREE.MeshLambertMaterial({ color: d.theme.runoff }), 0.8);
    G.add(this.strip(-this.wallDist, this.wallDist, -0.02, 10, runoff));

    const roadTex = canvasTexture(256, 512, (c, w, h) => {
      c.fillStyle = d.theme.road; c.fillRect(0, 0, w, h);
      const r = rng(9);
      for (let i = 0; i < 4000; i++) { c.fillStyle = `rgba(255,255,255,${r() * 0.05})`; c.fillRect(r() * w, r() * h, 2, 2); }
      // trilhas escurecidas pela borracha dos pneus (duas por faixa)
      for (const x of [0.2, 0.36, 0.64, 0.8]) {
        const g = c.createLinearGradient((x - 0.06) * w, 0, (x + 0.06) * w, 0);
        g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(0.5, 'rgba(0,0,0,0.13)'); g.addColorStop(1, 'rgba(0,0,0,0)');
        c.fillStyle = g; c.fillRect((x - 0.06) * w, 0, 0.12 * w, h);
      }
      c.fillStyle = '#eee';
      c.fillRect(6, 0, 7, h); c.fillRect(w - 13, 0, 7, h);
      c.fillRect(w / 2 - 3, 0, 6, h * 0.45);
    });
    roadTex.anisotropy = 8;
    G.add(this.strip(-half, half, 0, d.width * 2, asphaltDetail(new THREE.MeshLambertMaterial({ map: roadTex }))));

    const curbTex = canvasTexture(16, 64, (c, w, h) => {
      c.fillStyle = '#d62d20'; c.fillRect(0, 0, w, h);
      c.fillStyle = '#f5f5f5'; c.fillRect(0, h / 2, w, h / 2);
    });
    const curbMat = new THREE.MeshLambertMaterial({ map: curbTex });
    G.add(this.strip(half, half + CURB_W, 0.02, 5, curbMat));
    G.add(this.strip(-half - CURB_W, -half, 0.02, 5, curbMat));

    // barreiras
    const barrierTex = canvasTexture(64, 32, (c, w, h) => {
      c.fillStyle = '#e9e9e9'; c.fillRect(0, 0, w, h);
      c.fillStyle = '#1565c0'; c.fillRect(0, 0, w / 2, h);
    });
    const barrierMat = new THREE.MeshLambertMaterial({ map: barrierTex, side: THREE.DoubleSide });
    G.add(this.wall(this.wallDist, 1.1, barrierMat));
    G.add(this.wall(-this.wallDist, 1.1, barrierMat));

    this.buildStart();
    this.buildUnitBuilding();
    if (this.mapData) buildMap(this, this.mapData);
    if (this.mapData?.landcover) buildLandcover(this, this.mapData.landcover);
    this.buildScenery();
    if (this.def.port) buildPort(this);
  }

  buildStart() {
    const s = this.samples[0], t = this.tangents[0];
    const heading = Math.atan2(t.x, t.z);
    const checker = canvasTexture(128, 16, (c, w, h) => {
      for (let x = 0; x < 16; x++) for (let y = 0; y < 2; y++) {
        c.fillStyle = (x + y) % 2 ? '#111' : '#fff'; c.fillRect(x * 8, y * 8, 8, 8);
      }
    });
    const line = new THREE.Mesh(new THREE.PlaneGeometry(this.def.width, 2), new THREE.MeshBasicMaterial({ map: checker }));
    line.rotation.set(-Math.PI / 2, heading, 0, 'YXZ');
    line.position.set(s.x, s.y + 0.03, s.z);
    this.group.add(line);

    // pórtico de largada com o nome da unidade
    const gate = new THREE.Group();
    const postMat = new THREE.MeshLambertMaterial({ color: 0x222831 });
    const span = this.def.width + CURB_W * 2 + 2;
    for (const side of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.8, 8, 0.8), postMat);
      post.position.set(side * span / 2, 4, 0);
      gate.add(post);
    }
    const banner = new THREE.Mesh(new THREE.BoxGeometry(span + 0.8, 2.2, 0.5), [
      postMat, postMat, postMat, postMat,
      new THREE.MeshBasicMaterial({ map: labelTexture(this.def.unit.toUpperCase(), '#ff5a1f', '#fff') }),
      new THREE.MeshBasicMaterial({ map: labelTexture(this.def.name.toUpperCase(), '#ff5a1f', '#fff') }),
    ]);
    banner.position.y = 8;
    gate.add(banner);
    gate.position.set(s.x, s.y, s.z);
    gate.rotation.y = heading;
    this.group.add(gate);
  }

  buildUnitBuilding() {
    const ub = this.def.unit_building;
    const i = Math.floor(((ub.at % 1) + 1) % 1 * this.N);
    const s = this.samples[i], n = this.normals[i], t = this.tangents[i];
    const sign = ub.side === 'right' ? -1 : 1;
    const dist = this.wallDist + ub.offset;
    const W = 34, H = 14, D = 18;
    const facadeMat = new THREE.MeshLambertMaterial({ color: 0xdddddd });
    const wallMat = new THREE.MeshLambertMaterial({ color: 0xc8ccd2 });
    if (this.photoUrl) {
      new THREE.TextureLoader().load(this.photoUrl, tex => {
        tex.colorSpace = THREE.SRGBColorSpace;
        facadeMat.map = tex; facadeMat.color.set(0xffffff); facadeMat.needsUpdate = true;
      });
    } else {
      facadeMat.map = labelTexture(this.def.unit, '#2d3e50', '#fff', 512, 256);
      facadeMat.color.set(0xffffff);
    }
    // face +Z do BoxGeometry recebe a foto; giramos o prédio para essa face olhar para a pista
    const b = new THREE.Mesh(new THREE.BoxGeometry(W, H, D), [wallMat, wallMat, wallMat, wallMat, facadeMat, wallMat]);
    b.position.set(s.x + n.x * sign * (dist + D / 2), s.y + H / 2, s.z + n.z * sign * (dist + D / 2));
    b.rotation.y = Math.atan2(-n.x * sign, -n.z * sign);
    this.group.add(b);

    const sign3d = new THREE.Mesh(new THREE.BoxGeometry(W * 0.8, 3, 0.4),
      new THREE.MeshBasicMaterial({ map: labelTexture(this.def.unit.toUpperCase(), '#ffc531', '#111') }));
    sign3d.position.copy(b.position).setY(s.y + H + 2);
    sign3d.rotation.y = b.rotation.y;
    this.group.add(sign3d);
    this.unitBuildingPos = b.position.clone();
  }

  buildScenery() {
    const sc = this.def.scenery, r = rng(sc.seed);
    const { minX, maxX, minZ, maxZ } = this.bounds;
    const pad = 180;
    const pick = (minDist, avoidBuilding = 30) => {
      for (let tries = 0; tries < 30; tries++) {
        const x = minX - pad + r() * (maxX - minX + pad * 2);
        const z = minZ - pad + r() * (maxZ - minZ + pad * 2);
        if (this.distanceToTrack(x, z) < minDist) continue;
        if (this.waterDist && this.waterDist(x, z) > -6) continue;
        if (this.inWater && this.inWater(x, z)) continue;
        if (this.inBuilding && this.inBuilding(x, z, 4)) continue;
        if (this.unitBuildingPos && Math.hypot(x - this.unitBuildingPos.x, z - this.unitBuildingPos.z) < avoidBuilding) continue;
        return [x, z];
      }
      return null;
    };

    // árvores (instanciadas: 1 draw call para tudo)
    const trunks = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.3, 0.4, 2, 6),
      new THREE.MeshLambertMaterial({ color: 0x6b4f2a }), sc.trees);
    const crowns = new THREE.InstancedMesh(new THREE.ConeGeometry(2.4, 6, 7),
      new THREE.MeshLambertMaterial({ color: 0x2f6b2f }), sc.trees);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sv = new THREE.Vector3();
    let nt = 0;
    // com cobertura real do solo a mata já vem do mapa; aqui só algumas árvores soltas
    const nTrees = this.landClass ? Math.min(40, sc.trees) : sc.trees;
    for (let k = 0; k < nTrees; k++) {
      const p = pick(this.wallDist + 4);
      if (!p) continue;
      const scale = 0.7 + r() * 0.8;
      sv.set(scale, scale, scale);
      m.compose(new THREE.Vector3(p[0], 1 * scale, p[1]), q, sv); trunks.setMatrixAt(nt, m);
      m.compose(new THREE.Vector3(p[0], 4.5 * scale, p[1]), q, sv); crowns.setMatrixAt(nt, m);
      crowns.setColorAt(nt, new THREE.Color().setHSL(0.27 + r() * 0.08, 0.45, 0.25 + r() * 0.12));
      nt++;
    }
    trunks.count = crowns.count = nt;
    this.group.add(trunks, crowns);

    // prédios genéricos ao redor
    const blds = new THREE.InstancedMesh(setKind(new THREE.BoxGeometry(1, 1, 1), 0), facadeMaterial(false), sc.buildings);
    let nb = 0;
    for (let k = 0; k < sc.buildings; k++) {
      const p = pick(this.wallDist + 45, 50);
      if (!p) continue;
      const w = 12 + r() * 22, h = 8 + r() * 35, dd = 12 + r() * 22;
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), r() * Math.PI);
      m.compose(new THREE.Vector3(p[0], h / 2, p[1]), q, sv.set(w, h, dd));
      blds.setMatrixAt(nb, m);
      blds.setColorAt(nb, new THREE.Color().setHSL(0.55 + r() * 0.1, 0.08, 0.55 + r() * 0.3));
      nb++;
    }
    blds.count = nb;
    this.group.add(blds);
  }
}
