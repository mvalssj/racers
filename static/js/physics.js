// Física "arcade com cara de real": o volante comanda direto o giro do carro (resposta imediata,
// aderência generosa, sem o carro sair de frente), e a velocidade acompanha a direção com um
// pequeno atraso, que vira derrapagem controlada no freio de mão. Marchas, freio, peso na
// carroceria, som e marcas de pneu continuam realistas.
// Os 4 atributos (1–10) do JSON do carro e as medidas reais (dimensions) viram os parâmetros.
import * as THREE from 'three';

// vetores de rascunho reaproveitados (a física roda 120×/s: nada de alocar por passo)
const _F = new THREE.Vector3(), _R = new THREE.Vector3();

const G = 9.81;

export function tuning(stats, dims = {}, engine = {}) {
  const electric = engine.type === 'electric';
  const maxSpeed = 36 + stats.speed * 1.5;                 // m/s (≈ 135–185 km/h): carros de rua
  const launch = 4.2 + stats.acceleration * 0.5;           // m/s² na 1ª marcha (0–100 em ~6–9 s)
  const power = launch * 13;                               // "potência" por kg: a aceleração cai com v
  const roll = 0.18;                                       // resistência de rolagem (m/s²)
  const drag = Math.max(1e-4, (power / maxSpeed - roll) / (maxSpeed * maxSpeed));
  const wb = dims.wheelbase || 2.5;
  return {
    maxSpeed, launch, power, roll, drag,
    mu: 1.1 + stats.grip * 0.04,                            // aderência longitudinal (freio/arrancada)
    latG: 13 + stats.grip * 0.9 + stats.handling * 0.5,    // curva máxima (m/s²): ~2,2 g, generoso de propósito
    rMin: 4.6,                                             // raio mínimo de giro (m), como manobra real
    turnMax: 1.9 + stats.handling * 0.07,                  // giro máximo do carro (rad/s) em baixa
    hold: 7 + stats.grip * 0.45,                           // quão rápido a derrapagem some (pneu "gruda")
    steerRate: 7 + stats.handling * 0.3,                   // velocidade do volante no teclado
    brake: 9.2 + stats.grip * 0.18,                        // m/s² (≈ 1 g)
    wb, a: wb * 0.46, b: wb * 0.54,                        // CG mais perto do eixo dianteiro (tração dianteira)
    // elétrico: redução única (sem trocas), torque cheio desde zero e regeneração ao aliviar
    electric,
    gears: (electric ? [1.0] : [0.24, 0.39, 0.54, 0.69, 0.84, 1.0]).map(k => k * maxSpeed * 1.03),
    offroad: 0.62,                                         // fração da aderência na grama/terra
  };
}

/** Massa estimada pelo tamanho (kg): Smart ~900, hatch ~1.300, caminhão-trator ~9.000. */
export function carMass(dims = {}) {
  const v = (dims.length || 4) * (dims.width || 1.75) * (dims.height || 1.5);
  return Math.min(12000, Math.max(700, 140 * v));
}

/** Quanto o carro passa do raio de colisão padrão (carros longos: picape, caminhão). */
export function carReach(dims = {}) { return Math.max(0, ((dims.length || 4) - 4.2) * 0.4); }

export class CarPhysics {
  constructor(track, stats, dims, engine) {
    this.track = track;
    this.grip = 1;            // < 1 com pista molhada (clima): menos aderência para frear e para curvar
    this.t = tuning(stats, dims, engine);
    this.mass = carMass(dims);
    this.r = carReach(dims);
    this.touchedWall = false;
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
  }

