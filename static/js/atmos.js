// Passagem do tempo e clima: sol e lua andam pelo céu, as cores mudam do amanhecer à noite, nuvens
// fecham, chove (com pista molhada, respingos, spray dos carros e relâmpagos), postes acendem e os carros
// ligam os faróis. Tudo sincronizado na corrida online: o estado depende só das opções da sala, de uma
// semente e do tempo de prova, então todos os pilotos veem o mesmo céu.
import * as THREE from 'three';
import { ATMO, MAX_LAMPS, MAX_CONES } from './look.js';
import { rng } from './util.js';

export const TOD_HOURS = { amanhecer: 5.75, dia: 11.5, entardecer: 17.45, noite: 21.0 };
export const WEATHERS = {
  sol:        { cover: 0.12, rain: 0,    storm: 0 },
  nublado:    { cover: 0.78, rain: 0,    storm: 0 },
  chuva:      { cover: 1.0,  rain: 0.55, storm: 0 },
  tempestade: { cover: 1.0,  rain: 1.0,  storm: 1 },
};
const CYCLE_RATE = 1 / 60;          // horas de jogo por segundo real (1 dia = 24 min)
const WEATHER_SEG = 150;            // clima variável: muda a cada 2,5 min (com 50 s de transição)
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const C = (h) => new THREE.Color(h);

// paleta por altura do sol (graus); "m" = manhã (mais rosado/frio), "t" = tarde (mais laranja/quente)
const KEYS = [
  { e: -14, zen: C('#03060e'), horM: C('#0b1222'), horT: C('#0b1222'), sun: C('#ff6030') },
  { e: -6,  zen: C('#172243'), horM: C('#a46a86'), horT: C('#b5543a'), sun: C('#ff5a28') },
  { e: 0,   zen: C('#36548f'), horM: C('#f1a688'), horT: C('#ff8644'), sun: C('#ff7a3c') },
  { e: 7,   zen: C('#4a73b8'), horM: C('#f3cfb0'), horT: C('#ffb468'), sun: C('#ffb070') },
  { e: 16,  zen: C('#5a82c2'), horM: C('#f2e2cc'), horT: C('#ffd6a0'), sun: C('#ffd29a') },
  { e: 34,  zen: null,         horM: null,         horT: null,         sun: C('#fff2dc') },   // dia: cores do tema da pista
];

/** Hora "real" de Brasília (para o horário automático). */
export function brasiliaHour() {
  const d = new Date();
  return ((d.getUTCHours() - 3 + 24) % 24) + d.getUTCMinutes() / 60;
}

export class Atmosphere {
  constructor({ scene, renderer, sky, sun, hemi, sunDir, fog }) {
    Object.assign(this, { scene, renderer, sky, sun, hemi, sunDir, fog });
    this.opts = { tod: 'dia', weather: 'sol', cycle: false, seed: 1, hour0: 11.5 };
    this.hour = 11.5;
    this.w = { ...WEATHERS.sol };
    this.wet = 0; this.night = 0; this.lights = 0; this.flash = 0;
    this.nextBolt = 6; this.onThunder = null;
    this.lamps = []; this.cars = [];
    this.first = true;
    this.tmp = { c: new THREE.Color(), c2: new THREE.Color(), v: new THREE.Vector3() };
    this.rain = new Rain(); scene.add(this.rain.lines, this.rain.splash);
    this.spray = new Spray(); scene.add(this.spray.points);
    this.halo = haloMaterials();
  }

  /** Opções da sala: { tod: auto|amanhecer|dia|entardecer|noite, weather: auto|sol|nublado|chuva|tempestade, cycle, seed, hour_now } */
  configure(o = {}) {
    const tod = o.tod || 'auto', weather = o.weather || 'auto';
    const hour0 = tod === 'auto' ? (o.hour_now ?? brasiliaHour()) : TOD_HOURS[tod] ?? 11.5;
    const key = [tod, weather, o.cycle !== false, o.seed, Math.round(hour0 * 4)].join('|');
    if (key === this.key) return;
    this.key = key;
    this.opts = { tod, weather, cycle: o.cycle !== false, seed: o.seed || 1, hour0 };
  }

