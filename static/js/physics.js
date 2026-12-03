// Física "semi-simulação": modelo de bicicleta com pneus que escorregam, câmbio automático
// de 6 marchas, transferência de peso e atrito realista (freio ~1 g, curva ~1,1 g).
// Continua acessível no teclado: volante e pedais com rampa, e um leve controle de estabilidade.
// Os 4 atributos (1–10) do JSON do carro e as medidas reais (dimensions) viram os parâmetros.
import * as THREE from 'three';

const G = 9.81;

export function tuning(stats, dims = {}) {
  const maxSpeed = 36 + stats.speed * 1.5;                 // m/s (≈ 135–185 km/h): carros de rua
  const launch = 4.2 + stats.acceleration * 0.5;           // m/s² na 1ª marcha (0–100 em ~6–9 s)
  const power = launch * 13;                               // "potência" por kg: a aceleração cai com v
  const roll = 0.18;                                       // resistência de rolagem (m/s²)
  const drag = Math.max(1e-4, (power / maxSpeed - roll) / (maxSpeed * maxSpeed));
  const wb = dims.wheelbase || 2.5;
  return {
    maxSpeed, launch, power, roll, drag,
    mu: 1.1 + stats.grip * 0.04,                            // aderência do pneu (esportivo: ~1,3 g)
    steerMax: 0.5 + stats.handling * 0.012,                // ângulo máximo das rodas (rad) parado
    steerRate: 4.2 + stats.handling * 0.2,                 // velocidade do volante no teclado
    brake: 9.2 + stats.grip * 0.18,                        // m/s² (≈ 1 g)
    wb, a: wb * 0.46, b: wb * 0.54,                        // CG mais perto do eixo dianteiro (tração dianteira)
    gears: [0.24, 0.39, 0.54, 0.69, 0.84, 1.0].map(k => k * maxSpeed * 1.03),
    offroad: 0.62,                                         // fração da aderência na grama/terra
  };
}

/** Curva do pneu: força lateral (fração de μ·N) pelo ângulo de deriva. Pico em ~8°, cai pouco depois. */
const tire = (alpha) => Math.sin(1.45 * Math.atan(14 * alpha));

export class CarPhysics {
  constructor(track, stats, dims) {
    this.track = track;
    this.t = tuning(stats, dims);
    this.pos = new THREE.Vector3();
    this.vel = new THREE.Vector3();
    this.heading = 0;
    this.yawRate = 0;
    this.steer = 0;          // -1..1 (volante)
    this.throttle = 0; this.brakePedal = 0;
    this.idx = -1;
    this.lat = 0;
    this.onRoad = true; this.onKerb = false;
    this.forwardSpeed = 0; this.lateralSpeed = 0;
    this.braking = false;
    this.wallHit = 0;
    this.gear = 1; this.rpm = 0.15; this.shiftT = 0;
    this.ax = 0; this.ay = 0;          // acelerações (para câmera, carroceria e som)
    this.slip = 0;                     // quanto os pneus estão escorregando (0..1+)
    this.frontSlip = 0;
  }

  setCar(stats, dims) { this.t = tuning(stats, dims); }

  place(pos, heading) {
    this.pos.copy(pos);
    this.heading = heading;
    this.vel.set(0, 0, 0);
    this.yawRate = 0; this.steer = 0; this.gear = 1; this.ax = this.ay = 0;
    this.idx = this.track.locate(this.pos).idx;
  }

  respawn() {
    const loc = this.track.locate(this.pos, this.idx);
    const t = loc.tangent;
    this.place(loc.point.clone(), Math.atan2(t.x, t.z));
  }

  update(dt, input, others) {
    // 2 subpassos: o pneu é "rígido" e precisa de passo curto para ficar estável
    const h = dt / 2;
    this._step(h, input); this._step(h, input);
    this._contacts(dt, others);
  }