  setCar(stats, dims, engine) { this.t = tuning(stats, dims, engine); this.mass = carMass(dims); this.r = carReach(dims); }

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
    this._step(dt, input);
    this._contacts(dt, others);
  }

  _step(dt, input) {
    const T = this.t;
    // ---------- pedais e volante (teclado: rampa; controle: analógico)
    const thrT = input.throttle ?? (input.up ? 1 : 0);
    const brkT = input.brake ?? (input.down ? 1 : 0);
    this.throttle += (thrT - this.throttle) * Math.min(1, dt * (thrT > this.throttle ? 7 : 12));
    this.brakePedal += (brkT - this.brakePedal) * Math.min(1, dt * 10);

    const f = _F.set(Math.sin(this.heading), 0, Math.cos(this.heading));
    const r = _R.set(f.z, 0, -f.x);   // lado esquerdo
    let u = this.vel.dot(f), v = this.vel.dot(r);
    const speed = Math.abs(u);

    if (input.steer != null) {
      this.steer += (input.steer - this.steer) * Math.min(1, dt * 14);
    } else {
      const target = (input.left ? 1 : 0) - (input.right ? 1 : 0);
      // teclado: volante rápido, mas com rampa (toque curto = correção pequena)
      const d = target - this.steer;
      const rate = target === 0 ? 9 : T.steerRate * (Math.sign(d) !== Math.sign(this.steer) && this.steer ? 1.6 : 1);
      this.steer += Math.sign(d) * Math.min(Math.abs(d), rate * dt);
    }

    // ---------- marcha e rotação (câmbio automático)
    const gears = T.gears;
    this.shiftT = Math.max(0, this.shiftT - dt);
    const reverse = u < -0.5 || (brkT > 0.5 && thrT < 0.1 && speed < 0.6);
    if (!reverse) {
      if (this.gear < 1) this.gear = 1;
      const top = gears[this.gear - 1];
      if (u > top * 0.96 && this.gear < gears.length) { this.gear++; this.shiftT = 0.16; }
      else if (this.gear > 1 && u < gears[this.gear - 2] * 0.62) { this.gear--; this.shiftT = 0.1; }
    } else this.gear = 0;   // ré
    const low = this.gear >= 1 ? (this.gear === 1 ? 0 : gears[this.gear - 2] * 0.55) : 0;
    const topG = this.gear >= 1 ? gears[this.gear - 1] : 8;
    const rpmT = Math.min(1.04, 0.14 + 0.86 * Math.max(0, (Math.abs(u) - low) / (topG - low)) + (this.gear === 1 ? this.throttle * 0.12 * Math.max(0, 1 - speed / 6) : 0));
    this.rpm += ((T.electric ? Math.min(1.02, Math.abs(u) / gears[0]) : rpmT) - this.rpm) * Math.min(1, dt * 12);

    // ---------- forças longitudinais (por kg)
    const on = this.onRoad ? 1 : T.offroad;
    const mu = T.mu * on * this.grip;
    let fx = 0;
    this.braking = false;
    if (this.gear >= 1) {
      if (this.shiftT <= 0) {
        // torque: limitado pela tração na saída, depois pela potência; curva cai perto do corte
        const curve = T.electric ? 1 : 0.82 + 0.18 * Math.sin(Math.PI * Math.min(1, this.rpm));
        // boost: largada perfeita / ajuda a quem está atrás; spin: patinou na largada (queimou o verde)
        const boost = (input.boost || 1) * (1 - 0.65 * (input.spin || 0));
        fx += this.throttle * Math.min(T.launch * boost, T.power * boost / Math.max(speed, 1)) * curve * (this.rpm > 1.02 ? 0.2 : 1);
      }
      if (this.throttle < 0.05) fx -= Math.sign(u) * Math.min(speed * 4, T.electric ? 1.1 : 0.6 + this.gear * 0.05);  // freio-motor / regeneração
      if (this.brakePedal > 0.02 && u > 0.3) { fx -= this.brakePedal * T.brake * on; this.braking = true; }
      if (thrT > 0.5 && u < -0.3) { fx += T.brake * 0.8; this.braking = true; }
    } else {
      // ré: freio vira acelerador para trás
      if (brkT > 0.1 && u > -7) fx -= brkT * 3.5;
      if (thrT > 0.1) { fx += T.brake * 0.8 * thrT; this.braking = true; }
    }
    if (input.handbrake) { fx -= Math.sign(u) * Math.min(speed * 8, 5); this.braking = true; }
    // arrasto + rolagem; fora da pista, a grama segura bem mais
    // vácuo (draft 0..1): atrás de outro carro o ar já vem "aberto", o arrasto cai até 45%
    fx -= Math.sign(u) * Math.min(speed * 10, T.roll * (this.onRoad ? 1 : 9) + T.drag * (1 - 0.45 * (input.draft || 0)) * u * u);
    // o pneu não transmite mais que μ·g
    fx = THREE.MathUtils.clamp(fx, -mu * G * 1.05, mu * G * 0.95);

    // ---------- curva (arcade): o volante pede um giro; a aderência limita a força lateral
    // giro "cinemático" do carro de rua em baixa, limitado pela curva máxima em alta
    const latG = T.latG * this.grip * (this.onRoad ? 1 : 0.6) * (input.handbrake ? 1.35 : 1) * (this.braking && !input.handbrake ? 1.08 : 1);
    const wCap = Math.min(T.turnMax, speed / T.rMin * (input.handbrake ? 1.5 : 1), latG / Math.max(speed, 1));
    const dir = u < -0.3 ? -1 : 1;
    const wTarget = this.steer * wCap * dir * (input.handbrake ? 1.4 : 1);
    // resposta rápida, mas não instantânea (o carro tem massa)
    this.yawRate += (wTarget - this.yawRate) * Math.min(1, dt * (input.handbrake ? 6 : 11));
    // o carro gira primeiro; a velocidade fica para trás e aparece como deslize lateral
    this.heading += this.yawRate * dt;
    f.set(Math.sin(this.heading), 0, Math.cos(this.heading));
    r.set(f.z, 0, -f.x);
    u = this.vel.dot(f); v = this.vel.dot(r);

    // derrapagem: a velocidade lateral some com a aderência; no freio de mão a traseira solta
    const hold = T.hold * (this.onRoad ? 1 : 0.55) * (input.handbrake ? 0.16 : 1) * (this.throttle > 0.5 && speed < 12 ? 0.85 : 1);
    // gira o vetor velocidade na direção do carro (mantém o módulo; o deslize "come" um pouco)
    if (u > 0.5) {
      const mag = Math.hypot(u, v), beta = Math.atan2(v, u);
      const nb = beta * Math.exp(-hold * dt);
      const m2 = mag * (1 - Math.abs(beta - nb) * (input.handbrake ? 0.35 : 0.12));
      u = m2 * Math.cos(nb); v = m2 * Math.sin(nb);
    } else v *= Math.exp(-hold * 2 * dt);
    if (speed < 1) v *= Math.exp(-20 * dt);

    u += fx * dt;
    if (this.gear >= 1 && this.throttle < 0.05 && this.brakePedal < 0.05 && Math.abs(u) < 0.25) u *= Math.exp(-5 * dt);

    // acelerações filtradas (carroceria, câmera)
    this.ax += (fx - this.ax) * Math.min(1, dt * 8);
    this.ay += (u * this.yawRate - this.ay) * Math.min(1, dt * 8);
    // chiado/marca de pneu: de lado (derrapando), curva no limite, arrancada ou frenagem forte
    this.slip = Math.max(Math.abs(v) / 2.2, Math.abs(this.ay) / T.latG * 1.05,
      this.throttle > 0.9 && this.gear === 1 && speed < 8 ? 1.2 : 0, this.braking && this.brakePedal > 0.9 && speed > 5 ? 0.9 : 0);
    if (!this.onRoad) this.slip *= 0.3;

    this.vel.copy(f).multiplyScalar(u).addScaledVector(r, v);
    this.pos.addScaledVector(this.vel, dt);
    this.forwardSpeed = u;
    this.lateralSpeed = v;
  }

  _contacts(dt, others) {
    // colisão com outros carros (empurra só o carro local; o outro cliente faz o mesmo).
    // Pelo peso: o mais leve é jogado longe, o pesado quase não sente (Scania x Smart).
    for (const o of others) {
      const dx = this.pos.x - o.x, dz = this.pos.z - o.z;
      const d = Math.hypot(dx, dz), reach = 2.3 + (o.r || 0) + this.r;
      if (d > 0.01 && d < reach) {
        const k = Math.min(1.85, Math.max(0.15, 2 * (o.m || this.mass) / (this.mass + (o.m || this.mass))));
        const nx = dx / d, nz = dz / d, push = (reach - d) * Math.min(1, k);
        this.pos.x += nx * push; this.pos.z += nz * push;
        const into = this.vel.x * nx + this.vel.z * nz;
        if (into < 0) { this.vel.x -= nx * into * 1.3 * k; this.vel.z -= nz * into * 1.3 * k; }
        this.yawRate += (Math.random() - 0.5) * Math.min(1.5, -into * 0.15 * k);
        this.bumped = Math.max(this.bumped || 0, -into * k);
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
      this.touchedWall = true;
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
      const f = _F.set(Math.sin(this.heading), 0, Math.cos(this.heading));
      this.forwardSpeed = this.vel.dot(f);
      this.lateralSpeed = this.vel.dot(_R.set(f.z, 0, -f.x));
    }
    this.pos.y = loc.point.y;
  }
}