  hourAt(t) { return (this.opts.hour0 + (this.opts.cycle ? t * CYCLE_RATE : 0)) % 24; }

  /** Clima no tempo t (s de prova). "auto" = sequência sorteada pela semente da sala, com transições. */
  weatherAt(t) {
    if (this.opts.weather !== 'auto') return WEATHERS[this.opts.weather] || WEATHERS.sol;
    const pick = (k) => {
      const r = rng(this.opts.seed * 7919 + k * 104729)();
      return WEATHERS[r < 0.5 ? 'sol' : r < 0.75 ? 'nublado' : r < 0.93 ? 'chuva' : 'tempestade'];
    };
    const k = Math.floor(t / WEATHER_SEG), f = smooth(WEATHER_SEG - 50, WEATHER_SEG, t - k * WEATHER_SEG);
    const a = pick(k), b = pick(k + 1);
    return { cover: a.cover + (b.cover - a.cover) * f, rain: a.rain + (b.rain - a.rain) * f, storm: a.storm + (b.storm - a.storm) * f };
  }

  /** Postes de luz ao longo da pista (atrás da barreira, braço sobre a borda). */
  buildLamps(track) {
    const g = new THREE.Group();
    const step = Math.max(14, Math.round(44 / (track.length / track.N)));
    const spots = [];
    for (let i = 10, k = 0; i < track.N - 10; i += step, k++) {
      const side = k % 2 ? 1 : -1, p = track.samples[i], n = track.normals[i];
      const off = track.wallDist + 1.6;
      const base = p.clone().addScaledVector(n, side * off);
      const head = p.clone().addScaledVector(n, side * (off - 3.2)); head.y = p.y + 8.6;
      spots.push({ base, head, side, n: n.clone() });
    }
    const n = spots.length;
    const poleM = new THREE.MeshLambertMaterial({ color: 0x4b5058 });
    const poles = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.11, 0.16, 9, 6), poleM, n);
    const arms = new THREE.InstancedMesh(new THREE.BoxGeometry(0.12, 0.12, 3.4), poleM, n);
    this.headMat = new THREE.MeshBasicMaterial({ color: 0x9aa0a6 });
    const heads = new THREE.InstancedMesh(new THREE.BoxGeometry(0.5, 0.16, 1.1), this.headMat, n);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1);
    const haloPos = new Float32Array(n * 3);
    spots.forEach((s, i) => {
      const yaw = Math.atan2(s.n.x, s.n.z);
      q.setFromAxisAngle(up, yaw);
      poles.setMatrixAt(i, m.compose(new THREE.Vector3(s.base.x, s.base.y + 4.5, s.base.z), new THREE.Quaternion(), one));
      const mid = s.base.clone().lerp(s.head, 0.5); mid.y = s.head.y + 0.25;
      arms.setMatrixAt(i, m.compose(mid, q, one));
      heads.setMatrixAt(i, m.compose(s.head, q, one));
      haloPos.set([s.head.x, s.head.y - 0.15, s.head.z], i * 3);
      this.lamps.push({ pos: new THREE.Vector3(s.head.x, s.head.y - 0.4, s.head.z), d: 0 });
    });
    poles.castShadow = arms.castShadow = true;
    const hg = new THREE.BufferGeometry(); hg.setAttribute('position', new THREE.BufferAttribute(haloPos, 3));
    this.lampHalo = new THREE.Points(hg, this.halo.lamp);
    this.lampHalo.frustumCulled = false;
    g.add(poles, arms, heads, this.lampHalo);
    return g;
  }

  /** Brilho dos faróis e lanternas num carro (sprites que acendem à noite e na chuva). */
  dressCar(mesh) {
    const u = mesh.userData, L = u.length || 4, y = Math.min(0.75, (u.height || 1.5) * 0.45);
    for (const s of [-1, 1]) {
      const f = new THREE.Sprite(this.halo.head); f.position.set(s * 0.58, y, L / 2 + 0.08); f.scale.setScalar(1.3);
      const r = new THREE.Sprite(this.halo.tail); r.position.set(s * 0.6, y + 0.05, -L / 2 - 0.06); r.scale.setScalar(0.7);
      mesh.add(f, r);
    }
  }

  /**
   * Avança o céu. t = segundos de prova (0 no lobby), focus = carro/câmera,
   * cars = [{ pos, heading, speed }] para faróis e spray.
   */
  update(dt, t, camera, focus, cars) {
    const k = this.first ? 1 : Math.min(1, dt * 1.2);   // transições suaves (troca de opção no lobby)
    // hora: anda pelo caminho mais curto no relógio
    const target = this.hourAt(t);
    let dh = ((target - this.hour + 36) % 24) - 12;
    this.hour = (this.hour + dh * (Math.abs(dh) > 0.02 ? Math.min(1, k * 2) : 1) + 24) % 24;
    const wt = this.weatherAt(t);
    for (const key of ['cover', 'rain', 'storm']) this.w[key] += (wt[key] - this.w[key]) * (this.first ? 1 : Math.min(1, dt * (t === 0 ? 2.5 : 0.35)));
    const w = this.w;
    // pista molhada: encharca em ~25 s de chuva e seca em ~2 min
    const wetT = Math.min(1, w.rain * 1.6);
    this.wet += (wetT - this.wet) * Math.min(1, dt * (wetT > this.wet ? 0.04 + w.rain * 0.06 : 0.008));
    if (this.first || t === 0) this.wet += (wetT - this.wet) * (this.first ? 1 : Math.min(1, dt * 1.5));   // no lobby, troca na hora
    this.first = false;

    // ---- sol e lua
    const a = (this.hour - 6) / 12 * Math.PI;               // 0 nascente (leste), π poente (oeste)
    const sunDir = this.tmp.v.set(Math.cos(a), Math.sin(a) * 0.95, -0.38).normalize();
    const elev = Math.asin(sunDir.y) * 180 / Math.PI;
    const moon = new THREE.Vector3(-sunDir.x * 0.8, Math.max(0.35, -sunDir.y), 0.45).normalize();
    const morning = this.hour < 12;
    const day = smooth(-6, 12, elev);
    this.night = 1 - smooth(-10, 2, elev);
    const sunUp = smooth(-4, 8, elev), moonUp = smooth(-4, -12, elev);
    const overcast = smooth(0.3, 1, w.cover);
    // a luz direcional vira luar quando o sol se põe (troca no ponto em que as duas estão zeradas)
    const lightDir = elev > -4 ? sunDir : moon;
    this.sunDir.copy(lightDir);

    // ---- cores do céu
    const sk = this.sky.u, pal = this.palette(elev, morning);
    const gray = (c, amt, lum) => { const l = (c.r * 0.3 + c.g * 0.59 + c.b * 0.11) * lum; return c.lerp(this.tmp.c2.setRGB(l, l, l * 1.04), amt); };
    const dark = 1 - w.rain * 0.35 - overcast * 0.15;
    sk.zenith.value.copy(gray(pal.zen, overcast * 0.75, 1.05)).multiplyScalar(dark);
    sk.horizon.value.copy(gray(pal.hor, overcast * 0.7, 1.0)).multiplyScalar(dark);
    sk.ground.value.copy(sk.horizon.value).multiplyScalar(0.85);
    sk.sunColor.value.copy(pal.sun);
    sk.sunDir.value.copy(sunDir);
    sk.moonDir.value.copy(moon);
    sk.cover.value = w.cover;
    sk.night.value = this.night * (1 - overcast * 0.9);
    sk.sunVis.value = smooth(-8, 2, elev);
    // nuvem: tingida pelo sol no nascer/pôr, branca de dia, cinza-azulada de luar à noite
    const cl = this.tmp.c.copy(pal.sun).lerp(C('#ffffff'), smooth(10, 36, elev)).multiplyScalar(0.35 + 0.65 * day);
    cl.lerp(C('#262f42'), this.night);
    sk.cloudLit.value.copy(cl).lerp(C('#8a9099').multiplyScalar(0.3 + 0.7 * day), overcast * 0.6).multiplyScalar(1 - w.rain * 0.45);
    sk.cloudDark.value.copy(sk.cloudLit.value).multiplyScalar(0.62 - overcast * 0.12);
    this.sky.horizon.copy(sk.horizon.value);                 // névoa e fundo seguem o horizonte

    // ---- luzes da cena
    this.flashTick(dt);
    const sunI = 2.0 * sunUp * (1 - overcast * 0.78);
    this.sun.intensity = sunI + 0.32 * moonUp * (1 - overcast * 0.7);
    this.sun.color.copy(elev > -4 ? pal.sun : C('#9fb4e8'));
    this.hemi.intensity = (0.62 + 1.0 * day) * (1 + overcast * 0.12) * (1 - w.rain * 0.12) + this.flash * 3;
    this.hemi.color.copy(C('#30406a')).lerp(C('#dfefff'), day).lerp(sk.horizon.value, 0.25 * (1 - day) + 0.15 * smooth(-6, 8, elev) * (1 - smooth(8, 20, elev)));
    gray(this.hemi.color, overcast * 0.6, 1.1);
    this.hemi.groundColor.copy(C('#14171c')).lerp(C('#4a5a3a'), day);
    this.renderer.toneMappingExposure = 1.25 + this.night * 0.4 + overcast * 0.1;
    if (this.scene.environment) this.scene.environmentIntensity = 0.15 + 0.65 * day * (1 - overcast * 0.4);
    // névoa: chuva fecha a visão; neblina leve no amanhecer
    const haze = morning ? smooth(-8, 0, elev) * (1 - smooth(6, 16, elev)) : 0;
    this.fog.near = 220 * (1 - w.rain * 0.72) * (1 - haze * 0.5);
    this.fog.far = 720 * (1 - w.rain * 0.52) * (1 - haze * 0.25);

    // ---- postes e faróis (luzes no shader)
    this.lights = Math.min(1, smooth(6, -3, elev) + smooth(0.85, 1, w.cover) * 0.55 + w.storm * 0.3);
    ATMO.uNight.value = this.night;
    ATMO.uWet.value = this.wet;
    ATMO.uSkyRefl.value.copy(sk.horizon.value).lerp(sk.zenith.value, 0.3);
    ATMO.uSunDirW.value.copy(sunDir);
    ATMO.uSunColW.value.copy(pal.sun).multiplyScalar(sunUp * (1 - overcast * 0.9));
    ATMO.uLightsOn.value = this.lights > 0.01 ? 1 : 0;
    this.placeLights(focus, cars);
    this.headMat?.color.copy(C('#9aa0a6')).lerp(C('#fff2d6'), this.lights);
    this.halo.lamp.uniforms.uI.value = this.lights;
    this.halo.lamp.uniforms.uScale.value = this.spray.u.uScale.value = this.renderer.domElement.height / 2;
    this.halo.head.opacity = this.lights * 0.9;
    this.halo.tail.opacity = this.lights * 0.55;

    // ---- chuva
    const cam = camera.position;
    this.rain.update(t, dt, cam, focus, w.rain, this.night, this.renderer);
    const sprayAmt = Math.max(this.wet - 0.15, 0) / 0.85;
    this.spray.update(dt, sprayAmt > 0 ? cars : [], sprayAmt, this.night);
  }

  palette(elev, morning) {
    const day = { zen: this.sky.day.zenith, hor: this.sky.day.horizon };
    let i = 0;
    while (i < KEYS.length - 1 && elev > KEYS[i + 1].e) i++;
    const A = KEYS[i], B = KEYS[Math.min(KEYS.length - 1, i + 1)];
    const f = A === B ? 0 : smooth(A.e, B.e, elev);
    const get = (K, f2) => K[f2] || day[f2 === 'zen' ? 'zen' : 'hor'];
    const pick = (K) => ({ zen: get(K, 'zen'), hor: K.zen ? (morning ? K.horM : K.horT) : day.hor });
    const a = pick(A), b = pick(B);
    return {
      zen: new THREE.Color().copy(a.zen).lerp(b.zen, f),
      hor: new THREE.Color().copy(a.hor).lerp(b.hor, f),
      sun: new THREE.Color().copy(A.sun).lerp(B.sun, f),
    };
  }

  placeLights(focus, cars) {
    const lamps = ATMO.uLamp.value, cones = ATMO.uCone.value, dirs = ATMO.uConeDir.value;
    for (const l of this.lamps) l.d = l.pos.distanceToSquared(focus);
    const near = this.lights > 0.01 ? [...this.lamps].sort((a, b) => a.d - b.d).slice(0, MAX_LAMPS) : [];
    for (let i = 0; i < MAX_LAMPS; i++) {
      const l = near[i];
      if (l) lamps[i].set(l.pos.x, l.pos.y, l.pos.z, 2.6 * this.lights); else lamps[i].w = 0;
    }
    const lit = this.lights > 0.01 ? cars.slice(0, MAX_CONES) : [];
    for (let i = 0; i < MAX_CONES; i++) {
      const c = lit[i];
      if (!c) { cones[i].w = 0; continue; }
      const fx = Math.sin(c.heading), fz = Math.cos(c.heading);
      cones[i].set(c.pos.x + fx * (c.len / 2 + 0.2), c.pos.y + 0.7, c.pos.z + fz * (c.len / 2 + 0.2), 10 * this.lights);
      dirs[i].set(fx, -0.07, fz).normalize();
    }
  }

  flashTick(dt) {
    this.flash = Math.max(0, this.flash - dt * 5);
    if (this.w.storm < 0.5) { this.sky.u.flash.value = 0; return; }
    this.nextBolt -= dt;
    if (this.nextBolt <= 0) {
      this.nextBolt = 7 + Math.random() * 14;
      const dist = Math.random();
      // relâmpago: 2–3 piscadas; o trovão chega depois (som anda ~340 m/s)
      const pulses = 2 + (Math.random() < 0.5 ? 1 : 0);
      for (let p = 0; p < pulses; p++) setTimeout(() => { this.flash = 0.6 + Math.random() * 0.4 - dist * 0.3; }, p * (60 + Math.random() * 90));
      setTimeout(() => this.onThunder?.(dist), 400 + dist * 3500);
    }
    this.sky.u.flash.value = this.flash * 0.8;
  }
}

