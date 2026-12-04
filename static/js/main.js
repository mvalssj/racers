import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Track } from './track.js';
import { loadLandcover } from './landcover.js';
import { buildCar, animateCar, nameTag } from './car.js';
import { CarPhysics } from './physics.js';
import { Skids } from './skids.js';
import { Hud, escapeHtml } from './hud.js';
import { Engine } from './audio.js';
import { formatTime, angleLerp } from './util.js';
import { makeSky } from './look.js';

const R = window.RACE;
const DEBUG_CAM = new URLSearchParams(location.search).get('cam');   // top | iso
const $ = (id) => document.getElementById(id);

// ------------------------------------------------------------------ tela de carregamento
const TIPS = [
  'Espaço puxa o freio de mão: ótimo para grampos fechados.',
  'Saiu da pista? Aperte R para voltar ao asfalto.',
  'C troca a câmera. Teste a de capô nas retas.',
  'Toda volta válida conta para os recordes e para a Copa.',
  'Encostar no muro custa caro: freie antes, acelere na saída.',
  'Computador mais lento? G desliga as sombras.',
];
$('ld-tip').textContent = 'Dica: ' + TIPS[Math.floor(Math.random() * TIPS.length)];
let ldp = 5;
const ldTimer = setInterval(() => { ldp = Math.min(90, ldp + (90 - ldp) * 0.08); $('ld-bar').style.width = ldp + '%'; }, 100);
function loaded() {
  clearInterval(ldTimer);
  $('ld-bar').style.width = '100%';
  setTimeout(() => { $('loading').style.opacity = 0; setTimeout(() => $('loading').remove(), 500); }, 250);
}

// ------------------------------------------------------------------ cena
// depth buffer logarítmico: camadas finas do chão (asfalto, ruas, água) sem "listras" à distância
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', logarithmicDepthBuffer: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = localStorage.getItem('racers.shadows') !== '0';   // G liga/desliga
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
// curva de tom "de cinema": luz do sol forte sem estourar, cores mais naturais
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.25;
$('game').appendChild(renderer.domElement);

const scene = new THREE.Scene();
const SUN_DIR = new THREE.Vector3(0.45, 1, 0.3).normalize();
// céu com degradê, sol e nuvens; a névoa usa a cor do horizonte para o fundo "sumir" no céu
const sky = makeSky(R.track.theme.sky, SUN_DIR);
scene.add(sky.mesh);
scene.background = sky.horizon;
const FOG = { near: 220, far: 720 };
scene.fog = new THREE.Fog(sky.horizon, FOG.near, FOG.far);
// ambiente de reflexo para materiais PBR (modelos .glb); não afeta os materiais simples da pista
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.8;
scene.add(new THREE.HemisphereLight(0xdfefff, 0x4a5a3a, 1.6));
// sol com sombra: a "caixa" de sombra acompanha o jogador (barato e nítido)
const sun = new THREE.DirectionalLight(0xfff4e0, 1.9);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -110, right: 110, top: 110, bottom: -110, near: 1, far: 1400 });
sun.shadow.bias = -0.0005;
sun.shadow.normalBias = 0.4;
scene.add(sun, sun.target);

const camera = new THREE.PerspectiveCamera(68, innerWidth / innerHeight, 0.3, 1500);
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

// mapa real (OpenStreetMap) da unidade, quando existir
let mapData = null;
if (R.track.map) {
  try { mapData = await (await fetch(`/api/tracks/${R.track.id}/map`)).json(); }
  catch (e) { console.warn('[racers] mapa real indisponível, usando cenário simples', e); }
  if (mapData?.landcover) {
    try { mapData.landcover = await loadLandcover(mapData.landcover); }
    catch (e) { console.warn('[racers] cobertura do solo indisponível', e); mapData.landcover = null; }
  }
}
const track = new Track(R.track, R.photoUrl, mapData);
track.group.traverse((o) => { if (o.isMesh) { o.receiveShadow = true; o.castShadow = o.castShadow || o.geometry.type === 'BoxGeometry'; } });
scene.add(track.group);
if (mapData?.attribution) $('attribution').textContent = 'Mapa ' + mapData.attribution;
const hud = new Hud(track);
const engine = new Engine();
engine.setCar(R.cars[R.carId].engine);

