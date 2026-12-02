// Física arcade: divertida e previsível, não simulação.
// Os 4 atributos (1–10) do JSON do carro viram os parâmetros abaixo.
import * as THREE from 'three';

export function tuning(stats) {
  return {
    maxSpeed: 40 + stats.speed * 2.6,            // m/s (≈ 170–240 km/h)
    accel: 8 + stats.acceleration * 1.5,         // m/s²
    turnRate: 1.45 + stats.handling * 0.11,      // rad/s em baixa velocidade
    grip: 3.5 + stats.grip * 0.75,               // quão rápido o deslizamento lateral some
    offroad: 0.45 + stats.grip * 0.03,           // fração da velocidade máxima fora da pista
  };
}

export class CarPhysics {
  constructor(track, stats) {
    this.track = track;
    this.t = tuning(stats);
    this.pos = new THREE.Vector3();
    this.vel = new THREE.Vector3();
    this.heading = 0;
    this.steer = 0;
    this.idx = -1;
    this.lat = 0;
    this.onRoad = true;
    this.forwardSpeed = 0;
    this.lateralSpeed = 0;
    this.braking = false;
    this.wallHit = 0;
  }

  place(pos, heading) {
    this.pos.copy(pos);
    this.heading = heading;
    this.vel.set(0, 0, 0);
    this.steer = 0;
    this.idx = this.track.locate(this.pos).idx;
  }

  respawn() {
    const loc = this.track.locate(this.pos, this.idx);
    const t = loc.tangent;
    this.place(loc.point.clone(), Math.atan2(t.x, t.z));
  }

  update(dt, input, others) {
    const T = this.t;
    const f = new THREE.Vector3(Math.sin(this.heading), 0, Math.cos(this.heading));
    let vF = this.vel.dot(f);

    // direção (mais lenta em alta velocidade; não gira parado)
    const target = (input.left ? 1 : 0) - (input.right ? 1 : 0);
    this.steer += (target - this.steer) * Math.min(1, dt * (target === 0 ? 10 : 6));
    const speedFactor = THREE.MathUtils.clamp(vF / 7, -1, 1);
    const highSpeedDamp = 1 - 0.4 * Math.min(1, Math.abs(vF) / T.maxSpeed);
    const hb = input.handbrake ? 1.35 : 1;
    this.heading += this.steer * T.turnRate * speedFactor * highSpeedDamp * hb * dt;

    // decompõe a velocidade no novo referencial -> surge o deslize lateral
    f.set(Math.sin(this.heading), 0, Math.cos(this.heading));
    const r = new THREE.Vector3(f.z, 0, -f.x);
    vF = this.vel.dot(f);
    let vL = this.vel.dot(r);

    const maxSpeed = T.maxSpeed * (this.onRoad ? 1 : T.offroad);
    this.braking = false;
    if (input.up && vF >= -0.5) {
      const k = 1 - Math.min(1, (vF / maxSpeed) ** 2);   // acelera menos perto da máxima
      vF += T.accel * k * dt;
    } else if (input.down) {
      if (vF > 0.5) { vF -= 32 * dt; this.braking = true; }
      else vF = Math.max(vF - T.accel * 0.6 * dt, -14);
    } else if (input.up && vF < -0.5) {
      vF += 32 * dt; this.braking = true;
    } else {
      vF -= Math.sign(vF) * Math.min(Math.abs(vF), (2.5 + 0.0015 * vF * vF) * dt);
    }
    if (!this.onRoad) vF -= Math.sign(vF) * Math.min(Math.abs(vF), (vF > maxSpeed ? 25 : 4) * dt);
    if (input.handbrake) {
      vF -= Math.sign(vF) * Math.min(Math.abs(vF), 9 * dt);
      this.braking = true;
    }

    const grip = T.grip * (input.handbrake ? 0.22 : 1) * (this.onRoad ? 1 : 0.7);
    vL *= Math.exp(-grip * dt);

    this.vel.copy(f).multiplyScalar(vF).addScaledVector(r, vL);
    this.pos.addScaledVector(this.vel, dt);
    this.forwardSpeed = vF;
    this.lateralSpeed = vL;

    // colisão com outros carros (empurra só o carro local; o outro cliente faz o mesmo)
    for (const o of others) {
      const dx = this.pos.x - o.x, dz = this.pos.z - o.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.01 && d < 2.3) {
        const nx = dx / d, nz = dz / d, push = 2.3 - d;
        this.pos.x += nx * push; this.pos.z += nz * push;
        const into = this.vel.x * nx + this.vel.z * nz;
        if (into < 0) { this.vel.x -= nx * into * 1.3; this.vel.z -= nz * into * 1.3; }
      }
    }

    // limites da pista
    const loc = this.track.locate(this.pos, this.idx);
    this.idx = loc.idx;
    this.lat = loc.lat;
    this.onRoad = Math.abs(loc.lat) <= this.track.half + 1.4;
    const limit = this.track.wallDist - 1.1;
    this.wallHit = Math.max(0, this.wallHit - dt);
    if (Math.abs(loc.lat) > limit) {
      const s = Math.sign(loc.lat), over = Math.abs(loc.lat) - limit;
      this.pos.x -= loc.normal.x * s * over;
      this.pos.z -= loc.normal.z * s * over;
      const out = (this.vel.x * loc.normal.x + this.vel.z * loc.normal.z) * s;
      if (out > 0) {
        this.vel.x -= loc.normal.x * s * out * 1.4;
        this.vel.z -= loc.normal.z * s * out * 1.4;
        this.vel.multiplyScalar(0.92);
        if (out > 5) this.wallHit = 0.3;
      }
    }
    this.pos.y = loc.point.y;
  }
}
