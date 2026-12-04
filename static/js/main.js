import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Track } from './track.js';
import { loadLandcover } from './landcover.js';
import { buildCar, animateCar, nameTag, preloadCarModel } from './car.js';
import { CarPhysics, carMass, carReach } from './physics.js';
import { Skids } from './skids.js';
import { Hud, escapeHtml, setText } from './hud.js';
import { Engine } from './audio.js';
import { formatTime, angleLerp } from './util.js';
import { makeSky, addLights } from './look.js';
import { Atmosphere } from './atmos.js';
import { Chunker, MOBILE } from './perf.js';
import { touch, initTouch } from './ui/touch.js';
import { pad, useSpatial } from './ui/pad.js';
import { sfx } from './ui/sfx.js';
import { wipeTo, wipeIn, countUp, sleep } from './ui/fx.js';
import { LapRecorder, GhostLap, LapJudge, DriftMeter, RaceTape, ReplayDirector, cornerSpeeds, needBrake,
         sectorClass, lerpPose } from './compete.js';

const R = window.RACE;
wipeIn();
// trilha da corrida (content/music/race): só toca se houver arquivos lá
sfx.music.want('race');
let songTimer = 0;
sfx.music.onTitle = (t) => {
  const el = document.getElementById('song');
  el.innerHTML = `<b>♪</b> ${t.replace(/[<&]/g, (c) => (c === '<' ? '&lt;' : '&amp;'))}`;
  el.classList.add('on');
  clearTimeout(songTimer);
  songTimer = setTimeout(() => el.classList.remove('on'), 4500);
  if (!document.getElementById('pause').classList.contains('hidden')) renderPause();
};
const C = R.comp || { ghosts: [], sectors: {}, medals: {}, look: {} };
const MEDALS = { gold: 'OURO', silver: 'PRATA', bronze: 'BRONZE' };
const fmtDelta = (s) => (s >= 0 ? '+' : '−') + Math.abs(s).toFixed(2).replace('.', ',');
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
let loadedOnce = false;
async function loaded() {
  if (loadedOnce) return;
  loadedOnce = true;
  // segura a tela de carregamento até o seu carro estar com o modelo completo (no máximo 8 s) e
  // compila os shaders antes de mostrar a cena: sem o "carro simplificado" nem o engasgo da troca
  await Promise.race([myModelReady, sleep(8000)]);
  try { await renderer.compileAsync(scene, camera); } catch { /* navegador sem compilação assíncrona */ }
  clearInterval(ldTimer);
  $('ld-bar').style.width = '100%';
  setTimeout(() => { $('loading').style.opacity = 0; setTimeout(() => $('loading').remove(), 500); }, 250);
}

// ------------------------------------------------------------------ cena
// depth buffer logarítmico: camadas finas do chão (asfalto, ruas, água) sem "listras" à distância
// celular com tela de alta densidade: os pixels já são finos, o antisserrilhado (caro) não compensa
const renderer = new THREE.WebGLRenderer({ antialias: !(MOBILE && devicePixelRatio >= 2), powerPreference: 'high-performance', logarithmicDepthBuffer: true });
// resolução adaptativa: começa no máximo (até 1,5× em telas retina) e desce aos poucos se o quadro
// passar de ~45 fps; volta a subir quando sobra folga. O cenário continua o mesmo, só a nitidez muda.
const PR_MAX = Math.min(window.devicePixelRatio, MOBILE ? 1.25 : 1.5);
const PR_MIN = Math.min(PR_MAX, MOBILE ? 0.6 : 0.75);
const quality = { pr: PR_MAX, acc: 0, n: 0, good: 0, lockUp: 0 };
renderer.setPixelRatio(quality.pr);
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = localStorage.getItem('racers.shadows') !== '0';   // G liga/desliga
renderer.shadowMap.type = THREE.PCFShadowMap;   // filtro comum + desfoque (radius): quase igual ao "soft" e bem mais barato
// curva de tom "de cinema": luz do sol forte sem estourar, cores mais naturais
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.25;
$('game').appendChild(renderer.domElement);

const scene = new THREE.Scene();
const SUN_DIR = new THREE.Vector3(0.45, 1, 0.3).normalize();   // o clima (atmos.js) move o sol
// céu com degradê, sol e nuvens; a névoa usa a cor do horizonte para o fundo "sumir" no céu
const sky = makeSky(R.track.theme.sky, SUN_DIR);
scene.add(sky.mesh);
scene.background = sky.horizon;
const FOG = { near: 220, far: 720 };
scene.fog = new THREE.Fog(sky.horizon, FOG.near, FOG.far);
// ambiente de reflexo para materiais PBR (modelos .glb); não afeta os materiais simples da pista
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.8;
const hemi = new THREE.HemisphereLight(0xdfefff, 0x4a5a3a, 1.6);
scene.add(hemi);
// sol com sombra: a "caixa" de sombra acompanha o jogador (barato e nítido)
const sun = new THREE.DirectionalLight(0xfff4e0, 1.9);
sun.castShadow = true;
sun.shadow.mapSize.set(MOBILE ? 1024 : 2048, MOBILE ? 1024 : 2048);
Object.assign(sun.shadow.camera, { left: -110, right: 110, top: 110, bottom: -110, near: 1, far: 1400 });
sun.shadow.bias = -0.0005;
sun.shadow.normalBias = 0.4;
sun.shadow.radius = 2.2;
scene.add(sun, sun.target);
// horário e clima (sol/lua, cores do céu, chuva, postes e faróis)
const atmos = new Atmosphere({ scene, renderer, sky, sun, hemi, sunDir: SUN_DIR, fog: FOG });
const GUIDE_ATMO = { tod: 'dia', weather: 'sol', cycle: false };   // volta guiada: sempre de dia e seco
const mkCar = (def, opts) => { const m = buildCar(def, opts); atmos.dressCar(m); return m; };

const camera = new THREE.PerspectiveCamera(68, innerWidth / innerHeight, 0.3, 1500);
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

// o modelo 3D do seu carro começa a baixar já, junto com o mapa (antes ele só baixava depois de a pista
// inteira ficar pronta, e o carro aparecia simplificado por alguns segundos)
const myModelReady = preloadCarModel(R.cars[R.carId]);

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
addLights(track.group);
// árvores/contêineres em pedaços: o que está fora da câmera (e da área da sombra) não é desenhado
const chunker = new Chunker().split(track.group);
if (MOBILE) atmos.rain.N = 3500;
scene.add(atmos.buildLamps(track));
if (mapData?.attribution) $('attribution').textContent = 'Mapa ' + mapData.attribution;
const hud = new Hud(track);
const engine = new Engine();
engine.setCar(R.cars[R.carId].engine);

// ------------------------------------------------------------------ carro local
let carId = R.carId;
const phys = new CarPhysics(track, R.cars[carId].stats, R.cars[carId].dimensions, R.cars[carId].engine);
const skids = new Skids(scene);
const myLook = () => ({ paint: C.look?.paint, number: C.look?.number, plate: C.look?.plate });
let myMesh = mkCar(R.cars[carId], myLook());
scene.add(myMesh);

function setMyCar(id) {
  carId = id;
  scene.remove(myMesh);
  myMesh = mkCar(R.cars[id], myLook());
  scene.add(myMesh);
  phys.setCar(R.cars[id].stats, R.cars[id].dimensions, R.cars[id].engine);
  speeds = cornerSpeeds(track, phys.t.latG);
  engine.setCar(R.cars[id].engine);
}

// ------------------------------------------------------------------ estado da corrida
let mySid = null;
let room = R.room;
let phase = 'connecting';   // connecting | lobby | countdown | racing | done | spectating
let gridSids = [];
const race = { lapsDone: 0, cps: [false, false, false], prevFrac: 0, raceStart: 0, lapStart: 0,
               best: null, last: null, finishMs: null, progress: 0, splits: [] };