  _step(dt, input) {
    const T = this.t;
    // ---------- pedais e volante (teclado: rampa; controle: analógico)
    const thrT = input.throttle ?? (input.up ? 1 : 0);
    const brkT = input.brake ?? (input.down ? 1 : 0);
    this.throttle += (thrT - this.throttle) * Math.min(1, dt * (thrT > this.throttle ? 7 : 12));
    this.brakePedal += (brkT - this.brakePedal) * Math.min(1, dt * 10);

    const f = new THREE.Vector3(Math.sin(this.heading), 0, Math.cos(this.heading));
    const r = new THREE.Vector3(f.z, 0, -f.x);   // lado esquerdo
    let u = this.vel.dot(f), v = this.vel.dot(r);
    const speed = Math.abs(u);

    if (input.steer != null) {
      this.steer += (input.steer - this.steer) * Math.min(1, dt * 14);
    } else {
      const target = (input.left ? 1 : 0) - (input.right ? 1 : 0);
      // no teclado o volante volta mais rápido do que vira, e vira mais devagar em alta
      const rate = target === 0 ? 6 : T.steerRate / (1 + speed / 60);
      const d = target - this.steer;
      this.steer += Math.sign(d) * Math.min(Math.abs(d), rate * dt * (Math.sign(d) !== Math.sign(this.steer) && this.steer ? 1.8 : 1));
    }
    // ângulo máximo cai com a velocidade (direção progressiva, como nos carros reais)
    const delta = this.steer * T.steerMax / (1 + speed / 6.5);

    // ---------- marcha e rotação (câmbio automático)
    const gears = T.gears;
    this.shiftT = Math.max(0, this.shiftT - dt);
    const reverse = u < -0.5 || (brkT > 0.5 && thrT < 0.1 && speed < 0.6);
    if (!reverse) {
      if (this.gear < 1) this.gear = 1;
      const top = gears[this.gear - 1];
      if (u > top * 0.96 && this.gear < 6) { this.gear++; this.shiftT = 0.16; }
      else if (this.gear > 1 && u < gears[this.gear - 2] * 0.62) { this.gear--; this.shiftT = 0.1; }
    } else this.gear = 0;   // ré
    const low = this.gear >= 1 ? (this.gear === 1 ? 0 : gears[this.gear - 2] * 0.55) : 0;
    const topG = this.gear >= 1 ? gears[this.gear - 1] : 8;
    const rpmT = Math.min(1.04, 0.14 + 0.86 * Math.max(0, (Math.abs(u) - low) / (topG - low)) + (this.gear === 1 ? this.throttle * 0.12 * Math.max(0, 1 - speed / 6) : 0));
    this.rpm += (rpmT - this.rpm) * Math.min(1, dt * 12);

    // ---------- forças longitudinais (por kg)
    const on = this.onRoad ? 1 : T.offroad;
    const mu = T.mu * on;
    let fx = 0;
    this.braking = false;
    if (this.gear >= 1) {
      if (this.shiftT <= 0) {
        // torque: limitado pela tração na saída, depois pela potência; curva cai perto do corte
        const curve = 0.82 + 0.18 * Math.sin(Math.PI * Math.min(1, this.rpm));
        // controle de tração: no limite da curva o acelerador só mantém a velocidade (não sai reto)
        const lat = Math.abs(this.ay) / (mu * G);
        const tc = Math.max(0.05, Math.min(1, (1 - lat) * 3.5)) * (1 - Math.min(0.75, Math.max(0, this.frontSlip - 0.8) * 1.5));
        fx += this.throttle * Math.min(T.launch, T.power / Math.max(speed, 1)) * curve * tc * (this.rpm > 1.02 ? 0.2 : 1);
      }
      if (this.throttle < 0.05) fx -= Math.sign(u) * Math.min(speed * 4, 0.6 + this.gear * 0.05);  // freio-motor
      if (this.brakePedal > 0.02 && u > 0.3) { fx -= this.brakePedal * T.brake * on; this.braking = true; }
      if (thrT > 0.5 && u < -0.3) { fx += T.brake * 0.8; this.braking = true; }
    } else {
      // ré: freio vira acelerador para trás
      if (brkT > 0.1 && u > -7) fx -= brkT * 3.5;
      if (thrT > 0.1) { fx += T.brake * 0.8 * thrT; this.braking = true; }
    }
    if (input.handbrake) { fx -= Math.sign(u) * Math.min(speed * 8, 5); this.braking = true; }
    // arrasto + rolagem; fora da pista, a grama segura bem mais
    fx -= Math.sign(u) * Math.min(speed * 10, T.roll * (this.onRoad ? 1 : 9) + T.drag * u * u);
    // o pneu não transmite mais que μ·g
    fx = THREE.MathUtils.clamp(fx, -mu * G * 1.05, mu * G * 0.95);

    // ---------- forças laterais: modelo de bicicleta
    // transferência de carga: frear pesa a frente (mais direção), acelerar pesa a traseira
    const lt = THREE.MathUtils.clamp(this.ax / G, -1, 1) * 0.28;
    const nF = (T.b / T.wb) * (1 - lt), nR = (T.a / T.wb) * (1 + lt);
    // círculo de atrito: pneu dianteiro tracionando ou freando tem menos força lateral
    const useF = Math.min(0.6, Math.abs(fx) / (mu * G) * (fx > 0 ? 0.45 : 0.4));
    const useR = fx < 0 ? Math.min(0.9, Math.abs(fx) / (mu * G) * 0.45) : 0;
    const hbR = input.handbrake ? 0.32 : 1;
    const muF = mu * Math.sqrt(1 - useF * useF), muR = mu * Math.sqrt(1 - useR * useR) * hbR;

    const w = this.yawRate;
    const blend = THREE.MathUtils.clamp((speed - 1.5) / 4, 0, 1);   // parado: cinemático (sem deriva)
    let dv = 0, dw = 0, aF = 0, aR = 0;
    if (blend > 0) {
      const us = Math.max(speed, 1.5) * (u < 0 ? -1 : 1);
      aF = delta - Math.atan2(v + T.a * w, Math.abs(us)) * Math.sign(us);
      aR = -Math.atan2(v - T.b * w, Math.abs(us)) * Math.sign(us);
      const Ff = muF * G * nF * tire(aF);          // nF + nR = 1: a carga dividida entre os eixos
      const Fr = muR * G * nR * 1.15 * tire(aR);   // traseira um pouco mais firme: carro estável (sai de frente)
      // por kg: lateral e guinada (Iz ≈ m·a·b)
      dv = (Ff * Math.cos(delta) + Fr) - u * w;
      dw = (T.a * Ff * Math.cos(delta) - T.b * Fr) / (T.a * T.b);
    }
    // modelo cinemático para baixa velocidade
    const wKin = u * Math.tan(delta) / T.wb;
    this.yawRate = blend > 0 ? (w + dw * dt) * blend + wKin * (1 - blend) : wKin;
    v = blend > 0 ? (v + dv * dt) * blend : v * Math.exp(-20 * dt);
    // controle de estabilidade leve (ajuda quem joga no teclado; o freio de mão desliga)
    if (!input.handbrake && blend > 0) {
      const beta = Math.atan2(v, Math.max(speed, 1));
      if (Math.abs(beta) > 0.1) { v *= Math.exp(-(Math.abs(beta) - 0.1) * 10 * dt); this.yawRate *= Math.exp(-(Math.abs(beta) - 0.1) * 4 * dt); }
      const wMax = mu * G / Math.max(speed, 4) * 1.2;
      if (Math.abs(this.yawRate) > wMax) this.yawRate += (Math.sign(this.yawRate) * wMax - this.yawRate) * Math.min(1, dt * 3);
    }

    u += fx * dt;
    if (this.gear >= 1 && this.throttle < 0.05 && this.brakePedal < 0.05 && Math.abs(u) < 0.25) u *= Math.exp(-5 * dt);
    this.heading += this.yawRate * dt;

    // acelerações filtradas (carroceria, câmera, transferência de carga)
    this.ax += (fx - this.ax) * Math.min(1, dt * 8);
    this.ay += (u * this.yawRate - this.ay) * Math.min(1, dt * 8);
    this.frontSlip = blend * Math.abs(aF) / 0.133;
    this.slip = blend * Math.max(Math.abs(aF) / 0.13, Math.abs(aR) / 0.11, useF > 0.9 && fx > 0 && speed < 15 ? 1.2 : 0, this.braking && this.brakePedal > 0.9 && speed > 5 ? 0.9 : 0);
    if (!this.onRoad) this.slip *= 0.3;

    f.set(Math.sin(this.heading), 0, Math.cos(this.heading));
    r.set(f.z, 0, -f.x);
    this.vel.copy(f).multiplyScalar(u).addScaledVector(r, v);
    this.pos.addScaledVector(this.vel, dt);
    this.forwardSpeed = u;
    this.lateralSpeed = v;
  }