// ------------------------------------------------------------------ carro local
let carId = R.carId;
const phys = new CarPhysics(track, R.cars[carId].stats, R.cars[carId].dimensions, R.cars[carId].engine);
const skids = new Skids(scene);
let myMesh = buildCar(R.cars[carId]);
scene.add(myMesh);

function setMyCar(id) {
  carId = id;
  scene.remove(myMesh);
  myMesh = buildCar(R.cars[id]);
  scene.add(myMesh);
  phys.setCar(R.cars[id].stats, R.cars[id].dimensions, R.cars[id].engine);
  engine.setCar(R.cars[id].engine);
}

// ------------------------------------------------------------------ estado da corrida
let mySid = null;
let room = R.room;
let phase = 'connecting';   // connecting | lobby | countdown | racing | done | spectating
let gridSids = [];
const race = { lapsDone: 0, cps: [false, false, false], prevFrac: 0, raceStart: 0, lapStart: 0,
               best: null, last: null, finishMs: null, progress: 0 };
let snapPos = 1, snapTotal = 1;

function resetRace() {
  Object.assign(race, { lapsDone: 0, cps: [false, false, false], prevFrac: 0, raceStart: 0,
                        lapStart: 0, last: null, finishMs: null, progress: 0 });
}

function placeOnGrid() {
  const k = Math.max(0, (gridSids.length ? gridSids : room.players.map(p => p.sid)).indexOf(mySid));
  const slot = track.gridSlot(k);
  phys.place(slot.pos, slot.heading);
  race.prevFrac = slot.idx / track.N;
}

function updateProgress() {
  const frac = phys.idx / track.N;
  for (let k = 0; k < 3; k++) {
    const cp = (k + 1) / 4;
    if (!race.cps[k] && (k === 0 || race.cps[k - 1]) && frac > cp && frac < cp + 0.12) race.cps[k] = true;
  }
  if (race.prevFrac > 0.85 && frac < 0.15 && race.cps[2]) completeLap();
  race.prevFrac = frac;
  race.progress = race.lapsDone + (race.cps[0] || frac < 0.5 ? frac : frac - 1);
}

function completeLap() {
  const now = performance.now();
  const lapMs = Math.round(now - race.lapStart);
  race.lapStart = now;
  race.lapsDone++;
  race.cps = [false, false, false];
  race.last = lapMs;
  const isBest = race.best == null || lapMs < race.best;
  if (isBest) race.best = lapMs;
  socket.emit('lap', { ms: lapMs });
  if (race.lapsDone >= room.laps) {
    race.finishMs = Math.round(now - race.raceStart);
    phase = 'done';
    socket.emit('finish', { ms: race.finishMs });
    hud.message(`CHEGADA! ${formatTime(race.finishMs)}`, 0, true);
  } else {
    const label = race.lapsDone === room.laps - 1 ? 'ÚLTIMA VOLTA' : `VOLTA ${race.lapsDone + 1}`;
    hud.message(`${label} · ${formatTime(lapMs)}${isBest ? ' ★' : ''}`, 2200, true);
  }
}

// ------------------------------------------------------------------ carros remotos
const remotes = new Map();   // sid -> { mesh, car, x, y, z, h, v, tx, ty, tz, th, tv, name }

function syncRemotes() {
  const present = new Set();
  for (const p of room.players) {
    if (p.sid === mySid) continue;
    present.add(p.sid);
    let r = remotes.get(p.sid);
    if (r && r.car !== p.car) { scene.remove(r.mesh); remotes.delete(p.sid); r = null; }
    if (!r) {
      const def = R.cars[p.car];
      if (!def) continue;
      const mesh = buildCar(def);
      const tag = nameTag(p.name);
      tag.position.y = mesh.userData.height + 1.2;
      mesh.add(tag);
      scene.add(mesh);
      r = { mesh, car: p.car, name: p.name, color: def.color, x: 0, y: 0, z: 0, h: 0, v: 0, tx: 0, ty: 0, tz: 0, th: 0, tv: 0, seen: false };
      remotes.set(p.sid, r);
    }
  }
  for (const [sid, r] of remotes) if (!present.has(sid)) { scene.remove(r.mesh); remotes.delete(sid); }
}