// ------------------------------------------------------------------ competição (fantasma, parciais, delta…)
const rec = new LapRecorder(), judge = new LapJudge(), drift = new DriftMeter(), tape = new RaceTape();
let speeds = cornerSpeeds(track, phys.t.latG);
let brakeHelp = localStorage.getItem('racers.brakehelp') === '1' || new URLSearchParams(location.search).get('guide') === '1';   // volta guiada: indicador ligado
let sessionBest = null;          // GhostLap da melhor volta válida desta sessão
let ownSaved = null;             // GhostLap do seu fantasma salvo (referência do delta)
let ghost = null;                // { lap: GhostLap, mesh, key }
const ghostKey = `racers.ghost.${R.track.id}`;
let ghostSel = localStorage.getItem(ghostKey) || (R.room.solo ? 'best' : 'none');
const launch = { boost: 1, spin: 0, until: 0, pending: false, thrAt: null, goAt: 0 };
let draft = 0, lastSecShow = 0, draftTime = 0;
// passe da temporada: XP ganho nesta sessão e nível atual (para a tela de resultado)
const SEASON = { ...(C.season || { level: 0, into: 0, need: 1000 }), gain: 0 };
let replay = null;

function toast(text, cls = 'good', ms = 2200) {
  const el = $('h-launch');
  el.textContent = text; el.className = 'hud-launch ' + cls;
  clearTimeout(toast.t); toast.t = setTimeout(() => (el.textContent = ''), ms);
}

async function fetchGhost(userId) {
  try {
    const r = await fetch(`/api/ghosts/${encodeURIComponent(R.track.id)}/${userId}`);
    if (!r.ok) return null;
    const g = await r.json();
    return { lap: new GhostLap(g.data), car: g.car, name: g.name };
  } catch { return null; }
}
const myGhostRow = () => C.ghosts.find(g => g.me);
if (myGhostRow()) fetchGhost(C.me).then(g => { if (g) ownSaved = g.lap; });

/** Qual fantasma mostrar: nenhum, o seu, o do recordista ou o de um colega. */
async function setGhost(sel) {
  ghostSel = sel;
  localStorage.setItem(ghostKey, sel);
  if (sel !== 'none') localStorage.setItem(ghostKey + '.last', sel);
  if (ghost) { scene.remove(ghost.mesh); ghost = null; }
  let g = null;
  if (sel === 'me') g = sessionBest && (!ownSaved || sessionBest.ms < ownSaved.ms) ? { lap: sessionBest, car: carId, name: 'Você' } : (myGhostRow() ? await fetchGhost(C.me) : null);
  else if (sel === 'best') {
    const top = C.ghosts[0];
    if (sessionBest && (!top || sessionBest.ms < top.ms)) g = { lap: sessionBest, car: carId, name: 'Você' };
    else if (top) g = await fetchGhost(top.user);
  } else if (sel.startsWith('u:')) g = await fetchGhost(+sel.slice(2));
  if (sel !== ghostSel || !g || !R.cars[g.car]) return;
  const mesh = buildCar(R.cars[g.car], { ghost: true });
  const tag = nameTag('👻 ' + g.name, '#bfe3ff');
  tag.position.y = mesh.userData.height + 1.2;
  mesh.add(tag);
  mesh.visible = false;
  scene.add(mesh);
  ghost = { lap: g.lap, mesh, key: sel };
}
function ghostOptions() {
  const opts = [['none', 'Nenhum'], ['best', 'O mais rápido da pista'], ['me', 'Seu melhor']];
  for (const g of C.ghosts) if (!g.me) opts.push([`u:${g.user}`, `${g.name} · ${formatTime(g.ms)}`]);
  $('o-ghost').innerHTML = opts.map(([v, t]) => `<option value="${v}" ${v === ghostSel ? 'selected' : ''}>${escapeHtml(t)}</option>`).join('');
}
ghostOptions();
setGhost(ghostSel);
$('o-ghost').onchange = (e) => setGhost(e.target.value);

/** Referência do delta: o fantasma na tela, senão a sua melhor volta (sessão ou salva). */
function refLap() {
  if (ghost) return ghost.lap;
  if (sessionBest && (!ownSaved || sessionBest.ms <= ownSaved.ms)) return sessionBest;
  return ownSaved;
}

function showSectors(list, final = false) {
  const boxes = [...$('h-sectors').children];
  boxes.forEach((b, i) => {
    const ms = list[i];
    b.textContent = ms != null ? (ms / 1000).toFixed(2).replace('.', ',') : `S${i + 1}`;
    b.className = ms != null ? sectorClass(ms, C.sectors.mine?.[i], C.sectors.track?.[i]) : '';
  });
  if (final) lastSecShow = performance.now();
  const m = C.sectors.mine;
  $('h-ideal').textContent = m && m.length === 4 ? `volta ideal ${formatTime(m.reduce((a, b) => a + b, 0))}` : '';
}
showSectors([]);
let snapPos = 1, snapTotal = 1;

function resetRace() {
  Object.assign(race, { lapsDone: 0, cps: [false, false, false], prevFrac: 0, raceStart: 0,
                        lapStart: 0, last: null, finishMs: null, progress: 0, splits: [] });
  rec.reset(); judge.reset(); tape.reset();
  $('h-flag').classList.add('hidden');
  showSectors([]);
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
    if (!race.cps[k] && (k === 0 || race.cps[k - 1]) && frac > cp && frac < cp + 0.12) {
      race.cps[k] = true;
      if (phase === 'racing' && race.splits.length === k) {
        const t = performance.now() - race.lapStart;
        race.splits.push(Math.round(t - race.splits.reduce((a, b) => a + b, 0)));
        showSectors(race.splits);
      }
    }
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
  // parciais, validade e fantasma desta volta
  const sectors = race.splits.length === 3 ? [...race.splits, lapMs - race.splits.reduce((a, b) => a + b, 0)] : null;
  const valid = !judge.invalid;
  rec.data.push([lapMs, +phys.pos.x.toFixed(2), +phys.pos.z.toFixed(2), +phys.heading.toFixed(3), 1]);
  const lap = new GhostLap(rec.data);
  const isBest = valid && (race.best == null || lapMs < race.best);
  if (isBest) race.best = lapMs;
  if (valid && (!sessionBest || lapMs < sessionBest.ms)) {
    sessionBest = lap;
    if (ghostSel === 'me' || (ghostSel === 'best' && (!C.ghosts[0] || lapMs < C.ghosts[0].ms))) setGhost(ghostSel);
  }
  if (valid && sectors) {
    C.sectors.mine = C.sectors.mine ? C.sectors.mine.map((v, i) => Math.min(v, sectors[i])) : sectors;
  }
  const pbCandidate = valid && !room.catchup && (C.mine == null || lapMs < C.mine);
  // a trajetória vai sempre: o servidor confere a volta com ela (e guarda como fantasma se for recorde pessoal)
  socket.emit('lap', { ms: lapMs, valid, clean: valid && !judge.wall, sectors, trace: valid ? rec.data : undefined, pbc: pbCandidate,
                      draft: Math.round(draftTime * 10) / 10 },
    (res) => lapSaved(res, lapMs));
  if (sectors) showSectors(sectors, true);
  race.splits = []; draftTime = 0;
  rec.reset(); judge.reset();
  $('h-flag').classList.add('hidden');
  if (race.lapsDone >= room.laps) {
    race.finishMs = Math.round(now - race.raceStart);
    phase = 'done';
    socket.emit('finish', { ms: race.finishMs });
    hud.message(`CHEGADA! ${formatTime(race.finishMs)}`, 0, true);
  } else {
    const label = race.lapsDone === room.laps - 1 ? 'ÚLTIMA VOLTA' : `VOLTA ${race.lapsDone + 1}`;
    hud.message(`${label} · ${formatTime(lapMs)}${valid ? (isBest ? ' ★' : '') : ' ✗'}`, 2200, true);
  }
}

