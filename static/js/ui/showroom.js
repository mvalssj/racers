// Showroom 3D do lobby: o carro do jogador (com pintura, número e placa) num galpão escuro, piso que reflete
// de verdade (espelho em meia resolução), faixas de LED, silhuetas de contêineres e câmera de cinema
// que respira devagar. Arraste para girar o carro.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { buildCar, preloadCarModel, carModelReady } from '../car.js';
import { canvasTexture } from '../util.js';

// piso espelhado: a cena vista por uma câmera refletida abaixo do chão, projetada no piso
const FLOOR_VS = /* glsl */`
uniform mat4 texMat;
varying vec4 vProj;
varying vec2 vXZ;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vProj = texMat * wp;
  vXZ = wp.xz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;
const FLOOR_FS = /* glsl */`
uniform sampler2D tRefl;
uniform vec3 base, glow;
varying vec4 vProj;
varying vec2 vXZ;
void main() {
  float r = length(vXZ);
  vec3 refl = texture2DProj(tRefl, vProj).rgb;
  // linhas do piso (placas de concreto polido) e brilho laranja embaixo do carro
  vec2 g = abs(fract(vXZ / 3.0) - 0.5);
  float line = smoothstep(0.485, 0.5, max(g.x, g.y)) * 0.05;
  float fade = exp(-r * 0.075);
  vec3 col = base + glow * exp(-r * 0.55) * 0.55 + line;
  col += refl * (0.42 * fade + 0.06);
  col *= mix(0.35, 1.0, exp(-r * 0.04));
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export class Showroom {
  constructor(canvas) {
    this.canvas = canvas;
    try {
      this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
    } catch (e) {
      console.warn('[racers] WebGL indisponível no showroom', e);
      return;
    }
    const r = this.renderer;
    r.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.1;

    const scene = this.scene = new THREE.Scene();
    scene.background = new THREE.Color('#06070a');
    scene.fog = new THREE.Fog('#06070a', 18, 55);
    scene.environment = new THREE.PMREMGenerator(r).fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.75;

    this.camera = new THREE.PerspectiveCamera(30, 1, 0.1, 120);
    this.mirrorCam = new THREE.PerspectiveCamera();

    // ---------- piso espelhado
    this.rt = new THREE.WebGLRenderTarget(512, 512, { samples: 0 });
    this.texMat = new THREE.Matrix4();
    const floorMat = new THREE.ShaderMaterial({
      vertexShader: FLOOR_VS, fragmentShader: FLOOR_FS,
      uniforms: { tRefl: { value: this.rt.texture }, texMat: { value: this.texMat },
                  base: { value: new THREE.Color('#0b0c10') }, glow: { value: new THREE.Color('#ff5a1f') } },
    });
    this.floor = new THREE.Mesh(new THREE.CircleGeometry(60, 64), floorMat);
    this.floor.rotation.x = -Math.PI / 2;
    scene.add(this.floor);
    // sombra do carro (o piso de shader não recebe sombra: uma camada só para ela)
    const shadowCatcher = new THREE.Mesh(new THREE.CircleGeometry(8, 48), new THREE.ShadowMaterial({ opacity: 0.55 }));
    shadowCatcher.rotation.x = -Math.PI / 2;
    shadowCatcher.position.y = 0.002;
    shadowCatcher.receiveShadow = true;
    scene.add(shadowCatcher);

    // ---------- pedestal giratório com anel de luz
    this.turntable = new THREE.Group();
    const disk = new THREE.Mesh(new THREE.CylinderGeometry(3.3, 3.4, 0.12, 64),
      new THREE.MeshStandardMaterial({ color: '#15171c', roughness: 0.3, metalness: 0.85 }));
    disk.position.y = 0.06;
    disk.receiveShadow = true;
    const ring = new THREE.Mesh(new THREE.TorusGeometry(3.36, 0.035, 8, 96), new THREE.MeshBasicMaterial({ color: '#ff5a1f' }));
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.12;
    this.ring = ring;
    this.turntable.add(disk, ring);
    scene.add(this.turntable);

    // ---------- galpão: arco de LEDs verticais atrás do carro, faixas no teto e contêineres no escuro
    const led = new THREE.MeshBasicMaterial({ color: '#ffffff' }), ledO = new THREE.MeshBasicMaterial({ color: '#ff6a2a' });
    const stripG = new THREE.BoxGeometry(0.07, 3.2, 0.07);
    for (let i = 0; i < 15; i++) {
      const a = -1.25 + i * (2.5 / 14) + Math.PI;   // atrás do carro (a câmera fica em +z)
      const m = new THREE.Mesh(stripG, i % 4 === 0 ? ledO : led);
      m.position.set(Math.sin(a) * 26, 4.2, Math.cos(a) * 26);
      scene.add(m);
    }
    const ceilG = new THREE.BoxGeometry(14, 0.08, 0.5);
    for (let i = 0; i < 3; i++) {
      const m = new THREE.Mesh(ceilG, led);
      m.position.set(0, 9, -4 + i * 4);
      scene.add(m);
    }
    const COLORS = ['#3d1a14', '#14243d', '#1b3320', '#3d3214', '#1f2126', '#33142b'];   // escuros: silhuetas no fundo
    const contG = new THREE.BoxGeometry(6.06, 2.59, 2.44);
    const contTex = canvasTexture(256, 128, (c, w, h) => {
      c.fillStyle = '#fff'; c.fillRect(0, 0, w, h);
      for (let x = 0; x < w; x += 9) { c.fillStyle = 'rgba(0,0,0,.18)'; c.fillRect(x, 0, 3, h); }
      c.strokeStyle = 'rgba(0,0,0,.35)'; c.lineWidth = 6; c.strokeRect(0, 0, w, h);
    });
    let k = 0;
    for (const [x, z, rot, stack] of [[-20, -30, 0.3, 3], [-11, -36, 0.1, 2], [12, -35, -0.2, 3], [22, -26, -0.6, 2], [-28, -16, 1.2, 2], [29, -12, -1.3, 1]]) {
      for (let s = 0; s < stack; s++) {
        const m = new THREE.Mesh(contG, new THREE.MeshStandardMaterial({ color: COLORS[k++ % COLORS.length], map: contTex, roughness: 0.7, metalness: 0.3 }));
        m.position.set(x, 1.3 + s * 2.6, z);
        m.rotation.y = rot + (s % 2) * 0.05;
        scene.add(m);
      }
    }

    // ---------- luzes de estúdio
    scene.add(new THREE.HemisphereLight('#cfe2ff', '#20140f', 0.55));
    const key = new THREE.SpotLight('#ffffff', 260, 34, 0.5, 0.6);
    key.position.set(4, 10, 5);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.bias = -0.0004;
    scene.add(key);
    const rim = new THREE.SpotLight('#ff7a3d', 220, 34, 0.6, 0.8);
    rim.position.set(-7, 4, -6);
    scene.add(rim);
    const rim2 = new THREE.SpotLight('#7ab8ff', 120, 30, 0.6, 0.8);
    rim2.position.set(8, 3, -5);
    scene.add(rim2);

    this.car = null;
    this.drag = null;
    this.offsetX = 0.22;   // empurra o carro para a direita (o menu fica à esquerda)
    this.t = 0;
    this.introT = 1;       // 0 → 1: aproximação inicial da câmera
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
    const pr = this.renderer.getPixelRatio();
    this.rt.setSize(Math.round(w * pr * 0.75), Math.round(h * pr * 0.75));
  }

  setOffset(x) {
    if (!this.renderer) return;
    this.offsetTarget = x;
  }

  setCarVisible(v) {
    if (this.turntable) this.turntable.visible = v;
    this.carHidden = !v;
    if (this.spinEl) this.spinEl.style.display = v && this.spinOn ? '' : 'none';
  }

  /** Indicador de carregamento sobre o pedestal (acompanha o deslocamento lateral da câmera). */
  loading(on) {
    this.spinOn = on;
    if (!this.spinEl) {
      this.spinEl = document.createElement('div');
      this.spinEl.className = 'sr-loading';
      this.spinEl.innerHTML = '<i></i><span>Carregando carro…</span>';
      document.body.appendChild(this.spinEl);
    }
    this.spinEl.style.left = (50 + this.offsetX * 100) + '%';
    this.spinEl.style.display = on && !this.carHidden ? '' : 'none';
  }

  /** Câmera chega de longe e alto (entrada do lobby). */
  intro() { this.introT = 0; }

  /** Mostra o carro. look = { paint, number, plate } do perfil; keep = não refaz a animação de entrada. */
  async show(def, look = {}, keep = false) {
    if (!this.renderer) return;
    const token = this.showToken = (this.showToken || 0) + 1;
    if (!carModelReady(def)) {
      // o modelo completo ainda não chegou: tira o carro anterior e mostra o "carregando" no pedestal,
      // em vez da versão simplificada (o indicador só aparece se demorar mais que um instante)
      if (this.car) { this.turntable.remove(this.car); this.car = null; }
      const spin = setTimeout(() => token === this.showToken && this.loading(true), 120);
      await preloadCarModel(def);
      clearTimeout(spin);
      if (token !== this.showToken) return;      // trocou de carro de novo enquanto carregava
      this.loading(false);
      keep = false;                              // o carro novo entra com a animação de chegada
    }
    if (this.car) this.turntable.remove(this.car);
    const car = buildCar(def, { paint: look.paint, number: look.number, plate: look.plate });
    car.position.y = 0.12;
    car.traverse(o => { if (o.isMesh) o.castShadow = true; });
    car.userData.appear = keep ? 1 : 0;
    this.car = car;
    this.turntable.add(car);
  }

  renderMirror() {
    // câmera refletida no plano y = 0
    const cam = this.camera, m = this.mirrorCam;
    m.position.set(cam.position.x, -cam.position.y, cam.position.z);
    m.up.set(0, -1, 0);
    m.lookAt(this._look.x, -this._look.y, this._look.z);
    m.projectionMatrix.copy(cam.projectionMatrix);
    m.updateMatrixWorld();
    this.texMat.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    this.texMat.multiply(m.projectionMatrix).multiply(m.matrixWorldInverse);
    this.floor.visible = false;
    const fog = this.scene.fog;
    this.renderer.setRenderTarget(this.rt);
    this.renderer.clear();
    this.renderer.render(this.scene, m);
    this.renderer.setRenderTarget(null);
    this.floor.visible = true;
    this.scene.fog = fog;
  }

  loop() {
    const dt = Math.min(this.clock.getDelta(), 0.05);
    this.t += dt;
    if (this.drag == null) this.turntable.rotation.y += dt * 0.28;
    if (this.car && this.car.userData.appear < 1) {
      // entrada do carro: cai suavemente no pedestal
      const a = this.car.userData.appear = Math.min(1, this.car.userData.appear + dt * 2.5);
      const e = 1 - Math.pow(1 - a, 3);
      this.car.position.y = 0.12 + (1 - e) * 1.2;
      this.car.scale.setScalar(0.85 + 0.15 * e);
    }
    // deslocamento lateral suave entre telas
    if (this.offsetTarget != null && Math.abs(this.offsetTarget - this.offsetX) > 1e-4) {
      this.offsetX += (this.offsetTarget - this.offsetX) * Math.min(1, dt * 5);
      this.resize();
      if (this.spinOn) this.spinEl.style.left = (50 + this.offsetX * 100) + '%';
    }
    // câmera de cinema: aproximação inicial + respiração lenta
    this.introT = Math.min(1, this.introT + dt / 2.2);
    const e = 1 - Math.pow(1 - this.introT, 3);
    const ang = 0.7 + Math.sin(this.t * 0.11) * 0.22 + (1 - e) * 0.9;
    const dist = 15.5 + (1 - e) * 14, hgt = 2.9 + Math.sin(this.t * 0.17) * 0.35 + (1 - e) * 6;
    this.camera.position.set(Math.sin(ang) * dist, hgt, Math.cos(ang) * dist);
    this._look = new THREE.Vector3(0, 0.75, 0);
    this.camera.lookAt(this._look);
    this.ring.material.color.setHSL(0.045, 1, 0.5 + Math.sin(this.t * 2) * 0.06);
    this.renderMirror();
    this.renderer.render(this.scene, this.camera);
    requestAnimationFrame(this.loop);
  }
}