// ------------------------------------------------------------------ brilhos (halos)
function haloTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d'), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.25, 'rgba(255,255,255,.55)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}
function haloMaterials() {
  const map = haloTexture();
  const add = { map, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false };
  const lamp = new THREE.ShaderMaterial({
    uniforms: { map: { value: map }, uI: { value: 0 }, uScale: { value: 600 } },
    vertexShader: `uniform float uScale; void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_PointSize = 5.5 * uScale / -mv.z; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform sampler2D map; uniform float uI; void main() { gl_FragColor = texture2D(map, gl_PointCoord) * vec4(1.0, 0.8, 0.55, uI); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  return {
    lamp,
    head: new THREE.SpriteMaterial({ ...add, color: 0xfff4e0, opacity: 0 }),
    tail: new THREE.SpriteMaterial({ ...add, color: 0xff2a1a, opacity: 0 }),
  };
}

// ------------------------------------------------------------------ chuva: gotas (riscos) e respingos no chão, tudo na GPU
class Rain {
  constructor() {
    const N = this.N = 7000;
    const seed = new Float32Array(N * 2 * 3), end = new Float32Array(N * 2);
    for (let i = 0; i < N; i++) {
      const x = Math.random(), y = Math.random(), z = Math.random();
      seed.set([x, y, z, x, y, z], i * 6); end[i * 2 + 1] = 1;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(seed, 3));
    g.setAttribute('aEnd', new THREE.BufferAttribute(end, 1));
    this.u = { uTime: { value: 0 }, uCam: { value: new THREE.Vector3() }, uRel: { value: new THREE.Vector3() },
               uBox: { value: new THREE.Vector3(46, 26, 46) }, uFall: { value: new THREE.Vector3(1.5, -24, 0.8) },
               uOp: { value: 0 }, uCol: { value: new THREE.Color(0.75, 0.8, 0.88) } };
    this.lines = new THREE.LineSegments(g, new THREE.ShaderMaterial({
      uniforms: this.u, transparent: true, depthWrite: false, fog: false,
      vertexShader: `
        uniform float uTime; uniform vec3 uCam, uRel, uBox, uFall; attribute float aEnd; varying float vA;
        void main() {
          vec3 p = mod(position * uBox + uFall * uTime - uCam, uBox) - uBox * 0.5;
          vec3 w = uCam + p - uRel * 0.028 * aEnd;     // risco no sentido da queda relativa à câmera
          vA = (1.0 - smoothstep(10.0, 23.0, length(p))) * (0.35 + 0.65 * aEnd);
          gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
        }`,
      fragmentShader: `uniform float uOp; uniform vec3 uCol; varying float vA; void main() { gl_FragColor = vec4(uCol, uOp * vA); }`,
    }));
    this.lines.frustumCulled = false;
    this.lines.renderOrder = 5;
    // respingos: anéis que abrem e somem em volta do carro
    const M = 900, sp = new Float32Array(M * 3);
    for (let i = 0; i < M; i++) sp.set([Math.random(), Math.random(), Math.random()], i * 3);
    const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.BufferAttribute(sp, 3));
    this.su = { uTime: { value: 0 }, uC: { value: new THREE.Vector3() }, uOp: { value: 0 }, uScale: { value: 600 }, uCol: this.u.uCol };
    this.splash = new THREE.Points(sg, new THREE.ShaderMaterial({
      uniforms: this.su, transparent: true, depthWrite: false, fog: false,
      vertexShader: `
        uniform float uTime, uScale; uniform vec3 uC; varying float vA;
        float h(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
        void main() {
          float per = 0.45 + position.y * 0.3, k = uTime / per + position.z * 7.0, ph = fract(k), cell = floor(k);
          vec2 o = vec2(h(position.xy + cell), h(position.yx * 1.7 + cell)) - 0.5;
          vec3 w = vec3(uC.x + o.x * 36.0, uC.y + 0.04, uC.z + o.y * 36.0);
          vec4 mv = viewMatrix * vec4(w, 1.0);
          vA = (1.0 - ph) * (1.0 - smoothstep(8.0, 18.0, length(o * 36.0)));
          gl_PointSize = (0.15 + ph * 0.5) * uScale / -mv.z;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        uniform float uOp; uniform vec3 uCol; varying float vA;
        void main() { float d = length(gl_PointCoord - 0.5); float ring = smoothstep(0.5, 0.42, d) * smoothstep(0.22, 0.36, d);
          gl_FragColor = vec4(uCol, ring * vA * uOp); }`,
    }));
    this.splash.frustumCulled = false;
    this.prevCam = new THREE.Vector3(); this.camVel = new THREE.Vector3();
  }
  update(t, dt, cam, focus, rain, night, renderer) {
    const on = rain > 0.02;
    this.lines.visible = this.splash.visible = on;
    if (dt > 0) this.camVel.copy(cam).sub(this.prevCam).divideScalar(Math.max(dt, 1e-3)).clampLength(0, 80);
    this.prevCam.copy(cam);
    if (!on) return;
    this.u.uTime.value = (performance.now() / 1000) % 600;
    this.u.uCam.value.copy(cam);
    this.u.uRel.value.copy(this.u.uFall.value).sub(this.camVel);
    this.u.uOp.value = (0.28 + rain * 0.25) * (1 - night * 0.45);
    this.u.uCol.value.setRGB(0.75, 0.8, 0.88).multiplyScalar(1 - night * 0.55);
    this.lines.geometry.setDrawRange(0, 2 * Math.floor(this.N * Math.min(1, rain)));
    const scale = renderer.domElement.height / 2;
    this.su.uScale.value = scale;
    this.su.uTime.value = this.u.uTime.value;
    this.su.uC.value.copy(focus);
    this.su.uOp.value = rain * 0.5;
  }
}

// ------------------------------------------------------------------ spray das rodas na pista molhada
class Spray {
  constructor() {
    const N = this.N = 1400;
    this.pos = new Float32Array(N * 3); this.vel = new Float32Array(N * 3); this.life = new Float32Array(N); this.max = new Float32Array(N);
    this.alpha = new Float32Array(N);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aA', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    this.u = { uScale: { value: 600 }, uCol: { value: new THREE.Color(0.8, 0.83, 0.87) }, map: { value: haloTexture() } };
    this.points = new THREE.Points(g, new THREE.ShaderMaterial({
      uniforms: this.u, transparent: true, depthWrite: false,
      vertexShader: `uniform float uScale; attribute float aA; varying float vA;
        void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); vA = aA; gl_PointSize = (1.2 + (1.0 - aA) * 2.2) * uScale / -mv.z; gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `uniform sampler2D map; uniform vec3 uCol; varying float vA;
        void main() { gl_FragColor = vec4(uCol, texture2D(map, gl_PointCoord).a * vA * 0.32); }`,
    }));
    this.points.frustumCulled = false;
    this.i = 0; this.acc = 0;
  }
  update(dt, cars, amt, night) {
    const P = this.pos, V = this.vel, L = this.life;
    this.u.uCol.value.setRGB(0.8, 0.83, 0.87).multiplyScalar(1 - night * 0.6);
    for (const c of cars) {
      const sp = Math.abs(c.speed);
      if (sp < 7) continue;
      let n = amt * (sp / 30) * dt * 140 + (c.acc || 0);
      c.acc = n % 1;
      const fx = Math.sin(c.heading), fz = Math.cos(c.heading);
      for (n = Math.floor(n); n > 0; n--) {
        const i = this.i = (this.i + 1) % this.N, side = Math.random() < 0.5 ? -1 : 1;
        P[i * 3] = c.pos.x - fx * c.len * 0.45 + fz * side * 0.75;
        P[i * 3 + 1] = c.pos.y + 0.25;
        P[i * 3 + 2] = c.pos.z - fz * c.len * 0.45 - fx * side * 0.75;
        const back = sp * (0.55 + Math.random() * 0.25);
        V[i * 3] = fx * back + (Math.random() - 0.5) * 3 + fz * side * 1.5;
        V[i * 3 + 1] = 1.5 + Math.random() * 2.5;
        V[i * 3 + 2] = fz * back + (Math.random() - 0.5) * 3 - fx * side * 1.5;
        this.max[i] = L[i] = 0.5 + Math.random() * 0.6;
      }
    }
    let live = false;
    for (let i = 0; i < this.N; i++) {
      if (L[i] <= 0) { this.alpha[i] = 0; continue; }
      live = true;
      L[i] -= dt;
      const drag = Math.exp(-dt * 2.5);
      V[i * 3] *= drag; V[i * 3 + 2] *= drag; V[i * 3 + 1] -= 6 * dt;
      P[i * 3] += V[i * 3] * dt; P[i * 3 + 1] = Math.max(P[i * 3 + 1] + V[i * 3 + 1] * dt, 0.05); P[i * 3 + 2] += V[i * 3 + 2] * dt;
      this.alpha[i] = Math.max(0, L[i] / this.max[i]);
    }
    this.points.visible = live;
    if (live) {
      this.points.geometry.attributes.position.needsUpdate = true;
      this.points.geometry.attributes.aA.needsUpdate = true;
    }
  }
}