function lapSaved(res, lapMs) {
  guide.shownAt = -1e9;
  guideSay('lap', `Volta completa! Cada volta válida vale XP na temporada. ${KB('Esc', 'Start', 'rt')} abre a pausa.`, 7000);
  if (res?.xp) gotXp(res.xp);
  if (res?.passed?.length) {
    for (const n of res.passed) post.passed.add(n);
    xpQ.push([`⚡ Você passou ${res.passed.slice(0, 2).join(' e ')}${res.passed.length > 2 ? ` e mais ${res.passed.length - 2}` : ''}!`, 'lvl', 3000]);
    pumpXp();
  }
  if (!res?.saved) {
    if (res?.reason === 'invalid') toast(res.why ? `volta não validada: ${res.why}` : 'volta inválida: não vale recorde', 'bad', 3200);
    if (res?.reason === 'review') toast('recorde em análise: um admin confere e libera', 'lvl', 4200);
    return;
  }
  if (res.pb) {
    C.mine = lapMs;
    if (res.medal) C.medal = res.medal;
  }
  if (res.record) { C.record = lapMs; toast('🏆 NOVO RECORDE DA PISTA!', 'good', 3500); }
  else if (res.pb) toast(`RECORDE PESSOAL${res.medal ? ' · MEDALHA DE ' + MEDALS[res.medal] : ''}`, 'good', 3000);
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
      const mesh = mkCar(def, { paint: p.paint, number: p.number, plate: p.plate });
      const tag = nameTag(`${p.number ? '#' + p.number + ' ' : ''}${p.name}${p.title ? ' · ' + p.title : ''}`, p.tag || '#ffffff');
      tag.position.y = mesh.userData.height + 1.2;
      mesh.add(tag);
      scene.add(mesh);
      r = { mesh, car: p.car, name: p.name, color: p.paint || def.color, m: carMass(def.dimensions), rr: carReach(def.dimensions), x: 0, y: 0, z: 0, h: 0, v: 0, tx: 0, ty: 0, tz: 0, th: 0, tv: 0, seen: false };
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
  if (e.code === 'KeyR' && phase === 'racing') respawn();
  if (e.code === 'KeyC') { if (replay) { replay.dir.shot = (replay.dir.shot + 1) % 3; replay.dir.shotT = 0; replay.dir.tv = null; } else camMode = (camMode + 1) % 2; }
  if (e.code === 'KeyB') setBrakeHelp(!brakeHelp);
  if (e.code === 'KeyF') { setGhost(ghostSel === 'none' ? (localStorage.getItem(ghostKey + '.last') || 'best') : 'none'); ghostOptions(); }
  if (replay && (e.code === 'Escape' || e.code === 'Enter')) { stopReplay(); e.preventDefault(); e.stopImmediatePropagation(); return; }
  if (!postEl.classList.contains('hidden')) {
    if (!post.done) { if (e.key === 'Enter' || e.key === 'Escape' || e.code === 'Space') { post.fast = true; e.preventDefault(); } }
    else if (e.key === 'Escape') { postNext(); e.preventDefault(); }
    else if (e.key === 'Enter') {
      const b = document.activeElement?.closest?.('#post button');
      (b || $('pp-again').classList.contains('hidden') ? (b || $('pp-mission')) : $('pp-again')).click();
      e.preventDefault();
    }
    e.stopImmediatePropagation(); return;
  }
  if (e.key === 'Escape') {
    e.stopImmediatePropagation();
    if (paused) closePause();
    else if (overlay.classList.contains('hidden') && phase !== 'error') openPause();
    else wipeTo('/');
    return;
  }
  if (paused) return;
  if (e.code === 'KeyM') { engine.toggle(); sfx.music.sync(); }
  if (e.code === 'KeyN') sfx.music.next();
  if (e.code === 'KeyG') {
    renderer.shadowMap.enabled = !renderer.shadowMap.enabled;
    localStorage.setItem('racers.shadows', renderer.shadowMap.enabled ? '1' : '0');
    scene.traverse((o) => { if (o.material) [].concat(o.material).forEach(m => (m.needsUpdate = true)); });
  }
  engine.start();
});
addEventListener('keyup', (e) => { if (KEYMAP[e.code]) keys[KEYMAP[e.code]] = false; });
addEventListener('blur', () => { for (const k in keys) keys[k] = false; });

function respawn() {
  phys.respawn();
  if (judge.respawned()) flagInvalid();
}
function flagInvalid() {
  const f = $('h-flag');
  f.textContent = `VOLTA INVÁLIDA · ${judge.reason}`;
  f.classList.remove('hidden');
}
// ------------------------------------------------------------------ volta guiada (primeira corrida: ?guide=1)
const GUIDE = new URLSearchParams(location.search).get('guide') === '1';
const KB = (kb, pd, cls = '') => `<kbd class="k-kb">${kb}</kbd><kbd class="k-pad pad-b ${cls}">${pd}</kbd>`;
const guide = { seen: new Set(), t: 0, off: 0, shownAt: -1e9, timer: 0 };
/** Mostra uma dica uma única vez; espera a anterior ficar pelo menos 3,5 s na tela. */
function guideSay(id, html, ms = 6500) {
  if (!GUIDE || guide.seen.has(id) || performance.now() - guide.shownAt < 3500) return;
  guide.seen.add(id);
  guide.shownAt = performance.now();
  const el = $('guide');
  el.innerHTML = `<small>Volta guiada</small><div>${html}</div>`;
  el.classList.remove('hidden', 'pop'); void el.offsetWidth; el.classList.add('pop');
  clearTimeout(guide.timer);
  guide.timer = setTimeout(() => el.classList.add('hidden'), ms);
  sfx.tick();
}
function guideTick(dt) {
  if (!GUIDE || phase !== 'racing' || paused) return;
  guide.t += dt;
  guideSay('drive', `${KB('↑', 'RT', 'rt')} acelera · ${KB('←→', '◉')} esterça · ${KB('↓', 'LT', 'rt')} freia`, 7000);
  if (guide.t > 4 && !H.brake.classList.contains('hidden'))
    guideSay('brake', `Apareceu <b>FREIE</b>: segure ${KB('↓', 'LT', 'rt')} até o aviso sumir. Frear antes da curva é mais rápido que bater.`);
  guide.off = (!phys.onRoad || phys.wallHit > 0) ? guide.off + dt : 0;
  if (guide.off > 1.2) guideSay('reset', `Saiu da pista ou bateu? ${KB('R', 'Y', 'py')} põe o carro de volta na pista.`);
  if (guide.t > 24) guideSay('hand', `${KB('Espaço', 'A', 'pa')} é o freio de mão: ajuda nas curvas bem fechadas.`);
  if (guide.t > 40) guideSay('ghost', `Na próxima corrida, o <b>fantasma</b> mostra a sua melhor volta para você correr contra ela.`);
}

function setBrakeHelp(v) {
  brakeHelp = v;
  localStorage.setItem('racers.brakehelp', v ? '1' : '0');
  $('o-brake').checked = v;
  if (phase === 'racing') toast(v ? 'indicador de frenagem ligado' : 'indicador de frenagem desligado', 'good', 1400);
}
$('o-brake').checked = brakeHelp;
$('o-brake').onchange = (e) => setBrakeHelp(e.target.checked);
$('o-catchup').onchange = (e) => socket.emit('opts', { catchup: e.target.checked });
$('o-tod').onchange = (e) => socket.emit('opts', { tod: e.target.value });
$('o-weather').onchange = (e) => socket.emit('opts', { weather: e.target.value });
$('o-cycle').onchange = (e) => socket.emit('opts', { cycle: e.target.checked });
function syncAtmoOpts() {
  const a = room.atmo || {}, isHost = mySid && room.host === mySid, fixed = !!room.challenge || GUIDE;
  $('o-atmo').classList.toggle('hidden', GUIDE);
  $('o-tod').value = a.tod || 'auto'; $('o-weather').value = a.weather || 'auto'; $('o-cycle').checked = a.cycle !== false;
  for (const id of ['o-tod', 'o-weather', 'o-cycle']) $(id).disabled = !isHost || fixed || !(room.state === 'lobby' || room.state === 'finished');
  $('o-atmo-note').textContent = room.challenge ? 'desafio: sempre de dia e com sol' : !isHost ? 'quem escolhe é o anfitrião'
    : (a.weather === 'chuva' || a.weather === 'tempestade') ? 'pista molhada: freie antes' : '';
}