// ------------------------------------------------------------------ entrada
const keys = {};
const KEYMAP = { ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down', ArrowLeft: 'left', KeyA: 'left',
                 ArrowRight: 'right', KeyD: 'right', Space: 'handbrake' };
let camMode = 0;
addEventListener('keydown', (e) => {
  if (e.target.tagName === 'SELECT') return;
  if (KEYMAP[e.code]) { keys[KEYMAP[e.code]] = true; e.preventDefault(); }
  if (e.code === 'KeyR' && phase === 'racing') phys.respawn();
  if (e.code === 'KeyC') camMode = (camMode + 1) % 2;
  if (e.code === 'KeyM') engine.toggle();
  if (e.code === 'KeyG') {
    renderer.shadowMap.enabled = !renderer.shadowMap.enabled;
    localStorage.setItem('racers.shadows', renderer.shadowMap.enabled ? '1' : '0');
    scene.traverse((o) => { if (o.material) [].concat(o.material).forEach(m => (m.needsUpdate = true)); });
  }
  engine.start();
});
addEventListener('keyup', (e) => { if (KEYMAP[e.code]) keys[KEYMAP[e.code]] = false; });
addEventListener('blur', () => { for (const k in keys) keys[k] = false; });

// controle (Xbox/PlayStation/genérico): RT acelera, LT freia/ré, analógico esquerdo esterça,
// A = freio de mão, Y = volta à pista, B = câmera, Start = largar
const padPrev = {};
function readInput() {
  const pad = [...(navigator.getGamepads?.() || [])].find(g => g && g.mapping === 'standard') ||
              [...(navigator.getGamepads?.() || [])].find(Boolean);
  if (!pad) return keys;
  const b = (i) => pad.buttons[i] ? pad.buttons[i].value || (pad.buttons[i].pressed ? 1 : 0) : 0;
  const edge = (i) => { const on = b(i) > 0.5, was = padPrev[i]; padPrev[i] = on; return on && !was; };
  if (edge(3) && phase === 'racing') phys.respawn();
  if (edge(1)) camMode = (camMode + 1) % 2;
  if (edge(9) && !overlay.classList.contains('hidden') && !$('o-start').disabled) $('o-start').click();
  const x = pad.axes[0] || 0, dz = 0.12;
  const ax = Math.abs(x) < dz ? 0 : Math.sign(x) * ((Math.abs(x) - dz) / (1 - dz)) ** 1.4;
  const thr = b(7), brk = b(6);
  const usingPad = thr > 0.02 || brk > 0.02 || ax !== 0 || b(0) > 0.5;
  if (!usingPad) return keys;
  if (usingPad) engine.start();
  return {
    throttle: Math.max(thr, keys.up ? 1 : 0), brake: Math.max(brk, keys.down ? 1 : 0),
    steer: ax !== 0 ? -ax : (keys.left ? 1 : 0) - (keys.right ? 1 : 0),
    handbrake: b(0) > 0.5 || keys.handbrake,
  };
}

