// Competição contra o relógio e "sensação": fantasma, parciais, delta, limites de pista,
// pontos de drift, indicador de frenagem e gravação para o replay.
import * as THREE from 'three';

export const GHOST_DT = 50;   // ms entre amostras do fantasma

// ------------------------------------------------------------------ fantasma
/** Grava a volta atual: [t(ms), x, z, rumo, u] — u = progresso na volta (negativo antes da linha). */
export class LapRecorder {
  constructor() { this.data = []; this.next = 0; }
  reset() { this.data = []; this.next = 0; }
  push(t, phys, u) {
    if (t < this.next) return;
    this.next = t + GHOST_DT;
    this.data.push([Math.round(t), +phys.pos.x.toFixed(2), +phys.pos.z.toFixed(2), +phys.heading.toFixed(3), +u.toFixed(5)]);
  }
}

/** Uma volta gravada, com busca por tempo (posição do fantasma) e por progresso (delta). */
export class GhostLap {
  constructor(data) {
    this.data = data;
    this.ms = data.length ? data[data.length - 1][0] : 0;
    // progresso "monótono" para a busca do delta (ignora pequenos recuos)
    let m = -Infinity;
    this.mono = data.map(p => (m = Math.max(m, p[4])));
  }
  /** Pose no instante t (ms desde o início da volta). */
  at(t) {
    const d = this.data;
    if (!d.length) return null;
    if (t <= d[0][0]) return { x: d[0][1], z: d[0][2], h: d[0][3], u: d[0][4] };
    if (t >= this.ms) return null;
    let lo = 0, hi = d.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (d[mid][0] <= t) lo = mid; else hi = mid; }
    const a = d[lo], b = d[hi], k = (t - a[0]) / Math.max(1, b[0] - a[0]);
    let dh = b[3] - a[3]; dh = Math.atan2(Math.sin(dh), Math.cos(dh));
    return { x: a[1] + (b[1] - a[1]) * k, z: a[2] + (b[2] - a[2]) * k, h: a[3] + dh * k, u: a[4] + (b[4] - a[4]) * k };
  }
  /** Tempo em que o fantasma passou pelo progresso u (null fora da faixa gravada). */
  timeAt(u) {
    const m = this.mono, d = this.data;
    if (!m.length || u < m[0] || u > m[m.length - 1]) return null;
    let lo = 0, hi = m.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (m[mid] <= u) lo = mid; else hi = mid; }
    const k = (u - m[lo]) / Math.max(1e-9, m[hi] - m[lo]);
    return d[lo][0] + (d[hi][0] - d[lo][0]) * Math.min(1, Math.max(0, k));
  }
}

// ------------------------------------------------------------------ parciais
export const SECTORS = 4;
/** Cor de cada parcial: roxo = melhor da pista, verde = seu melhor, amarelo = mais lento. */
export function sectorClass(ms, mine, rec) {
  if (rec != null && ms <= rec) return 'rec';
  if (mine == null || ms <= mine) return 'pb';
  return 'slow';
}

// ------------------------------------------------------------------ limites de pista e volta limpa
/** Fora da pista (as quatro rodas) por mais de 1 s na volta, ou "R" para voltar à pista: volta inválida. */
export class LapJudge {
  // Regra de limite de pista mais justa: só conta quando o carro inteiro passou da zebra (as 4 rodas fora),
  // e só invalida uma escapada longa (> 1,5 s seguidos em velocidade) ou se somar muito tempo fora na volta.
  // Sair um pouco numa curva e voltar não invalida mais.
  constructor() { this.reset(); }
  reset() { this.off = 0; this.total = 0; this.back = 0; this.invalid = false; this.reason = ''; this.wall = false; }
  update(dt, phys) {
    const out = Math.abs(phys.lat ?? 0) > phys.track.half + 2.4;
    if (out && Math.abs(phys.forwardSpeed) > 8) {
      this.off += dt; this.total += dt; this.back = 0;
    } else if (this.off > 0 && (this.back += dt) > 0.4) {
      this.off = 0;                      // voltou para a pista: a próxima escapada começa do zero
    }
    if (!this.invalid && (this.off > 1.5 || this.total > 4)) {
      this.invalid = true; this.reason = 'saiu da pista'; return true;
    }
    if (phys.touchedWall) { this.wall = true; phys.touchedWall = false; }
    return false;
  }
  respawned() { if (!this.invalid) { this.invalid = true; this.reason = 'voltou à pista com R'; return true; } return false; }
}

// ------------------------------------------------------------------ drift
export class DriftMeter {
  constructor() { this.score = 0; this.idle = 0; this.best = 0; }
  /** Devolve a pontuação fechada quando a derrapagem termina (ou null). */
  update(dt, phys) {
    const sp = Math.abs(phys.forwardSpeed);
    const beta = Math.atan2(Math.abs(phys.lateralSpeed), Math.max(1, sp));
    if (phys.wallHit > 0 && this.score) { this.score = 0; this.idle = 0; return -1; }   // bateu: perde tudo
    if (sp > 9 && beta > 0.16 && phys.onRoad && phys.forwardSpeed > 0) {
      this.score += beta * sp * dt * 45 * (1 + Math.min(2, this.score / 2500));
      this.idle = 0;
      return null;
    }
    if (!this.score) return null;
    this.idle += dt;
    if (this.idle < 0.7) return null;
    const s = Math.round(this.score);
    this.score = 0; this.idle = 0;
    this.best = Math.max(this.best, s);
    return s;
  }
}