// controle (Xbox/PlayStation/genérico): RT acelera, LT freia/ré, analógico esquerdo esterça,
// A = freio de mão, Y = volta à pista, B = câmera, Start = largar
const padPrev = {};
// ?bot=1: piloto automático simples (testes): mira 14 m à frente e freia pelo indicador de frenagem
const BOT = new URLSearchParams(location.search).get('bot') === '1';
function botInput() {
  if (phase !== 'racing') return {};
  const i = (phys.idx + Math.ceil(14 / (track.length / track.N))) % track.N, q = track.samples[i];
  let d = Math.atan2(q.x - phys.pos.x, q.z - phys.pos.z) - phys.heading;
  d = Math.atan2(Math.sin(d), Math.cos(d));
  const brk = needBrake(track, speeds, phys);
  return { throttle: brk ? 0 : 1, brake: brk ? 1 : 0, steer: Math.max(-1, Math.min(1, d * 2.5)) };
}
const gamepad = () => [...(navigator.getGamepads?.() || [])].find(g => g && g.mapping === 'standard') ||
                      [...(navigator.getGamepads?.() || [])].find(Boolean);
/** Botões de "um toque" do controle na pilotagem: Start = pausa, Y = volta à pista, B = câmera, X = fantasma. */
function padEdges() {
  const gp = gamepad();
  if (!gp) return;
  const on = (i) => !!gp.buttons[i] && (gp.buttons[i].pressed || gp.buttons[i].value > 0.5);
  const act = !menuOpen() && !replay;
  for (const i of [1, 2, 3, 9]) {
    const now = on(i), was = padPrev[i];
    padPrev[i] = now;
    if (!now || was || !act) continue;
    if (i === 9 && phase !== 'lobby' && phase !== 'connecting' && phase !== 'error') openPause();
    if (i === 3 && phase === 'racing') respawn();
    if (i === 1) camMode = (camMode + 1) % 2;
    if (i === 2) { setGhost(ghostSel === 'none' ? (localStorage.getItem(ghostKey + '.last') || 'best') : 'none'); ghostOptions(); }
  }
}
function readInput() {
  if (BOT) return botInput();
  if (touch.active && !menuOpen()) return touch;           // celular: controles na tela
  const pad = gamepad();
  // com um menu aberto o controle navega no menu (não pilota)
  if (!pad || menuOpen()) return keys;
  const b = (i) => pad.buttons[i] ? pad.buttons[i].value || (pad.buttons[i].pressed ? 1 : 0) : 0;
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
  atmos.configure(GUIDE ? GUIDE_ATMO : room.atmo);
  syncAtmoOpts();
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
  $('o-car').disabled = !(room.state === 'lobby' || room.state === 'finished') || !!room.challenge;
  $('o-catchup-l').classList.toggle('hidden', room.solo || !!room.challenge);
  $('o-catchup').checked = !!room.catchup;
  $('o-catchup').disabled = !isHost;
  const tg = C.medals || {};
  const won = ['gold', 'silver', 'bronze'].find(m => C.mine != null && C.mine <= tg[m]);
  $('o-medals').innerHTML = tg.gold ? ['gold', 'silver', 'bronze'].map(m =>
    `<div><span class="medal ${m}"></span>${MEDALS[m]}<b class="mono" style="font-size:17px">${formatTime(tg[m])}</b></div>`).join('') +
    `<div>Seu melhor<b class="mono" style="font-size:17px">${won ? `<span class="medal ${won}"></span>` : ''}${C.mine != null ? formatTime(C.mine) : '—'}</b></div>` +
    `<div>Recorde<b class="mono" style="font-size:17px">${C.record != null ? formatTime(C.record) : '—'}</b></div>` : '';
  $('o-xp').innerHTML = `<span>◆ Temporada</span><b>Nível ${SEASON.level}</b>` +
    `<div class="xpbar"><i style="width:${Math.min(100, 100 * SEASON.into / SEASON.need)}%"></i></div>` +
    (SEASON.gain ? `<span class="gain">+${SEASON.gain} XP nesta sessão</span>` : '');
  $('o-replay').innerHTML = (tape.frames.length > 40 ? '<button class="btn" data-rp="race"><span>▶ Replay da corrida</span></button>' : '') +
    (sessionBest ? '<button class="btn" data-rp="lap"><span>▶ Replay da melhor volta</span></button>' : '');
  $('o-replay').querySelectorAll('[data-rp]').forEach(b => b.onclick = () => startReplay(b.dataset.rp));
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
  if (e.key === 'Enter' && !overlay.classList.contains('hidden') && !$('o-start').disabled && !['o-car', 'o-ghost'].includes(document.activeElement?.id)
      && !document.activeElement?.closest?.('#o-replay')) $('o-start').click();
});
$('o-menu').onclick = (e) => { e.preventDefault(); wipeTo('/'); };

// ------------------------------------------------------------------ menu de pausa
const pauseEl = $('pause'), postEl = $('post');
let paused = null;          // { t0, frozen } — no treino o tempo para; online o carro só freia
const menuOpen = () => !!paused || !overlay.classList.contains('hidden') || !postEl.classList.contains('hidden');
// celular: controles na tela só quando dá para pilotar (sem menu, pausa ou replay por cima)
const tui = initTouch();
addEventListener('pointerdown', () => engine.start());
function touchUi() {
  tui?.show(!menuOpen() && !replay && (phase === 'racing' || phase === 'countdown' || phase === 'lobby' || phase === 'done'));
}
function renderPause() {
  const solo = room.solo, host = room.host === mySid;
  $('ps-note').textContent = paused?.frozen ? 'Treino pausado: o cronômetro parou.'
    : solo ? 'A largada está em andamento.'
    : 'Corrida online não pausa: seu carro freia sozinho enquanto este menu estiver aberto.';
  $('ps-restart').classList.toggle('hidden', !solo || phase === 'spectating');
  $('ps-grid').classList.toggle('hidden', !host || !['countdown', 'racing'].includes(phase));
  $('ps-cam').textContent = camMode === 0 ? 'de fora' : 'capô';
  $('ps-brake').textContent = brakeHelp ? 'ligado' : 'desligado';
  $('ps-ghost').textContent = ghostSel === 'none' ? 'desligado' : 'ligado';
  $('ps-sound').textContent = localStorage.getItem('racers.muted') === '1' ? 'desligado' : 'ligado';
  $('ps-music').textContent = sfx.music.isOn() ? 'ligada' : 'desligada';
  $('ps-engine-b').classList.toggle('hidden', !engine.isCombustion);
  $('ps-engine').textContent = engine.useSamples ? 'gravado' : 'sintético';
  $('ps-next').classList.toggle('hidden', !sfx.music.hasFiles());
  $('ps-song').textContent = sfx.music.title() ? `· ${sfx.music.title()}` : '';
  $('ps-quit').querySelector('span').textContent = paused?.confirmQuit ? 'Confirmar: sair da corrida' : 'Sair para o menu';
}
function openPause() {
  if (paused || replay || phase === 'error' || phase === 'connecting') return;
  const frozen = room.solo && phase === 'racing';
  paused = { t0: performance.now(), frozen, confirmQuit: false };
  if (frozen) socket.emit('pause');
  renderPause();
  pauseEl.classList.remove('hidden');
  sfx.open();
  pauseEl.querySelector('[data-p="resume"]').focus();
  pauseEl.querySelector('[data-p="resume"]').classList.add('pfocus');
}
function closePause(silent = false) {
  if (!paused) return;
  const d = performance.now() - paused.t0;
  if (paused.frozen) {
    // o tempo parado não conta: empurra os relógios da volta, da corrida e da largada
    race.lapStart += d; race.raceStart += d;
    if (launch.until) launch.until += d;
    if (lastSecShow) lastSecShow += d;
    if (!silent) socket.emit('resume');
  }
  paused = null;
  pauseEl.classList.add('hidden');
  document.querySelectorAll('.pfocus').forEach(x => x.classList.remove('pfocus'));
  if (!silent) sfx.close();
  clock.getDelta();
}
pauseEl.querySelectorAll('[data-p]').forEach(b => b.onclick = () => {
  const a = b.dataset.p;
  if (a === 'resume') closePause();
  else if (a === 'restart') { closePause(true); socket.emit('restart'); }
  else if (a === 'grid') { closePause(true); socket.emit('abort'); }
  else if (a === 'cam') camMode = (camMode + 1) % 2;
  else if (a === 'brake') setBrakeHelp(!brakeHelp);
  else if (a === 'ghost') { setGhost(ghostSel === 'none' ? (localStorage.getItem(ghostKey + '.last') || 'best') : 'none'); ghostOptions(); }
  else if (a === 'sound') { engine.toggle(); sfx.music.sync(); }
  else if (a === 'music') sfx.music.toggle();
  else if (a === 'engine') engine.setSamples(!engine.useSamples);
  else if (a === 'nextsong') sfx.music.next();
  else if (a === 'quit') {
    if (phase === 'racing' && !room.solo && !paused.confirmQuit) { paused.confirmQuit = true; sfx.error(); }
    else { sfx.back(); wipeTo('/'); }
  }
  if (['cam', 'brake', 'ghost', 'sound', 'music', 'nextsong', 'engine'].includes(a)) sfx.toggle();
  if (paused) renderPause();
});