// ------------------------------------------------------------------ overlay (sala / resultados)
const overlay = $('overlay');
function renderOverlay() {
  const hostSid = room.host;
  $('o-players').innerHTML = room.players.map((p, i) => {
    const c = R.cars[p.car];
    return `<div class="slot ${p.sid === mySid ? 'me' : ''}"><span class="n">${String(i + 1).padStart(2, '0')}</span>
            <span class="sw" style="background:${c ? c.color : '#888'}"></span>
            <span>${p.sid === hostSid ? '👑 ' : ''}${escapeHtml(p.name)}${p.sid === mySid ? ' (você)' : ''}</span>
            <span class="car">${c ? escapeHtml(c.brand + ' ' + c.model) : ''}</span></div>`;
  }).join('');
  $('o-ptitle').textContent = `Grid · ${room.players.length}/12`;
  const isHost = mySid && hostSid === mySid;
  const canStart = isHost && (room.state === 'lobby' || room.state === 'finished');
  const btn = $('o-start');
  btn.disabled = !canStart;
  btn.querySelector('span').textContent = room.state === 'finished' ? 'Revanche' : 'Largar';
  $('o-car').disabled = !(room.state === 'lobby' || room.state === 'finished');
  $('o-hint').textContent =
    phase === 'spectating' ? 'Corrida em andamento: você entra na próxima largada.' :
    !isHost && canStart === false && room.state !== 'racing' ? 'Aguardando o anfitrião (👑) largar.' :
    room.solo ? '' : 'Compartilhe o endereço desta página para chamar os colegas.';
  if (room.state === 'finished' && room.results.length) {
    const top = room.results.filter(r => r.pos != null).slice(0, 3);
    const step = (r, k) => r ? `<div class="p${k}"><b>${k}º</b><span>${escapeHtml(r.name)}</span><span class="muted small">${formatTime(r.ms)}</span></div>` : `<div class="p${k}"></div>`;
    $('o-results').innerHTML = `<h3>Resultado</h3><div class="podium">${step(top[1], 2)}${step(top[0], 1)}${step(top[2], 3)}</div>` +
      `<table class="table compact">` + room.results.map(r =>
      `<tr><td>${r.pos ?? 'NC'}</td><td>${escapeHtml(r.name)}</td><td class="muted">${escapeHtml(R.cars[r.car]?.model ?? '')}</td>
       <td class="mono">${r.ms != null ? formatTime(r.ms) : 'não terminou'}</td></tr>`).join('') + '</table>' +
      (race.best != null ? `<p class="muted small">Sua melhor volta: <strong>${formatTime(race.best)}</strong></p>` : '');
  } else {
    $('o-results').innerHTML = '';
  }
}
$('o-start').onclick = () => { engine.start(); socket.emit('start'); };
addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !overlay.classList.contains('hidden') && !$('o-start').disabled && document.activeElement?.id !== 'o-car') $('o-start').click();
  if (e.key === 'Escape' && !overlay.classList.contains('hidden')) location.href = '/';
});
$('o-car').onchange = (e) => {
  setMyCar(e.target.value);
  localStorage.setItem('racers.car', e.target.value);
  socket.emit('set_car', { car: e.target.value });
  placeOnGrid();
};

// ------------------------------------------------------------------ rede
const socket = io({ transports: ['websocket'] });

socket.on('connect', () => {
  socket.emit('join', { room: room.id, car: carId }, (res) => {
    if (res?.error) {
      $('o-hint').textContent = res.error;
      $('o-start').disabled = true;
      phase = 'error';
      overlay.classList.remove('hidden');
      if ($('loading')) loaded();
      return;
    }
    mySid = res.sid;
    room = res.room;
    phase = room.state === 'lobby' || room.state === 'finished' ? 'lobby' : 'spectating';
    gridSids = [];
    placeOnGrid();
    syncRemotes();
    renderOverlay();
    overlay.classList.remove('hidden');
    if ($('loading')) loaded();
  });
});
socket.on('disconnect', () => { $('o-hint').textContent = 'Conexão perdida. Reconectando…'; overlay.classList.remove('hidden'); });

socket.on('room', (r) => {
  room = r;
  if (phase === 'spectating' && (r.state === 'lobby' || r.state === 'finished')) { phase = 'lobby'; placeOnGrid(); }
  syncRemotes();
  renderOverlay();
});