  _contacts(dt, others) {
    // colisão com outros carros (empurra só o carro local; o outro cliente faz o mesmo)
    for (const o of others) {
      const dx = this.pos.x - o.x, dz = this.pos.z - o.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.01 && d < 2.3) {
        const nx = dx / d, nz = dz / d, push = 2.3 - d;
        this.pos.x += nx * push; this.pos.z += nz * push;
        const into = this.vel.x * nx + this.vel.z * nz;
        if (into < 0) { this.vel.x -= nx * into * 1.3; this.vel.z -= nz * into * 1.3; }
        this.yawRate += (Math.random() - 0.5) * Math.min(1.5, -into * 0.15);
      }
    }

    // limites da pista
    const loc = this.track.locate(this.pos, this.idx);
    this.idx = loc.idx;
    this.lat = loc.lat;
    const a = Math.abs(loc.lat), half = this.track.half;
    this.onRoad = a <= half + 1.4;
    this.onKerb = a > half - 0.6 && a <= half + 1.4;
    const limit = this.track.wallDist - 1.1;
    this.wallHit = Math.max(0, this.wallHit - dt);
    if (a > limit) {
      const s = Math.sign(loc.lat), over = a - limit;
      const nx = loc.normal.x * s, nz = loc.normal.z * s;
      this.pos.x -= nx * over; this.pos.z -= nz * over;
      const out = this.vel.x * nx + this.vel.z * nz;
      if (out > 0) {
        // bate e raspa: perde a componente contra o muro (pouco ricochete) e atrito no resto
        this.vel.x -= nx * out * 1.25; this.vel.z -= nz * out * 1.25;
        this.vel.multiplyScalar(Math.max(0.6, 1 - out * 0.03));
        // o muro endireita o carro na direção dele
        const t = loc.tangent, along = Math.sign(this.vel.x * t.x + this.vel.z * t.z) || 1;
        const wallH = Math.atan2(t.x * along, t.z * along);
        let dh = wallH - this.heading; dh = Math.atan2(Math.sin(dh), Math.cos(dh));
        this.heading += dh * Math.min(1, out * 0.04);
        this.yawRate *= 0.5;
        if (out > 4) this.wallHit = Math.min(0.5, 0.15 + out * 0.02);
      } else {
        this.vel.multiplyScalar(1 - dt * 1.5);   // raspando
      }
      const f = new THREE.Vector3(Math.sin(this.heading), 0, Math.cos(this.heading));
      this.forwardSpeed = this.vel.dot(f);
      this.lateralSpeed = this.vel.dot(new THREE.Vector3(f.z, 0, -f.x));
    }
    this.pos.y = loc.point.y;
  }
}