/** O anfitrião cancelou a corrida ("Voltar para a sala"): todo mundo volta para o grid. */
function backToGrid() {
  countdownSeq++;
  phase = 'lobby';
  resetRace();
  fly = null;
  document.body.classList.remove('cine');
  $('intro').classList.add('hidden');
  $('lights').className = 'lights hidden';
  hud.show(false); hud.message('');
  postEl.classList.add('hidden');
  gridSids = [];
  placeOnGrid();
  overlay.classList.remove('hidden');
  renderOverlay();
}

// ------------------------------------------------------------------ controle nos menus da corrida
useSpatial({ scope: null });
pad.handler = (b) => {
  if (replay) {
    if (b === 'b' || b === 'start') stopReplay();
    else if (b === 'x' || b === 'a') { replay.dir.shot = (replay.dir.shot + 1) % 3; replay.dir.shotT = 0; replay.dir.tv = null; }
    return true;
  }
  if (!postEl.classList.contains('hidden')) {
    if (!post.done) { if (['a', 'b', 'start'].includes(b)) post.fast = true; return true; }
    if (b === 'b') { postNext(); return true; }
    if (b === 'start') { $('pp-again').classList.contains('hidden') ? postNext() : postAgain(); return true; }
    return false;   // direcional + A: navegação espacial pelos botões
  }
  if (paused) { if (b === 'start' || b === 'b') { closePause(); return true; } return false; }
  if (!overlay.classList.contains('hidden')) {
    if (b === 'start') { if (!$('o-start').disabled) $('o-start').click(); return true; }
    return b === 'b';     // B no grid não faz nada (sair é pelo botão "Menu")
  }
  return true;
};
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
  const was = room.state;
  room = r;
  if (r.state === 'lobby' && ['countdown', 'racing'].includes(was) && ['countdown', 'racing', 'done'].includes(phase)) {
    closePause(true);
    backToGrid();
  }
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
  postEl.classList.add('hidden');
  guideSay('launch', `Quando as luzes apagarem, acelere ${KB('↑', 'RT', 'rt')} na hora certa: largada perfeita dá um empurrão.`, 5500);
  Object.assign(post, { items: [], rewards: [], passed: new Set(), lv0: { level: SEASON.level, into: SEASON.into, need: SEASON.need }, raced: true });
  Object.assign(launch, { boost: 1, spin: 0, until: 0, pending: false, thrAt: null });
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
  // largada: acelerar bem no verde dá impulso; quem segurou o acelerador antes patina
  const now = performance.now();
  launch.goAt = now;
  if (launch.thrAt != null) {
    if (now - launch.thrAt < 400) { Object.assign(launch, { boost: 1.35, spin: 0, until: now + 1500 }); toast('LARGADA PERFEITA!'); socket.emit('launch'); }
    else { Object.assign(launch, { boost: 1, spin: 1, until: now + 1300 }); toast('QUEIMOU A LARGADA · PATINOU', 'bad'); }
  } else launch.pending = true;
  const L = $('lights');
  L.classList.add('go');
  beep(880, 0.4);
  setTimeout(() => L.classList.add('hidden'), 1100);
});

// ------------------------------------------------------------------ passe da temporada (XP na tela)
const xpQ = [];
function gotXp(x) {
  if (!x) return;
  SEASON.gain += x.gain || 0;
  if (x.level != null) Object.assign(SEASON, { level: x.level, into: x.into, need: x.need });
  if (x.gain) floatXp(`+${x.gain} XP`);
  if (x.items) post.items.push(...x.items);
  for (const r of x.reward_items || []) if (!post.rewards.some(o => o.id === r.id)) post.rewards.push(r);   // cada recompensa uma vez só
  for (const m of x.missions || []) xpQ.push([m, 'good', 3200]);
  if (x.up) xpQ.push([`◆ NÍVEL ${x.level}!${x.rewards?.length ? ' Ganhou: ' + x.rewards.join(', ') : ''}`, 'lvl', 4200]);
  pumpXp();
  if (!overlay.classList.contains('hidden')) renderOverlay();
}
function pumpXp() {
  // avisos de missão e nível em fila, sem atropelar os da largada/recorde
  if (pumpXp.busy || !xpQ.length) return;
  pumpXp.busy = true;
  const [text, cls, ms] = xpQ.shift();
  setTimeout(() => { toast(text, cls, ms); setTimeout(() => { pumpXp.busy = false; pumpXp(); }, ms + 200); }, 600);
}
function floatXp(text) {
  const el = $('h-xp');
  el.textContent = text; el.style.opacity = 1;
  clearTimeout(floatXp.t); floatXp.t = setTimeout(() => (el.style.opacity = 0), 1800);
}
socket.on('xp', gotXp);

socket.on('results', () => {
  if (phase === 'racing') phase = 'done';
  closePause(true);
  const raced = phase === 'done' && post.raced;
  setTimeout(() => {
    hud.message('');
    if (raced) showPost(); else { overlay.classList.remove('hidden'); renderOverlay(); }
  }, phase === 'done' ? 1500 : 0);
});