socket.on('countdown', ({ seconds, grid, intro = 0 }) => {
  gridSids = grid;
  if (!grid.includes(mySid)) { phase = 'spectating'; return; }
  resetRace();
  placeOnGrid();
  phase = 'countdown';
  overlay.classList.add('hidden');
  const raceId = ++countdownSeq;
  const lights = () => {
    if (phase !== 'countdown' || raceId !== countdownSeq) return;
    hud.show(true);
    const L = $('lights'), bulbs = [...L.children];
    L.className = 'lights';
    bulbs.forEach(b => b.classList.remove('on'));
    bulbs.forEach((b, i) => setTimeout(() => { if (phase === 'countdown' && raceId === countdownSeq) { b.classList.add('on'); beep(440, 0.12); } },
      (i + 1) * (seconds * 1000 - 200) / bulbs.length - 300));
  };
  if (intro > 0) { startFlyover(intro); setTimeout(lights, intro * 1000); }
  else lights();
});
let countdownSeq = 0;

// ------------------------------------------------------------------ voo de drone antes da largada
// 1) visão do alto girando em volta do circuito  2) desce e percorre o trecho final da pista
// 3) pousa atrás do seu carro no grid, já na câmera de corrida
let fly = null;
function startFlyover(sec) {
  const c = track.samples.reduce((a, p) => a.add(p), new THREE.Vector3()).divideScalar(track.samples.length);
  const ext = Math.max(...track.samples.map(p => Math.hypot(p.x - c.x, p.z - c.z)));
  const N = track.N, step = track.length / N;
  const span = Math.round(Math.min(0.4, 520 / track.length) * N);
  const iEnd = (track.locate(phys.pos).idx - Math.round(8 / step) + N) % N;
  const s = track.samples[(iEnd - span + N) % N];
  const aEnd = Math.atan2(s.x - c.x, s.z - c.z);
  fly = { t0: performance.now(), dur: sec * 1000, c, ext, iEnd, span, step, a0: aEnd - 1.2, aEnd };
  hud.show(false);
  const el = $('intro');
  el.querySelector('[data-laps]').textContent = room.laps + (room.laps > 1 ? ' voltas' : ' volta');
  el.classList.remove('hidden', 'out');
  document.body.classList.add('cine');
  setTimeout(() => el.classList.add('out'), sec * 1000 - 1600);
  setTimeout(() => { el.classList.add('hidden'); document.body.classList.remove('cine'); }, sec * 1000);
}

const smooth = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };
function trackAt(f) {
  // ponto interpolado da pista no índice fracionário f
  const N = track.N, i = Math.floor(f), k = f - i;
  const a = track.samples[((i % N) + N) % N], b = track.samples[(((i + 1) % N) + N) % N];
  return a.clone().lerp(b, k);
}
/** Câmera do drone no instante u (0..1); mistura com a câmera de corrida no final. */
function flyPose(u, chasePos, chaseLook) {
  const F = fly;
  // 1) órbita alta
  const a = F.a0 + (F.aEnd - F.a0) * Math.min(1, u / 0.45);
  const R = F.ext * 1.15 + 60, H = F.ext * 0.7 + 70 - u * 40;
  const pA = new THREE.Vector3(F.c.x + Math.sin(a) * R, H, F.c.z + Math.cos(a) * R);
  const lA = F.c.clone();
  // 2) mergulho e passeio pelo trecho final, cada vez mais baixo
  const k = smooth((u - 0.3) / 0.7);
  const f = F.iEnd - F.span * (1 - k);
  const h = 6 + 70 * (1 - k) ** 1.6;
  const pB = trackAt(f - 10 / F.step).add(new THREE.Vector3(0, h, 0));
  const lB = trackAt(f + (30 + h * 0.6) / F.step).add(new THREE.Vector3(0, 1, 0));
  const w1 = smooth((u - 0.3) / 0.2), w2 = smooth((u - 0.84) / 0.16);
  const pos = pA.lerp(pB, w1).lerp(chasePos, w2);
  const look = lA.lerp(lB, w1).lerp(chaseLook, w2);
  return { pos, look, wide: 1 - w2 };
}
function beep(freq, dur) {
  if (localStorage.getItem('racers.muted') === '1') return;
  try {
    const a = beep.ctx ||= new (window.AudioContext || window.webkitAudioContext)();
    const o = a.createOscillator(), g = a.createGain();
    o.type = 'square'; o.frequency.value = freq;
    g.gain.setValueAtTime(0.06, a.currentTime); g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + dur);
    o.connect(g).connect(a.destination); o.start(); o.stop(a.currentTime + dur);
  } catch { /* sem áudio */ }
}

