// Cena de abertura (login/cadastro): dois carros acelerando ao entardecer num pátio portuário,
// entre pilhas de contêineres, postes e guindastes. O mundo corre na direção da câmera (loop infinito)
// e a câmera troca de plano a cada poucos segundos, como num trailer.
import * as THREE from 'three';
import { buildCar, animateCar, preloadCarModel, carModelReady } from '../car.js';
import { makeSky } from '../look.js';
import { canvasTexture } from '../util.js';

export function startTitleScene(canvas, cars) {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  } catch (e) {
    return null;   // sem WebGL: fica o fundo 2D
  }
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.25));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  const SUN = new THREE.Vector3(-0.45, 0.24, -1).normalize();
  const sky = makeSky('#7d8fb5', SUN);
  scene.add(sky.mesh);
  scene.fog = new THREE.Fog(sky.horizon.clone().lerp(new THREE.Color('#ff9a60'), 0.25), 60, 330);
  scene.add(new THREE.HemisphereLight('#b9cdf2', '#6a5040', 1.7));
  const sun = new THREE.DirectionalLight('#ffc08a', 3.2);
  sun.position.copy(SUN).multiplyScalar(80);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -45, right: 45, top: 45, bottom: -45, near: 1, far: 220 });
  scene.add(sun, sun.target);

  const camera = new THREE.PerspectiveCamera(50, 1, 0.2, 900);

  // ---------- chão, pista e faixas (a textura anda: o mundo "corre")
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(900, 900), new THREE.MeshLambertMaterial({ color: '#77726b' }));
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);
  const roadTex = canvasTexture(256, 512, (c, w, h) => {
    c.fillStyle = '#45474c'; c.fillRect(0, 0, w, h);
    for (let i = 0; i < 2500; i++) { c.fillStyle = `rgba(255,255,255,${Math.random() * 0.05})`; c.fillRect(Math.random() * w, Math.random() * h, 2, 2); }
    c.fillStyle = '#f2f2f2'; c.fillRect(8, 0, 8, h); c.fillRect(w - 16, 0, 8, h);
    c.fillStyle = '#ffc531'; c.fillRect(w / 2 - 4, 0, 8, h * 0.45);
  });
  roadTex.wrapS = roadTex.wrapT = THREE.RepeatWrapping;
  roadTex.repeat.set(1, 30);
  roadTex.anisotropy = 8;
  const road = new THREE.Mesh(new THREE.PlaneGeometry(14, 600), new THREE.MeshLambertMaterial({ map: roadTex }));
  road.rotation.x = -Math.PI / 2;
  road.position.set(0, 0.02, -200);
  road.receiveShadow = true;
  scene.add(road);
  const kerbTex = canvasTexture(64, 128, (c, w, h) => { c.fillStyle = '#d9241b'; c.fillRect(0, 0, w, h / 2); c.fillStyle = '#f4f4f4'; c.fillRect(0, h / 2, w, h / 2); });
  kerbTex.wrapS = kerbTex.wrapT = THREE.RepeatWrapping;
  kerbTex.repeat.set(1, 150);
  for (const x of [-7.6, 7.6]) {
    const k = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 600), new THREE.MeshLambertMaterial({ map: kerbTex }));
    k.rotation.x = -Math.PI / 2;
    k.position.set(x, 0.03, -200);
    scene.add(k);
  }

  // ---------- objetos ao lado da pista (reciclados quando passam da câmera)
  const movers = [];
  const SPAN = 420;
  const COLORS = ['#8c2b1e', '#1e4a80', '#2f6b37', '#b07a1a', '#4a4d55', '#6e1f55', '#1c6b6b', '#c4541a'];
  const contTex = canvasTexture(256, 128, (c, w, h) => {
    c.fillStyle = '#fff'; c.fillRect(0, 0, w, h);
    for (let x = 0; x < w; x += 9) { c.fillStyle = 'rgba(0,0,0,.2)'; c.fillRect(x, 0, 3, h); }
    c.strokeStyle = 'rgba(0,0,0,.35)'; c.lineWidth = 6; c.strokeRect(0, 0, w, h);
  });
  const contG = new THREE.BoxGeometry(2.44, 2.59, 12.2);
  const mats = COLORS.map(c => new THREE.MeshLambertMaterial({ color: c, map: contTex }));
  for (let i = 0; i < 26; i++) {
    const g = new THREE.Group();
    const side = i % 2 ? 1 : -1, h = 1 + (i * 7) % 4;
    for (let s = 0; s < h; s++) for (let col = 0; col < 2; col++) {
      const m = new THREE.Mesh(contG, mats[(i * 3 + s + col * 5) % mats.length]);
      m.position.set(col * 2.6 * side, 1.3 + s * 2.6, 0);
      m.castShadow = s === 0; m.receiveShadow = true;
      g.add(m);
    }
    g.position.set(side * (13 + (i % 3) * 3), 0, -i * (SPAN / 26));
    scene.add(g); movers.push(g);
  }
  // postes com luz
  const poleMat = new THREE.MeshLambertMaterial({ color: '#555a60' });
  const lampMat = new THREE.MeshBasicMaterial({ color: '#ffe2b0' });
  for (let i = 0; i < 16; i++) {
    const g = new THREE.Group(), side = i % 2 ? 1 : -1;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.16, 10, 8), poleMat);
    pole.position.y = 5;
    const arm = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.14, 0.14), poleMat);
    arm.position.set(-side * 1.1, 9.9, 0);
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.18, 0.4), lampMat);
    lamp.position.set(-side * 2.1, 9.8, 0);
    g.add(pole, arm, lamp);
    g.position.set(side * 9.5, 0, -i * (SPAN / 16) - 6);
    scene.add(g); movers.push(g);
  }
  // guindastes no horizonte (silhuetas, não se mexem)
  const craneMat = new THREE.MeshLambertMaterial({ color: '#2a2e36' });
  for (const [x, z, s] of [[-70, -260, 1], [55, -300, 1.2], [140, -230, 0.9], [-150, -320, 1.1]]) {
    const g = new THREE.Group();
    for (const dx of [-6, 6]) for (const dz of [-6, 6]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(1, 34, 1), craneMat);
      leg.position.set(dx, 17, dz); g.add(leg);
    }
    const boom = new THREE.Mesh(new THREE.BoxGeometry(70, 2.4, 2.4), craneMat);
    boom.position.set(8, 36, 0); g.add(boom);
    const cab = new THREE.Mesh(new THREE.BoxGeometry(5, 4, 5), new THREE.MeshLambertMaterial({ color: '#c4541a' }));
    cab.position.set(0, 32, 0); g.add(cab);
    g.position.set(x, 0, z); g.scale.setScalar(s); g.rotation.y = 0.3 * s;
    scene.add(g);
  }

  // ---------- carros
  const racers = cars.slice(0, 2).map((def, i) => {
    const m = buildCar(def);
    // sem a versão simplificada: o carro só aparece quando o modelo completo carregou
    if (!carModelReady(def)) { m.visible = false; preloadCarModel(def).then(() => { m.visible = true; }); }
    m.rotation.y = Math.PI;               // de frente para -z
    m.traverse(o => { if (o.isMesh) o.castShadow = true; });
    m.position.set(i ? 2.6 : -2.6, 0, i ? 4 : 0);
    scene.add(m);
    // faróis: cone de luz falso + spot de verdade só no carro da frente (barato)
    if (i === 0) {
      const spot = new THREE.SpotLight('#fff4dd', 120, 60, 0.45, 0.5);
      spot.position.set(0, 0.8, 1.8);        // frente do carro = +z local
      spot.target.position.set(0, 0, 20);
      m.add(spot, spot.target);
    }
    return { m, base: m.position.clone(), ph: i * 1.7 };
  });

  // ---------- câmera: planos que se alternam
  // teleobjetiva de longe (carros pequenos no quadro, cara de transmissão) e alguns planos abertos
  const SHOTS = [
    (t, c) => ({ pos: new THREE.Vector3(-9 + t * 0.4, 1.4, c.z - 42), look: new THREE.Vector3(0, 0.9, c.z + 1), fov: 17 }),     // frente, teleobjetiva
    (t, c) => ({ pos: new THREE.Vector3(10.8, 1.5, c.z + 7 - t * 1.4), look: new THREE.Vector3(-1, 0.8, c.z), fov: 36 }),    // lateral, entre a pista e os contêineres
    (t, c) => ({ pos: new THREE.Vector3(3, 11, c.z + 30 - t * 0.8), look: new THREE.Vector3(0, 0.6, c.z - 10), fov: 38 }),       // perseguição alta
    (t, c) => ({ pos: new THREE.Vector3(-14, 0.9, c.z - 18 + t * 3.4), look: new THREE.Vector3(0, 0.9, c.z), fov: 30 }),        // passagem rente ao chão
  ];
  let shot = 0, shotT = 0;
  const resize = () => {
    renderer.setSize(innerWidth, innerHeight);
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
  };
  addEventListener('resize', resize);
  resize();

  const clock = new THREE.Clock();
  const SPEED = 34;   // m/s do "mundo"
  let alive = true;
  (function loop() {
    if (!alive) return;
    const dt = Math.min(clock.getDelta(), 0.05), t = clock.elapsedTime;
    roadTex.offset.y += dt * SPEED / 20;
    kerbTex.offset.y += dt * SPEED / 4;
    for (const g of movers) {
      g.position.z += dt * SPEED;
      if (g.position.z > 30) g.position.z -= SPAN;
    }
    for (const r of racers) {
      // os dois disputam: um ganha um pouco, depois o outro
      r.m.position.z = r.base.z + Math.sin(t * 0.45 + r.ph) * 2.2;
      r.m.position.x = r.base.x + Math.sin(t * 0.3 + r.ph * 2) * 0.35;
      animateCar(r.m, { speed: SPEED, steer: Math.cos(t * 0.3 + r.ph * 2) * 0.05, braking: false, roll: Math.sin(t * 0.7 + r.ph) * 0.01 }, dt);
    }
    shotT += dt;
    if (shotT > 5.5) { shotT = 0; shot = (shot + 1) % SHOTS.length; }
    const c = racers[0]?.m.position || new THREE.Vector3();
    const p = SHOTS[shot](shotT, c);
    camera.position.copy(p.pos);
    camera.position.y += Math.sin(t * 13) * 0.015;   // vibração leve
    camera.lookAt(p.look);
    if (camera.fov !== p.fov) { camera.fov = p.fov; camera.updateProjectionMatrix(); }
    sun.target.position.set(0, 0, c.z); sun.position.copy(sun.target.position).addScaledVector(SUN, 80);
    sky.tick(t);
    renderer.render(scene, camera);
    requestAnimationFrame(loop);
  })();
  return { stop() { alive = false; } };
}