// ------------------------------------------------------------------ pós-corrida
const post = { items: [], rewards: [], passed: new Set(), lv0: null, raced: false, fast: false, done: false };
const KIND = { paint: 'Pintura', tag: 'Cor do nome', plate: 'Placa do número', title: 'Título' };
async function showPost() {
  post.raced = false; post.fast = false; post.done = false;
  $('pp-again').classList.toggle('hidden', !room.solo && room.host !== mySid);   // só o anfitrião larga de novo
  $('pp-skip').classList.remove('hidden');
  const me = room.players.find(p => p.sid === mySid);
  const res = room.results.find(r => r.name === me?.name);
  const pos = res?.pos;
  $('pp-pos').innerHTML = room.solo ? '<small>Treino</small>Concluído' : pos ? `${pos}<small>º</small>` : '<small>Não terminou</small>NC';
  $('pp-pos').className = 'post-pos' + (pos === 1 && !room.solo ? ' gold' : '');
  $('pp-sub').textContent = [R.track.name, res?.ms != null ? `tempo ${formatTime(res.ms)}` : null,
    race.best != null ? `melhor volta ${formatTime(race.best)}` : null].filter(Boolean).join(' · ');
  $('pp-passed').innerHTML = post.passed.size ? `⚡ Você passou <b>${[...post.passed].map(escapeHtml).join(', ')}</b> no ranking da pista!` : '';
  // soma itens iguais ("Volta válida ×3")
  const agg = new Map();
  for (const [label, xp] of post.items) { const a = agg.get(label) || { n: 0, xp: 0 }; a.n++; a.xp += xp; agg.set(label, a); }
  const box = $('pp-items');
  box.innerHTML = '';
  $('pp-total').textContent = '0';
  $('pp-rewards').innerHTML = '';
  $('pp-up').classList.add('hidden');
  const lv0 = post.lv0 || { level: SEASON.level, into: SEASON.into, need: SEASON.need };
  $('pp-lv').textContent = lv0.level;
  const bar = $('pp-bar');
  bar.style.transition = 'none'; bar.style.width = `${100 * lv0.into / lv0.need}%`;
  $('pp-into').textContent = `${lv0.into} / ${lv0.need} XP`;
  postEl.classList.remove('hidden');
  sfx.select();
  const wait = (ms) => sleep(post.fast ? 0 : ms);
  await wait(700);
  let total = 0;
  for (const [label, a] of agg) {
    const row = document.createElement('div');
    row.className = 'pp-item';
    row.innerHTML = `<span>${escapeHtml(label)}${a.n > 1 ? ` <small>×${a.n}</small>` : ''}</span><b>+${a.xp}</b>`;
    box.appendChild(row);
    countUp($('pp-total'), total + a.xp, post.fast ? 1 : 300, total);
    total += a.xp;
    sfx.tick();
    await wait(330);
  }
  if (!agg.size) box.innerHTML = '<p class="muted small">Nenhuma volta válida nesta corrida.</p>';
  // barra de nível: enche até o fim a cada nível novo
  await wait(300);
  bar.style.transition = `width ${post.fast ? 0.01 : 0.9}s cubic-bezier(.2,.8,.2,1)`;
  for (let lv = lv0.level; lv < SEASON.level; lv++) {
    bar.style.width = '100%';
    await wait(950);
    $('pp-lv').textContent = lv + 1;
    const up = $('pp-up');
    up.querySelector('b').textContent = lv + 1;
    up.classList.remove('hidden'); up.classList.remove('pop'); void up.offsetWidth; up.classList.add('pop');
    sfx.levelUp();
    bar.style.transition = 'none'; bar.style.width = '0%'; void bar.offsetWidth;
    bar.style.transition = `width ${post.fast ? 0.01 : 0.9}s cubic-bezier(.2,.8,.2,1)`;
    await wait(500);
  }
  bar.style.width = `${100 * SEASON.into / SEASON.need}%`;
  $('pp-into').textContent = `${SEASON.into} / ${SEASON.need} XP`;
  // recompensas: cartas que viram
  for (const r of post.rewards) {
    await wait(450);
    const sw = r.kind === 'paint' ? `<i class="sw" style="background:${r.color}"></i>`
      : r.kind === 'tag' ? `<i class="sw tagsw" style="color:${r.color}">Nome</i>`
      : r.kind === 'plate' ? `<i class="sw platesw" style="background:${r.bg};color:${r.fg}">${C.look?.number || 27}</i>`
      : '<i class="sw titlesw">★</i>';
    const card = document.createElement('div');
    card.className = 'rcard';
    card.innerHTML = `<div class="rc-in"><div class="rc-back">◆</div><div class="rc-front">${sw}<b>${escapeHtml(r.name)}</b><small>${KIND[r.kind] || ''}</small></div></div>`;
    $('pp-rewards').appendChild(card);
    requestAnimationFrame(() => card.classList.add('flip'));
    sfx.reveal();
  }
  if (post.rewards.length) {
    const p = document.createElement('p');
    p.className = 'muted small'; p.textContent = 'Equipe as recompensas no seu Perfil.';
    $('pp-rewards').appendChild(p);
  }
  const show = [...post.rewards].reverse().find(r => r.kind === 'paint' || r.kind === 'plate');
  if (show) showcase(show);
  post.done = true;
  $('pp-skip').classList.add('hidden');
  const first = $('pp-again').classList.contains('hidden') ? $('pp-mission') : $('pp-again');
  first.focus(); first.classList.add('pfocus');
}
/** Recompensa visual nova: o carro aparece com ela, a câmera gira em volta (só prévia: equipar é no Perfil). */
function showcase(r) {
  post.lookBak = { ...C.look };
  C.look = r.kind === 'paint' ? { ...C.look, paint: r.color } : { ...C.look, plate: { bg: r.bg, fg: r.fg } };
  const q = myMesh.quaternion.clone(), p = myMesh.position.clone();
  scene.remove(myMesh);
  myMesh = mkCar(R.cars[carId], myLook());
  myMesh.position.copy(p); myMesh.quaternion.copy(q);
  scene.add(myMesh);
  post.showcase = { t0: performance.now() };
  postEl.classList.add('showcase');
  document.body.classList.add('showcase-on');
  $('pp-preview').classList.remove('hidden');
}
function endShowcase() {
  if (!post.showcase) return;
  post.showcase = null;
  C.look = post.lookBak;
  postEl.classList.remove('showcase');
  document.body.classList.remove('showcase-on');
  $('pp-preview').classList.add('hidden');
  const q = myMesh.quaternion.clone(), p = myMesh.position.clone();
  scene.remove(myMesh);
  myMesh = mkCar(R.cars[carId], myLook());
  myMesh.position.copy(p); myMesh.quaternion.copy(q);
  scene.add(myMesh);
}
function postNext() {
  if (!post.done) { post.fast = true; return; }   // primeiro toque acelera a animação
  endShowcase();
  document.querySelectorAll('.pfocus').forEach(x => x.classList.remove('pfocus'));
  postEl.classList.add('hidden');
  sfx.select();
  overlay.classList.remove('hidden');
  renderOverlay();
}
$('pp-next').onclick = postNext;
function postAgain() {
  postNext();
  if (!$('o-start').disabled) $('o-start').click();
}
$('pp-again').onclick = postAgain;
// próxima missão: o menu abre direto o treino certo para a missão do dia que falta
$('pp-mission').onclick = () => { sfx.select(); wipeTo('/?go=mission'); };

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

// ------------------------------------------------------------------ replay
function startReplay(kind) {
  const lap = kind === 'lap' ? sessionBest : null;
  if (kind === 'race' && tape.frames.length < 2) return;
  if (kind === 'lap' && !lap) return;
  replay = { kind, lap, t: 0, dur: kind === 'race' ? tape.ms : lap.ms, dir: new ReplayDirector(track), prev: null };
  overlay.classList.add('hidden');
  hud.show(false);
  if (ghost) ghost.mesh.visible = false;
  $('replay-bar').classList.remove('hidden');
  $('rp-title').textContent = kind === 'race' ? 'Última corrida' : `Sua melhor volta · ${formatTime(lap.ms)}`;
  document.body.classList.add('cine');
}
function stopReplay() {
  replay = null;
  $('replay-bar').classList.add('hidden');
  document.body.classList.remove('cine');
  camInit = false;
  overlay.classList.remove('hidden');
  renderOverlay();
}
function replayFrame(dt) {
  const Rp = replay;
  Rp.t += dt * 1000;
  if (Rp.t > Rp.dur + 1200) { Rp.t = 0; Rp.prev = null; }
  let me;
  if (Rp.kind === 'race') {
    const f = tape.at(Rp.t);
    me = lerpPose(f.a.me, f.b.me, f.k);
    for (const [sid, r] of remotes) {
      const a = f.a.o[sid], b = f.b.o[sid];
      r.mesh.visible = !!a;
      if (!a) continue;
      const q = lerpPose(a, b, f.k);
      r.mesh.position.set(q[0], q[1], q[2]); r.mesh.rotation.y = q[3];
      animateCar(r.mesh, { speed: q[4], steer: 0, braking: false }, dt);
    }
  } else {
    const g = Rp.lap.at(Math.min(Rp.t, Rp.lap.ms - 1));
    const loc = track.locate(V.g.set(g.x, 0, g.z), Rp.idx ?? -1);
    Rp.idx = loc.idx;
    me = [g.x, loc.point.y, g.z, g.h, 0];
    if (Rp.prev) me[4] = Math.hypot(g.x - Rp.prev[0], g.z - Rp.prev[2]) / Math.max(dt, 1e-3);
    for (const r of remotes.values()) r.mesh.visible = false;
  }
  Rp.prev = me;
  myMesh.visible = true;
  myMesh.position.set(me[0], me[1], me[2]);
  myMesh.rotation.y = me[3];
  animateCar(myMesh, { speed: me[4], steer: 0, braking: false }, dt);
  const cam = Rp.dir.pose(dt, me);
  camera.position.copy(cam.pos);
  camera.lookAt(cam.look);
  if (Math.abs(camera.fov - cam.fov) > 0.1) { camera.fov += (cam.fov - camera.fov) * 0.15; camera.updateProjectionMatrix(); }
  sun.target.position.copy(myMesh.position);
  sun.position.copy(myMesh.position).addScaledVector(SUN_DIR, 250);
  scene.fog.near = FOG.near; scene.fog.far = FOG.far;
  const tSec = performance.now() / 1000;
  sky.tick(tSec);
  for (const f of track.tickers || []) f(tSec);
}