socket.on('go', () => {
  if (phase !== 'countdown') return;
  phase = 'racing';
  race.raceStart = race.lapStart = performance.now();
  hud.message('VAI!', 900);
  const L = $('lights');
  L.classList.add('go');
  beep(880, 0.4);
  setTimeout(() => L.classList.add('hidden'), 1100);
});

socket.on('results', () => {
  if (phase === 'racing') phase = 'done';
  setTimeout(() => { hud.message(''); overlay.classList.remove('hidden'); renderOverlay(); }, phase === 'done' ? 1500 : 0);
});

socket.on('snap', (snap) => {
  snapTotal = snap.length;
  const rows = [];
  for (const [sid, x, y, z, h, v, pos] of snap) {
    const p = room.players.find(q => q.sid === sid);
    rows.push({ pos, name: p?.name ?? '?', me: sid === mySid, done: p?.finished_ms != null });
    if (sid === mySid) { snapPos = pos; continue; }
    const r = remotes.get(sid);
    if (!r) continue;
    Object.assign(r, { tx: x, ty: y, tz: z, th: h, tv: v });
    if (!r.seen) Object.assign(r, { x, y, z, h, seen: true });
  }
  hud.board(rows);
});

let sendAcc = 0;
function sendState(dt) {
  sendAcc += dt;
  if (sendAcc < 0.05 || !mySid || phase === 'spectating' || phase === 'error') return;
  sendAcc = 0;
  socket.emit('s', { p: [phys.pos.x, phys.pos.y, phys.pos.z], h: phys.heading, v: phys.forwardSpeed, g: race.progress });
}

// ------------------------------------------------------------------ laço principal
const clock = new THREE.Clock();
const STEP = 1 / 120;
let acc = 0;
const camPos = new THREE.Vector3(), camLook = new THREE.Vector3();
let camInit = false;

