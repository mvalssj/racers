// Showroom 3D do lobby: o carro escolhido gira num pedestal iluminado. Arraste para girar.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { buildCar } from '../car.js';
import { canvasTexture } from '../util.js';

export class Showroom {
  constructor(canvas) {
    this.canvas = canvas;
    try {
      this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
    } catch (e) {
      console.warn('[racers] WebGL indisponível no showroom', e);
      return;
    }
    const r = this.renderer;
    r.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.toneMapping = THREE.ACESFilmicToneMapping;

    const scene = this.scene = new THREE.Scene();
    scene.background = new THREE.Color('#07080c');
    scene.fog = new THREE.Fog('#07080c', 14, 40);
    scene.environment = new THREE.PMREMGenerator(r).fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.7;

    this.camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);
    this.camera.position.set(7.2, 2.4, 8.4);
    this.camera.lookAt(0, 0.7, 0);

    // piso com brilho no centro
    const floorTex = canvasTexture(512, 512, (c, w, h) => {
      const g = c.createRadialGradient(w / 2, h / 2, 10, w / 2, h / 2, w / 2);
      g.addColorStop(0, '#2b1810'); g.addColorStop(0.35, '#120d0c'); g.addColorStop(1, '#07080c');
      c.fillStyle = g; c.fillRect(0, 0, w, h);
      c.strokeStyle = 'rgba(255,255,255,.04)';
      for (let i = 0; i <= w; i += 32) { c.beginPath(); c.moveTo(i, 0); c.lineTo(i, h); c.moveTo(0, i); c.lineTo(w, i); c.stroke(); }
    });
    const floor = new THREE.Mesh(new THREE.CircleGeometry(40, 64), new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.6, metalness: 0.2 }));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);

    // pedestal giratório com anel de luz
    this.turntable = new THREE.Group();
    const disk = new THREE.Mesh(new THREE.CylinderGeometry(3.3, 3.4, 0.14, 64),
      new THREE.MeshStandardMaterial({ color: '#1a1c22', roughness: 0.35, metalness: 0.8 }));
    disk.position.y = 0.07;
    disk.receiveShadow = true;
    const ring = new THREE.Mesh(new THREE.TorusGeometry(3.36, 0.035, 8, 96), new THREE.MeshBasicMaterial({ color: '#ff5a1f' }));
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.14;
    this.turntable.add(disk, ring);
    scene.add(this.turntable);

    scene.add(new THREE.HemisphereLight('#cfe2ff', '#20140f', 0.6));
    const key = new THREE.SpotLight('#ffffff', 220, 30, 0.55, 0.6);
    key.position.set(4, 9, 5);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    scene.add(key);
    const rim = new THREE.SpotLight('#ff7a3d', 160, 30, 0.6, 0.8);
    rim.position.set(-6, 4, -5);
    scene.add(rim);

    this.car = null;
    this.spin = 0;
    this.drag = null;
    this.offsetX = 0.22;   // empurra o carro para a direita (o menu fica à esquerda)
    canvas.addEventListener('pointerdown', (e) => { this.drag = e.clientX; });
    addEventListener('pointerup', () => { this.drag = null; });
    addEventListener('pointermove', (e) => {
      if (this.drag == null) return;
      this.turntable.rotation.y += (e.clientX - this.drag) * 0.01;
      this.drag = e.clientX;
    });
    addEventListener('resize', () => this.resize());
    this.resize();
    this.clock = new THREE.Clock();
    this.loop = this.loop.bind(this);
    requestAnimationFrame(this.loop);
  }

  resize() {
    if (!this.renderer) return;
    const w = innerWidth, h = innerHeight;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.setViewOffset(w, h, -w * this.offsetX, 0, w, h);
    this.camera.updateProjectionMatrix();
  }

  setOffset(x) { this.offsetX = x; this.resize(); }

  setCarVisible(v) { if (this.turntable) this.turntable.visible = v; }

  show(def) {
    if (!this.renderer) return;
    if (this.car) this.turntable.remove(this.car);
    const car = buildCar(def);
    car.position.y = 0.14;
    car.traverse(o => { if (o.isMesh) o.castShadow = true; });
    car.userData.appear = 0;
    this.car = car;
    this.turntable.add(car);
  }

  loop() {
    const dt = Math.min(this.clock.getDelta(), 0.05);
    if (this.drag == null) this.turntable.rotation.y += dt * 0.35;
    if (this.car && this.car.userData.appear < 1) {
      // entrada do carro: cai suavemente no pedestal
      const a = this.car.userData.appear = Math.min(1, this.car.userData.appear + dt * 2.5);
      const e = 1 - Math.pow(1 - a, 3);
      this.car.position.y = 0.14 + (1 - e) * 1.2;
      this.car.scale.setScalar(0.85 + 0.15 * e);
    }
    this.renderer.render(this.scene, this.camera);
    requestAnimationFrame(this.loop);
  }
}
