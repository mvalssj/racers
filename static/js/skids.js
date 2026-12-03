// Marcas de pneu no asfalto: faixas escuras deixadas pelas rodas traseiras quando o carro escorrega.
// Um único InstancedMesh com buffer circular (as marcas mais antigas somem primeiro).
import * as THREE from 'three';

const MAX = 3000;

export class Skids {
  constructor(scene) {
    const geo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      color: 0x111111, transparent: true, opacity: 0.55, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, MAX);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    scene.add(this.mesh);
    this.i = 0;
    this.last = [null, null];
    this.m = new THREE.Matrix4(); this.q = new THREE.Quaternion(); this.s = new THREE.Vector3(); this.p = new THREE.Vector3();
    this.up = new THREE.Vector3(0, 1, 0);
  }

  /** Chamar a cada quadro com o estado do carro local. */
  update(phys, dims) {
    const on = phys.slip > 1.15 && phys.onRoad && Math.abs(phys.forwardSpeed) > 3;
    const h = phys.heading, fx = Math.sin(h), fz = Math.cos(h);
    const back = (dims.wheelbase || 2.5) * 0.5, half = (dims.width || 1.75) * 0.42;
    [-1, 1].forEach((side, k) => {
      if (!on) { this.last[k] = null; return; }
      const x = phys.pos.x - fx * back + fz * half * side, z = phys.pos.z - fz * back - fx * half * side;
      const prev = this.last[k];
      if (!prev) { this.last[k] = [x, z]; return; }
      const dx = x - prev[0], dz = z - prev[1], len = Math.hypot(dx, dz);
      if (len < 0.35) return;
      this.p.set((x + prev[0]) / 2, phys.pos.y + 0.03, (z + prev[1]) / 2);
      this.q.setFromAxisAngle(this.up, Math.atan2(dx, dz));
      this.s.set(0.2, 1, len + 0.05);
      this.mesh.setMatrixAt(this.i, this.m.compose(this.p, this.q, this.s));
      this.i = (this.i + 1) % MAX;
      this.mesh.count = Math.min(MAX, this.mesh.count + 1);
      this.mesh.instanceMatrix.needsUpdate = true;
      this.last[k] = [x, z];
    });
  }
}