function frame() {
  const dt = Math.min(clock.getDelta(), 0.1);
  const controllable = phase === 'racing' || phase === 'lobby';
  const input = controllable ? readInput() : (phase === 'done' ? { down: Math.abs(phys.forwardSpeed) > 8 } : {});

  // física em passo fixo: mesmo comportamento em qualquer taxa de quadros
  if (phase !== 'spectating' && phase !== 'connecting') {
    acc += dt;
    const others = [...remotes.values()].filter(r => r.seen && r.mesh.visible).map(r => ({ x: r.x, z: r.z }));
    while (acc >= STEP) { phys.update(STEP, input, others); acc -= STEP; }
    if (phase === 'lobby') {
      // no lobby o carro fica livre, mas preso perto do grid
      const slot = track.gridSlot(Math.max(0, room.players.findIndex(p => p.sid === mySid)));
      if (phys.pos.distanceTo(slot.pos) > 60) phys.place(slot.pos, slot.heading);
    }
    if (phase === 'racing' || phase === 'done') updateProgress();
  }

  myMesh.position.copy(phys.pos);
  myMesh.rotation.y = phys.heading;
  myMesh.visible = phase !== 'spectating';
  animateCar(myMesh, {
    speed: phys.forwardSpeed, steer: phys.steer, braking: phys.braking,
    // carroceria inclina pelas acelerações reais: rola na curva, mergulha na frenagem, agacha na saída
    roll: THREE.MathUtils.clamp(-phys.ay * 0.0075, -0.09, 0.09), pitch: THREE.MathUtils.clamp(-phys.ax * 0.0042, -0.035, 0.05),
  }, dt);
  if (phase !== 'spectating') skids.update(phys, R.cars[carId].dimensions || {});

  // interpolação dos remotos
  const k = 1 - Math.exp(-dt * 12);
  for (const [sid, r] of remotes) {
    r.mesh.visible = r.seen && (phase === 'lobby' || gridSids.length === 0 || gridSids.includes(sid));
    r.x += (r.tx - r.x) * k; r.y += (r.ty - r.y) * k; r.z += (r.tz - r.z) * k;
    r.h = angleLerp(r.h, r.th, k);
    r.mesh.position.set(r.x, r.y, r.z);
    r.mesh.rotation.y = r.h;
    animateCar(r.mesh, { speed: r.tv, steer: 0, braking: false }, dt);
  }

  // câmera
  let target = phys, th = phys.heading, tSpeed = phys.forwardSpeed;
  if (phase === 'spectating' && remotes.size) {
    const r = remotes.values().next().value;
    target = { pos: new THREE.Vector3(r.x, r.y, r.z) }; th = r.h; tSpeed = r.tv;
  }
  const fwd = new THREE.Vector3(Math.sin(th), 0, Math.cos(th));
  let desired, look;
  if (camMode === 0) {
    // de fora: a câmera fica atrás do rumo real do carro, então a derrapagem aparece de lado
    const cfwd = fwd.clone();
    if (target === phys && phys.vel.lengthSq() > 25) {
      const vdir = phys.vel.clone().setY(0).normalize();
      // só gira a câmera quando o carro está realmente de lado (derrapagem), não numa curva normal
      const side = Math.abs(Math.atan2(phys.lateralSpeed, Math.abs(phys.forwardSpeed)));
      if (vdir.dot(fwd) > 0 && side > 0.08) cfwd.lerp(vdir, Math.min(0.45, (side - 0.08) * 2)).normalize();
    }
    // veículos grandes (picape, caminhão): câmera mais longe e mais alta para não tapar a pista
    const dm = target === phys ? (R.cars[carId].dimensions || {}) : {};
    const bigL = Math.max(0, (dm.length || 4) - 4.2), bigH = Math.max(0, (dm.height || 1.5) - 1.6);
    const back = 7.2 + bigL * 1.3 + bigH * 1.6 + Math.min(1.6, Math.abs(tSpeed) * 0.03) - (target === phys ? phys.ax * 0.05 : 0);
    desired = target.pos.clone().addScaledVector(cfwd, -back).add(new THREE.Vector3(0, 2.9 + bigH * 1.1, 0));
    look = target.pos.clone().addScaledVector(fwd, 5).add(new THREE.Vector3(0, 1.2 + bigH * 0.8, 0));
  } else {
    const hood = target === phys ? Math.max(1.35, (R.cars[carId].dimensions?.height || 1.5) * 0.88) : 1.35;
    desired = target.pos.clone().addScaledVector(fwd, 0.4).add(new THREE.Vector3(0, hood, 0));
    look = target.pos.clone().addScaledVector(fwd, 20).add(new THREE.Vector3(0, 1, 0));
  }
  if (!camInit) { camPos.copy(desired); camLook.copy(look); camInit = true; }
  const ck = camMode === 0 ? 1 - Math.exp(-dt * 7) : 1;
  camPos.lerp(desired, ck); camLook.lerp(look, camMode === 0 ? 1 - Math.exp(-dt * 12) : 1);
  if (target === phys) {
    // tremor: batida forte, zebra e grama (proporcional à velocidade)
    const sp = Math.min(1, Math.abs(phys.forwardSpeed) / 30);
    const sh = (phys.wallHit > 0 ? 0.25 : 0) + (phys.onKerb ? 0.035 * sp : 0) + (!phys.onRoad ? 0.06 * sp : 0) + Math.max(0, sp - 0.7) * 0.012;
    if (sh) camPos.add(new THREE.Vector3((Math.random() - .5) * sh, (Math.random() - .5) * sh, (Math.random() - .5) * sh * 0.5));
  }
  camera.position.copy(camPos);
  camera.lookAt(camLook);
  let wide = 0, shadowAt = target.pos;
  if (fly) {
    const u = (performance.now() - fly.t0) / fly.dur;
    if (u >= 1 || phase !== 'countdown') fly = null;
    else {
      const p = flyPose(u, camPos.clone(), camLook.clone());
      camera.position.copy(p.pos);
      camera.lookAt(p.look);
      wide = p.wide; shadowAt = p.look;
      // longe do chão: névoa recua, câmera enxerga mais longe e a sombra cobre o circuito todo
      const ext = fly.ext * wide + 110 * (1 - wide);
      Object.assign(sun.shadow.camera, { left: -ext, right: ext, top: ext, bottom: -ext });
      sun.shadow.camera.updateProjectionMatrix();
    }
  }
  if (!DEBUG_CAM) {
    const big = wide * (fly ? fly.ext * 3 + 600 : 0);
    scene.fog.near = FOG.near + big; scene.fog.far = FOG.far + big;
    const far = Math.max(1500, scene.fog.far * 1.25);
    if (camera.far !== far) { camera.far = far; camera.updateProjectionMatrix(); }
    if (!wide && sun.shadow.camera.right !== 110) {
      Object.assign(sun.shadow.camera, { left: -110, right: 110, top: 110, bottom: -110 });
      sun.shadow.camera.updateProjectionMatrix();
    }
  }
  if (DEBUG_CAM) {
    // ?cam=top: vista aérea da pista inteira (para conferir o traçado com o satélite)
    const c = track.samples.reduce((a, p) => a.add(p), new THREE.Vector3()).divideScalar(track.samples.length);
    const ext = Math.max(...track.samples.map(p => Math.max(Math.abs(p.x - c.x), Math.abs(p.z - c.z))));
    camera.position.set(c.x + (DEBUG_CAM === 'iso' ? ext * 0.9 : 0), ext * (DEBUG_CAM === 'iso' ? 1.1 : 2.3), c.z + ext * (DEBUG_CAM === 'iso' ? 1.1 : 0.01));
    camera.far = 5000; camera.updateProjectionMatrix();
    camera.lookAt(c);
    sun.target.position.copy(c); sun.position.copy(c).addScaledVector(SUN_DIR, 400);
    Object.assign(sun.shadow.camera, { left: -ext * 1.3, right: ext * 1.3, top: ext * 1.3, bottom: -ext * 1.3, far: 1200 });
    sun.shadow.camera.updateProjectionMatrix();
    scene.fog = null;
  }
  if (!DEBUG_CAM) {
    sun.target.position.copy(shadowAt);
    sun.position.copy(shadowAt).addScaledVector(SUN_DIR, 250 + wide * 400);
  }
  const fov = wide ? 56 + (1 - wide) * 12 : 68 + Math.min(14, Math.abs(tSpeed) * 0.2);
  if (Math.abs(camera.fov - fov) > 0.1) { camera.fov += (fov - camera.fov) * 0.1; camera.updateProjectionMatrix(); }

  // HUD
  if (phase === 'racing' || phase === 'done' || phase === 'countdown') {
    const now = performance.now();
    hud.update({
      speed: Math.hypot(phys.vel.x, phys.vel.z),   // velocidade real em relação ao chão
      lap: race.lapsDone + 1, laps: room.laps,
      time: phase === 'racing' ? now - race.raceStart : (race.finishMs ?? 0),
      best: race.best, last: race.last, pos: snapPos, total: snapTotal, gear: phys.gear, rpm: phys.rpm, electric: phys.t.electric,
    });
    hud.minimap([
      ...[...remotes.values()].filter(r => r.mesh.visible).map(r => ({ x: r.x, z: r.z, color: r.color })),
      { x: phys.pos.x, z: phys.pos.z, color: R.cars[carId].color, me: true },
    ]);
  }
  engine.update(phys, controllable);
  sendState(dt);
  const tSec = performance.now() / 1000;
  sky.tick(tSec);
  for (const f of track.tickers || []) f(tSec);

  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

placeOnGrid();
renderOverlay();
requestAnimationFrame(frame);