// ------------------------------------------------------------------ indicador de frenagem
/** Velocidade máxima de curva em cada ponto da pista, pela curvatura do traçado. */
export function cornerSpeeds(track, latG) {
  const N = track.N, step = track.length / N, w = 4, out = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const a = track.tangents[(i - w + N) % N], b = track.tangents[(i + w) % N];
    const ang = Math.acos(Math.min(1, Math.max(-1, a.x * b.x + a.z * b.z)));
    const k = ang / (2 * w * step);
    out[i] = k > 1e-4 ? Math.sqrt(latG * 0.82 / k) : 999;
  }
  // a curva "começa" um pouco antes do ponto mais fechado
  const sm = new Float32Array(N);
  for (let i = 0; i < N; i++) { let m = 999; for (let j = -2; j <= 2; j++) m = Math.min(m, out[(i + j + N) % N]); sm[i] = m; }
  return sm;
}

/** true quando já passou da hora de frear para a próxima curva. */
export function needBrake(track, speeds, phys) {
  const v = Math.abs(phys.forwardSpeed);
  if (v < 12 || phys.forwardSpeed < 0) return false;
  const N = track.N, step = track.length / N, dec = phys.t.brake * 0.85;
  const look = Math.min(N - 1, Math.ceil((v * v / (2 * dec) + v * 0.6 + 10) / step));
  for (let j = 1; j <= look; j++) {
    const vc = speeds[(phys.idx + j) % N];
    if (vc >= v) continue;
    const need = (v * v - vc * vc) / (2 * dec) + v * 0.35;   // + tempo de reação
    if (j * step <= need) return true;
  }
  return false;
}

// ------------------------------------------------------------------ replay
/** Grava a corrida inteira (você e os outros) a cada 50 ms. */
export class RaceTape {
  constructor() { this.frames = []; this.next = 0; }
  reset() { this.frames = []; this.next = 0; }
  push(t, me, others) {
    if (t < this.next || this.frames.length > 40000) return;
    this.next = t + GHOST_DT;
    this.frames.push({ t, me, o: others });
  }
  /** true quando já é hora da próxima amostra (evita montar o quadro à toa). */
  due(t) { return t >= this.next && this.frames.length <= 40000; }
  get ms() { return this.frames.length ? this.frames[this.frames.length - 1].t : 0; }
  at(t) {
    const f = this.frames;
    if (!f.length) return null;
    let lo = 0, hi = f.length - 1;
    if (t >= f[hi].t) return { a: f[hi], b: f[hi], k: 0 };
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (f[mid].t <= t) lo = mid; else hi = mid; }
    return { a: f[lo], b: f[hi], k: (t - f[lo].t) / Math.max(1, f[hi].t - f[lo].t) };
  }
}

export function lerpPose(a, b, k) {
  if (!a) return null;
  if (!b) return a;
  let dh = b[3] - a[3]; dh = Math.atan2(Math.sin(dh), Math.cos(dh));
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k, a[3] + dh * k, a[4] + ((b[4] ?? 0) - (a[4] ?? 0)) * k];
}

/** Câmeras do replay: drone girando em volta do carro, câmera de TV na beira da pista e perseguição alta. */
export class ReplayDirector {
  constructor(track) { this.track = track; this.shot = 0; this.shotT = 0; this.tv = null; }
  pose(dt, car) {
    this.shotT += dt;
    const p = new THREE.Vector3(car[0], car[1], car[2]);
    const fwd = new THREE.Vector3(Math.sin(car[3]), 0, Math.cos(car[3]));
    if (this.shotT > (this.shot === 1 ? 7 : 6)) { this.shot = (this.shot + 1) % 3; this.shotT = 0; this.tv = null; }
    if (this.shot === 0) {
      // drone: órbita lenta, alta
      const a = this.shotT * 0.35 + car[3] + Math.PI * 0.75;
      return { pos: p.clone().add(new THREE.Vector3(Math.sin(a) * 22, 11, Math.cos(a) * 22)), look: p.clone().add(new THREE.Vector3(0, 0.8, 0)), fov: 55 };
    }
    if (this.shot === 1) {
      // TV: câmera parada na beira da pista, à frente do carro; troca quando o carro passa longe
      const tr = this.track;
      if (!this.tv || this.tv.distanceTo(p) > 75) {
        const loc = tr.locate(p);
        const i = (loc.idx + Math.round(40 / (tr.length / tr.N))) % tr.N;
        const side = Math.random() < 0.5 ? -1 : 1;
        this.tv = tr.samples[i].clone().addScaledVector(tr.normals[i], side * (tr.half + 9)).add(new THREE.Vector3(0, 4.5, 0));
      }
      const d = this.tv.distanceTo(p);
      return { pos: this.tv.clone(), look: p.clone().add(new THREE.Vector3(0, 0.8, 0)), fov: Math.max(18, Math.min(60, 1400 / Math.max(10, d))) };
    }
    // perseguição alta, estilo helicóptero
    return { pos: p.clone().addScaledVector(fwd, -16).add(new THREE.Vector3(0, 8, 0)), look: p.clone().addScaledVector(fwd, 6), fov: 60 };
  }
}