// ------------------------------------------------------------------ horário e clima
const atmoCars = [];
function atmoCar(mesh, speed) {
  const c = mesh.userData.atmoCar ??= { pos: mesh.position, heading: 0, speed: 0, len: mesh.userData.length || 4 };
  c.heading = mesh.rotation.y; c.speed = speed;
  return c;
}
function atmoClock() {
  return (phase === 'racing' || phase === 'done') && race.raceStart ? (performance.now() - race.raceStart) / 1000 : 0;
}
function tickAtmos(dt) {
  atmoCars.length = 0;
  atmoCars.push(atmoCar(myMesh, replay ? 20 : phys.forwardSpeed));
  for (const r of remotes.values()) if (r.mesh.visible) atmoCars.push(atmoCar(r.mesh, r.v ?? 20));
  atmos.update(dt, atmoClock(), camera, myMesh.position, atmoCars);
  phys.grip = 1 - 0.14 * atmos.wet;           // pista molhada segura menos (freio e curva)
  engine.weather(atmos.w.rain, atmos.wet, replay ? 0 : phys.forwardSpeed);
  showClock();
}
atmos.onThunder = (dist) => engine.thunder(dist);
window.racersAtmos = () => ({ hour: +atmos.hour.toFixed(2), ...atmos.w, wet: +atmos.wet.toFixed(2), night: +atmos.night.toFixed(2), lights: +atmos.lights.toFixed(2) });
const WICON = { sol: '☀', nublado: '☁', chuva: '🌧', tempestade: '⛈' };
let clockTxt = '';
function showClock() {
  const h = atmos.hour, w = atmos.w;
  const night = atmos.night > 0.6;
  const icon = w.storm > 0.5 ? WICON.tempestade : w.rain > 0.15 ? WICON.chuva : w.cover > 0.6 ? WICON.nublado : night ? '☾' : WICON.sol;
  const txt = `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.floor((h % 1) * 60)).padStart(2, '0')} ${icon}`;
  if (txt !== clockTxt) { clockTxt = txt; setText($('h-clock'), txt); }
}

// ------------------------------------------------------------------ laço principal
const clock = new THREE.Clock();
function adaptQuality(dt) {
  if (document.hidden || dt >= 0.1) return;       // aba escondida ou engasgo isolado não contam
  quality.acc += dt; quality.n++;
  if (quality.acc < 2) return;
  const avg = quality.acc / quality.n;
  quality.acc = 0; quality.n = 0;
  let pr = quality.pr;
  if (avg > 1 / 45 && pr > PR_MIN) { pr = Math.max(PR_MIN, pr - 0.15); quality.good = 0; quality.lockUp = performance.now() + 20000; }
  else if (avg < 1 / 57) { if (++quality.good >= 4 && pr < PR_MAX && performance.now() > quality.lockUp) { pr = Math.min(PR_MAX, pr + 0.1); quality.good = 0; } }
  else quality.good = 0;
  if (pr !== quality.pr) { quality.pr = pr; renderer.setPixelRatio(pr); renderer.setSize(innerWidth, innerHeight); }
}
// vetores de rascunho da câmera (reaproveitados a cada quadro)
const V = { fwd: new THREE.Vector3(), cfwd: new THREE.Vector3(), vdir: new THREE.Vector3(), desired: new THREE.Vector3(),
            look: new THREE.Vector3(), up: new THREE.Vector3(), shake: new THREE.Vector3(), tgt: new THREE.Vector3(),
            g: new THREE.Vector3() };
const H = { delta: $('h-delta'), drift: $('h-drift'), brake: $('h-brake'), draft: $('h-draft') };
const SC = { dir: new THREE.Vector3(), left: new THREE.Vector3() };
const showEl = (el, on) => { if (el.classList.contains('hidden') === on) el.classList.toggle('hidden', !on); };
const otherCars = [];
const STEP = 1 / 120;
let acc = 0;
const camPos = new THREE.Vector3(), camLook = new THREE.Vector3();
let camInit = false;

function frame() {
  const rawDt = clock.getDelta(), dt = Math.min(rawDt, 0.1);
  adaptQuality(rawDt);
  padEdges();
  guideTick(dt);
  pad.active = !!replay || menuOpen();
  sfx.music.duck(paused ? 0.35 : menuOpen() ? 0.6 : 1);
  pad.scope = paused ? pauseEl : !postEl.classList.contains('hidden') ? postEl : overlay;
  if (!paused?.frozen) tickAtmos(dt);
  chunker.update(camera.position, scene.fog ? scene.fog.far : 5000);
  touchUi();
  if (paused?.frozen) {
    // treino pausado: a cena fica parada (só redesenha)
    engine.update(phys, false);
    renderer.render(scene, camera);
    requestAnimationFrame(frame);
    return;
  }
  if (replay) {
    replayFrame(dt);
    engine.update(phys, false);
    renderer.render(scene, camera);
    requestAnimationFrame(frame);
    return;
  }
  const controllable = phase === 'racing' || phase === 'lobby';
  // online com o menu de pausa aberto: o carro freia sozinho
  const raw = paused && phase === 'racing' ? { down: phys.forwardSpeed > 0.5 } :
    controllable ? readInput() : (phase === 'done' ? { down: Math.abs(phys.forwardSpeed) > 8 } : {});
  const now = performance.now();

  // largada: no semáforo o carro está parado, mas o pé no acelerador é registrado
  if (phase === 'countdown') {
    const k = readInput(), thr = k.throttle ?? (k.up ? 1 : 0);
    if (thr > 0.5) { if (launch.thrAt == null) launch.thrAt = now; } else launch.thrAt = null;
  }
  if (phase === 'racing' && launch.pending) {
    const thr = raw.throttle ?? (raw.up ? 1 : 0);
    if (thr > 0.5) {
      launch.pending = false;
      if (now - launch.goAt < 250) { Object.assign(launch, { boost: 1.18, spin: 0, until: now + 1200 }); toast('BOA LARGADA!'); }
    } else if (now - launch.goAt > 250) launch.pending = false;
  }
  if (launch.until && now > launch.until) Object.assign(launch, { boost: 1, spin: 0, until: 0 });

  // vácuo: atrás de outro carro, perto e alinhado, o arrasto cai
  let want = 0;
  if (phase === 'racing' && phys.forwardSpeed > 12) {
    const fx = Math.sin(phys.heading), fz = Math.cos(phys.heading);
    for (const r of remotes.values()) {
      if (!r.seen || !r.mesh.visible || r.tv < 10) continue;
      const dx = r.x - phys.pos.x, dz = r.z - phys.pos.z;
      const ahead = dx * fx + dz * fz, side = Math.abs(dx * fz - dz * fx);
      if (ahead > 3 && ahead < 32 && side < 2.4) want = Math.max(want, 1 - (ahead - 3) / 29);
    }
  }
  draft += (want - draft) * Math.min(1, dt * 3);
  // ajuda para quem está atrás (opcional; desligada no desafio e no treino)
  const catchup = phase === 'racing' && room.catchup && !room.solo && snapPos > 1 ? 1 + Math.min(0.12, (snapPos - 1) * 0.04) : 1;
  const input = { ...raw, boost: launch.boost * catchup, spin: launch.spin, draft };

  // física em passo fixo: mesmo comportamento em qualquer taxa de quadros
  if (phase !== 'spectating' && phase !== 'connecting') {
    acc += dt;
    otherCars.length = 0;
    for (const r of remotes.values()) {
      if (!r.seen || !r.mesh.visible) continue;
      const c = r.col ||= { x: 0, z: 0, m: r.m, r: r.rr };
      c.x = r.x; c.z = r.z;
      otherCars.push(c);
    }
    while (acc >= STEP) { phys.update(STEP, input, otherCars); acc -= STEP; }
    if (phase === 'lobby') {
      // no lobby o carro fica livre, mas preso perto do grid
      const slot = track.gridSlot(Math.max(0, room.players.findIndex(p => p.sid === mySid)));
      if (phys.pos.distanceTo(slot.pos) > 60) phys.place(slot.pos, slot.heading);
    }
    if (phase === 'racing' || phase === 'done') updateProgress();
  }

  if (phase === 'racing') {
    const u = race.progress - race.lapsDone, t = now - race.lapStart;
    rec.push(t, phys, u);
    if (judge.update(dt, phys)) flagInvalid();
    // delta ao vivo contra a referência
    const ref = refLap(), tr = ref?.timeAt(u);
    const del = H.delta;
    if (tr != null && t > 1500) {
      const d = (t - tr) / 1000, cls = 'hud-delta ' + (d <= 0 ? 'ahead' : 'behind');
      setText(del, fmtDelta(d)); if (del.className !== cls) del.className = cls;
    } else setText(del, '');
    if (lastSecShow && now - lastSecShow > 3500 && race.splits.length === 0) { lastSecShow = 0; showSectors([]); }
    // drift
    const ds = drift.update(dt, phys);
    setText(H.drift, drift.score > 150 ? `DRIFT ${(Math.round(drift.score / 10) * 10).toLocaleString('pt-BR')}` : '');
    if (ds === -1) toast('drift perdido', 'bad', 1200);
    else if (ds >= 300) { toast(`+${ds.toLocaleString('pt-BR')} pontos de drift`, 'good', 1600); socket.emit('drift', { score: ds }); }
    // ajudas
    showEl(H.brake, brakeHelp && phys.brakePedal < 0.3 && needBrake(track, speeds, phys));
    showEl(H.draft, draft >= 0.25);
    if (draft >= 0.25) draftTime += dt;
  } else {
    showEl(H.brake, false); showEl(H.draft, false); setText(H.drift, '');
    if (phase !== 'done') setText(H.delta, '');
  }
  if ((phase === 'racing' || phase === 'done') && tape.due(now - race.raceStart)) {
    const o = {};
    for (const [sid, r] of remotes) if (r.seen && r.mesh.visible) o[sid] = [+r.x.toFixed(2), +r.y.toFixed(2), +r.z.toFixed(2), +r.h.toFixed(3), +r.tv.toFixed(1)];
    tape.push(now - race.raceStart, [+phys.pos.x.toFixed(2), +phys.pos.y.toFixed(2), +phys.pos.z.toFixed(2), +phys.heading.toFixed(3), +phys.forwardSpeed.toFixed(1)], o);
  }
  // fantasma
  if (ghost) {
    const g = phase === 'racing' ? ghost.lap.at(now - race.lapStart) : null;
    ghost.mesh.visible = !!g;
    if (g) {
      const loc = track.locate(V.g.set(g.x, 0, g.z), ghost.idx ?? -1);
      ghost.idx = loc.idx;
      ghost.mesh.position.set(g.x, loc.point.y, g.z);
      ghost.mesh.rotation.y = g.h;
      // some quando está colado no seu carro (não atrapalha a visão)
      ghost.mesh.visible = Math.hypot(g.x - phys.pos.x, g.z - phys.pos.z) > 2.5;
    }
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
    target = { pos: V.tgt.set(r.x, r.y, r.z) }; th = r.h; tSpeed = r.tv;
  }
  const fwd = V.fwd.set(Math.sin(th), 0, Math.cos(th));
  let desired, look;
  if (camMode === 0) {
    // de fora: a câmera fica atrás do rumo real do carro, então a derrapagem aparece de lado
    const cfwd = V.cfwd.copy(fwd);
    if (target === phys && phys.vel.lengthSq() > 25) {
      const vdir = V.vdir.copy(phys.vel).setY(0).normalize();
      // só gira a câmera quando o carro está realmente de lado (derrapagem), não numa curva normal
      const side = Math.abs(Math.atan2(phys.lateralSpeed, Math.abs(phys.forwardSpeed)));
      if (vdir.dot(fwd) > 0 && side > 0.08) cfwd.lerp(vdir, Math.min(0.45, (side - 0.08) * 2)).normalize();
    }
    // veículos grandes (picape, caminhão): câmera mais longe e mais alta para não tapar a pista
    const dm = target === phys ? (R.cars[carId].dimensions || {}) : {};
    const bigL = Math.max(0, (dm.length || 4) - 4.2), bigH = Math.max(0, (dm.height || 1.5) - 1.6);
    const back = 7.2 + bigL * 1.3 + bigH * 1.6 + Math.min(1.6, Math.abs(tSpeed) * 0.03) - (target === phys ? phys.ax * 0.05 : 0);
    desired = V.desired.copy(target.pos).addScaledVector(cfwd, -back).add(V.up.set(0, 2.9 + bigH * 1.1, 0));
    look = V.look.copy(target.pos).addScaledVector(fwd, 5).add(V.up.set(0, 1.2 + bigH * 0.8, 0));
  } else {
    const hood = target === phys ? Math.max(1.35, (R.cars[carId].dimensions?.height || 1.5) * 0.88) : 1.35;
    desired = V.desired.copy(target.pos).addScaledVector(fwd, 0.4).add(V.up.set(0, hood, 0));
    look = V.look.copy(target.pos).addScaledVector(fwd, 20).add(V.up.set(0, 1, 0));
  }
  if (post.showcase) {
    // vitrine da recompensa: câmera girando devagar, com o carro à direita da tela (o texto fica à esquerda)
    const k = (performance.now() - post.showcase.t0) / 1000, a = phys.heading + 2.3 + k * 0.22;
    desired = V.desired.copy(phys.pos).add(V.up.set(Math.sin(a) * 6.4, 2.3, Math.cos(a) * 6.4));
    const dir = SC.dir.copy(phys.pos).sub(desired).setY(0).normalize();
    // olha para um ponto à esquerda do carro (esquerda = -(dir × cima)), então o carro fica à direita do quadro
    look = V.look.copy(phys.pos).addScaledVector(SC.left.set(dir.z, 0, -dir.x), 2.4);
    look.y = phys.pos.y + 0.7;
    camPos.copy(desired); camLook.copy(look); camInit = true;
  }
  if (!camInit) { camPos.copy(desired); camLook.copy(look); camInit = true; }
  const ck = camMode === 0 ? 1 - Math.exp(-dt * 7) : 1;
  camPos.lerp(desired, ck); camLook.lerp(look, camMode === 0 ? 1 - Math.exp(-dt * 12) : 1);
  if (target === phys) {
    // tremor: batida forte, zebra e grama (proporcional à velocidade)
    const sp = Math.min(1, Math.abs(phys.forwardSpeed) / 30);
    const sh = (phys.wallHit > 0 ? 0.25 : 0) + (phys.onKerb ? 0.035 * sp : 0) + (!phys.onRoad ? 0.06 * sp : 0) + Math.max(0, sp - 0.7) * 0.012;
    if (sh) camPos.add(V.shake.set((Math.random() - .5) * sh, (Math.random() - .5) * sh, (Math.random() - .5) * sh * 0.5));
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
if (new URLSearchParams(location.search).get('perf') === '1') window.racersPerf = { renderer, scene, camera, sky, atmos, sun, track, quality };
