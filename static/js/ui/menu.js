// Lobby em estilo de jogo: hub com botão principal "inteligente", blocos, painel ao vivo, showroom 3D,
// transições, música, controle (gamepad) e primeiro acesso. Telas sem recarregar a página.
import { Showroom } from './showroom.js';
import { drawTrack } from './trackpreview.js';
import { sfx } from './sfx.js';
import { pad, pick } from './pad.js';
import { wipeTo, wipeIn } from './fx.js';
import { formatTime } from '../util.js';
import { preloadCarModel } from '../car.js';
import { MOBILE } from '../perf.js';

const L = window.LOBBY;
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => { const d = document.createElement('div'); d.textContent = s ?? ''; return d.innerHTML; };

wipeIn();
const carIds = Object.keys(L.cars);
const trackIds = Object.keys(L.tracks);
let carIdx = Math.max(0, carIds.indexOf(localStorage.getItem('racers.car')));
let trackIdx = Math.max(0, trackIds.indexOf(localStorage.getItem('racers.track')));
const laps = Object.fromEntries(trackIds.map(id => [id, L.tracks[id].laps]));
let flow = null;            // online | solo | garage | records
const stack = [];
let current = null;
let roomFocus = 0, rooms = [];
let look = { ...(L.look || {}) };

const showroom = new Showroom($('#showroom'));
showroom.show(L.cars[carIds[carIdx]], look).then(async () => {
  // depois que o seu carro aparece: os vizinhos primeiro e, no computador, o resto da garagem em segundo plano
  preloadAround();
  if (MOBILE) return;
  for (const id of carIds) await preloadCarModel(L.cars[id]);
});
showroom.intro();
sfx.music.want();

// ------------------------------------------------------------ telas
// [tecla, botão do controle, texto]
const KEYS = {
  home: [['↑↓←→', '✥', 'Navegar'], ['Enter', 'A', 'Selecionar'], ['', 'Y', 'Avisos'], ['', 'X', 'Música']],
  car: [['←→', '✥', 'Trocar carro'], ['Enter', 'A', 'Confirmar'], ['Esc', 'B', 'Voltar']],
  track: [['←→', '✥', 'Trocar pista'], ['↑↓', '✥', 'Voltas'], ['Enter', 'A', 'Largar'], ['R', 'Y', 'Recordes'], ['Esc', 'B', 'Voltar']],
  rooms: [['↑↓', '✥', 'Navegar'], ['Enter', 'A', 'Entrar'], ['Esc', 'B', 'Voltar']],
};
const PADCLS = { A: 'pa', B: 'pb', X: 'px', Y: 'py' };

function show(name, push = true) {
  if (push && current) stack.push(current);
  current = name;
  document.body.dataset.screen = name;
  $$('.screen').forEach(s => s.classList.toggle('active', s.dataset.screen === name));
  const sc = $(`.screen[data-screen="${name}"]`);
  const titles = { garage: 'Garagem', records: 'Recordes', online: 'Corrida online', solo: 'Treino livre' };
  $('#crumb').innerHTML = name === 'home' ? '<b>Menu principal</b>'
    : `Menu <span class="accent">/</span> <b>${esc(titles[flow] || '')}</b> <span class="accent">/</span> ${esc(sc.dataset.title)}`;
  $('#keys').innerHTML = (KEYS[name] || []).map(([k, p, t]) =>
    `<span class="${k ? '' : 'k-pad'}">${k ? `<kbd class="k-kb">${k}</kbd>` : ''}<kbd class="k-pad ${PADCLS[p] || ''}">${p}</kbd>${t}</span>`).join('');
  showroom.setOffset(name === 'car' ? 0.2 : name === 'home' ? 0.06 : 0.3);
  showroom.setCarVisible(name !== 'track');
  if (name === 'car') renderCar();
  if (name === 'track') renderTracks();
  if (name === 'rooms') renderRooms();
  if (name === 'home') focusHub(hubFocus);
}

function back() {
  if (!$('#notif-pop').classList.contains('hidden')) { toggleBell(false); return; }
  if (!stack.length) return;
  sfx.back();
  show(stack.pop(), false);
}

// ------------------------------------------------------------ hub (botão principal + blocos)
const hubBtns = $$('.hub [data-go]');
let hubFocus = 0;
function focusHub(i) {
  hubFocus = Math.max(0, Math.min(hubBtns.length - 1, i));
  hubBtns.forEach((b, k) => b.classList.toggle('focus', k === hubFocus));
  const b = hubBtns[hubFocus];
  $('#mdesc').textContent = b.id === 'hero' ? (hero?.desc || '') : b.dataset.desc || '';
  if (b.id === 'hero' && hero) prefetchRace(hero.track, hero.car);
}
function moveHub(dir) {
  const next = pick(hubBtns, hubBtns[hubFocus], dir);
  if (next) { sfx.move(); focusHub(hubBtns.indexOf(next)); }
}
hubBtns.forEach((b, k) => {
  b.addEventListener('mouseenter', () => { if (k !== hubFocus) { sfx.move(); focusHub(k); } });
  b.addEventListener('click', () => activate(b.dataset.go));
});

function activate(go) {
  sfx.select();
  if (go === 'quick') quickStart();
  else if (go === 'online' || go === 'solo') { flow = go; show('car'); }
  else if (go === 'garage') { flow = 'garage'; show('car'); }
  else if (go === 'records') { flow = 'records'; show('track'); }
  else if (go === 'rooms') { flow = 'online'; show('rooms'); }
  else if (go === 'challenge') goChallenge();
  else if (go === 'profile') leave('/profile');
  else if (go === 'season') leave('/season');
  else if (go === 'cup') leave(L.tournaments.length === 1 ? `/tournaments/${L.tournaments[0].id}` : '/tournaments');
  else if (go === 'logout') leave('/logout');
}
function leave(url, rev = false) {
  sfx.music.stop();
  if (rev) sfx.bigRev();
  wipeTo(url);
}

// ------------------------------------------------------------ botão principal: a próxima coisa a fazer
let hero = null;
const carName = (id) => L.cars[id] ? `${L.cars[id].brand} ${L.cars[id].model}` : '';
const lastCar = () => carIds[carIdx];
const lastTrack = () => trackIds[trackIdx];
function computeHero() {
  // 1) sala de colega esperando largada
  const open = rooms.find(r => r.state === 'lobby' && r.players.length && !r.players.some(p => p.name === L.me.name));
  if (open) {
    return { kind: 'room', room: open.id, track: open.track, car: lastCar(), k: 'Sala aberta agora',
             t: `Correr com ${open.players[0].name}${open.players.length > 1 ? ` e mais ${open.players.length - 1}` : ''}`,
             s: `${open.track_name} · ${open.laps} voltas · com o ${carName(lastCar())}`,
             desc: 'Tem gente esperando para largar. Entre na sala com o seu carro atual.' };
  }
  // 2) missão do dia que dá para fazer sozinho
  const mh = missionHero();
  if (mh) return mh;
  // 3) desafio da semana sem tempo marcado
  if (L.challenge && !L.challenge.mine) {
    return { kind: 'challenge', track: L.challenge.track, car: L.challenge.car, k: 'Desafio da semana',
             t: `Marque seu tempo no ${L.challenge.track_name}`, s: `com o ${L.challenge.car_name} · até ${L.challenge.end.slice(8, 10)}/${L.challenge.end.slice(5, 7)}`,
             desc: 'Mesma pista e mesmo carro para todo mundo. O ranking zera toda segunda.' };
  }
  // 4) treino no último lugar
  return { kind: 'solo', track: lastTrack(), car: lastCar(), k: 'Continuar', t: `Treino no ${L.tracks[lastTrack()]?.name}`,
           s: `com o ${carName(lastCar())}${L.records[lastTrack()]?.mine ? ` · seu melhor ${formatTime(L.records[lastTrack()].mine)}` : ''}`,
           desc: 'Volta rápida contra o relógio, com o seu último carro.' };
}
function missionHero() {
  const m = (L.season?.missions || []).find(x => x.daily && !x.done) || (L.season?.missions || []).find(x => !x.done);
  if (!m) return null;
  const track = m.track || (m.id === 'featured' ? L.season.featured : lastTrack());
  const car = m.car || lastCar();
  return { kind: 'solo', track, car, k: `Missão ${m.daily ? 'do dia' : 'da semana'} · +${m.xp} XP`, t: m.text,
           s: `${L.tracks[track]?.name} · ${carName(car)} · ${Math.floor(m.progress)}/${m.target}`,
           desc: 'Um treino já preparado com a pista e o carro certos para esta missão.' };
}
/** Desenho da pista (vista de cima) para o fundo dos blocos de jogar. */
function trackSvg(id) {
  const p = L.tracks[id]?.points;
  if (!p?.length) return '';
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const q of p) { x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); z0 = Math.min(z0, q[2]); z1 = Math.max(z1, q[2]); }
  const s = Math.min(92 / (x1 - x0 || 1), 52 / (z1 - z0 || 1)), ox = 50 - (x0 + x1) / 2 * s, oz = 30 - (z0 + z1) / 2 * s;
  const d = p.map((q, i) => `${i ? 'L' : 'M'}${(q[0] * s + ox).toFixed(1)} ${(q[2] * s + oz).toFixed(1)}`).join('') + 'Z';
  return `<svg viewBox="0 0 100 60"><path d="${d}"/></svg>`;
}
const artDone = {};
function renderArt() {
  const want = { online: L.season?.featured || trackIds[0], solo: lastTrack(), challenge: L.challenge?.track };
  for (const [k, id] of Object.entries(want)) {
    const el = document.querySelector(`[data-art="${k}"]`);
    if (el && id && artDone[k] !== id) { artDone[k] = id; el.innerHTML = trackSvg(id); }
  }
  $('#solo-sub').textContent = L.tracks[lastTrack()] ? `${L.tracks[lastTrack()].name}` : 'contra o relógio';
}
function renderHero() {
  renderArt();
  const h = computeHero();
  if (hero && h.k === hero.k && h.t === hero.t && h.s === hero.s) return;
  hero = h;
  $('#hero-k').textContent = h.k;
  $('#hero-t').textContent = h.t;
  $('#hero-s').textContent = h.s;
  if (current === 'home' && hubBtns[hubFocus]?.id === 'hero') $('#mdesc').textContent = h.desc;
}
async function quickStart() {
  const h = hero || computeHero();
  if (h.kind === 'room') { joinRoom(h.room); return; }
  if (h.kind === 'challenge') { goChallenge(); return; }
  localStorage.setItem('racers.car', h.car);
  await createRoom({ track: h.track, laps: L.tracks[h.track]?.laps || 3, solo: true, car: h.car });
}
async function createRoom(body, qs = '') {
  const r = await fetch('/api/rooms', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json();
  if (data.url) leave(qs ? data.url + (data.url.includes('?') ? '&' : '?') + qs : data.url, true); else sfx.error();
}

// pré-carrega o mapa da pista e o modelo do carro (ficam no cache: a corrida abre mais rápido)
const prefetched = new Set();
function prefetchRace(track, car) {
  const urls = [];
  if (track && L.tracks[track]?.map) urls.push(`/api/tracks/${track}/map`);
  const file = L.cars[car]?.model_3d?.file;
  if (file) urls.push(`/content/cars/models/${encodeURIComponent(file)}`);
  for (const u of urls) if (!prefetched.has(u)) { prefetched.add(u); fetch(u, { priority: 'low' }).catch(() => prefetched.delete(u)); }
}

// ------------------------------------------------------------ carro
const STATS = [['speed', 'Velocidade'], ['acceleration', 'Aceleração'], ['handling', 'Curva'], ['grip', 'Aderência']];
function renderCar() {
  const c = L.cars[carIds[carIdx]];
  $('#car-count').textContent = `${String(carIdx + 1).padStart(2, '0')} / ${String(carIds.length).padStart(2, '0')}`;
  $('#car-brand').textContent = c.brand;
  $('#car-model').textContent = c.model + (c.year ? ` ${c.year}` : '');
  $('#car-owner').innerHTML = `Piloto: <b>${esc(c.owner)}</b>${c.nickname ? ` · “${esc(c.nickname)}”` : ''}`;
  $('#car-stats').innerHTML = STATS.map(([k, t]) =>
    `<div class="sb"><span>${t}</span><div class="bar"><i style="width:0"></i></div><b>${c.stats[k]}</b></div>`).join('');
  requestAnimationFrame(() => $$('#car-stats .sb').forEach((el, i) => { el.querySelector('i').style.width = c.stats[STATS[i][0]] * 10 + '%'; }));
  $('#car-story').textContent = c.story;
  $('#car-credit').textContent = c.credit || '';
  $('#car-ok span').textContent = flow === 'garage' ? 'Usar este carro' : 'Confirmar';
}
function changeCar(d) {
  carIdx = (carIdx + d + carIds.length) % carIds.length;
  sfx.rev();
  showroom.show(L.cars[carIds[carIdx]], look);
  renderCar();
  preloadAround();
}
// adianta os modelos dos carros vizinhos (o próximo e o anterior): a troca na garagem fica instantânea
function preloadAround() {
  for (const d of [1, -1, 2]) preloadCarModel(L.cars[carIds[(carIdx + d + carIds.length) % carIds.length]]);
}
$$('[data-car]').forEach(b => b.addEventListener('click', () => changeCar(+b.dataset.car)));
$('#car-ok').addEventListener('click', confirmCar);
function confirmCar() {
  localStorage.setItem('racers.car', carIds[carIdx]);
  $('#garage-sub').textContent = carName(carIds[carIdx]);
  sfx.select();
  renderHero();
  if (flow === 'garage') back();
  else show('track');
}

// ------------------------------------------------------------ pista
let previewT = 0;
function renderTracks() {
  const box = $('#track-cards');
  if (!box.children.length) {
    box.innerHTML = trackIds.map((id, i) => {
      const t = L.tracks[id];
      return `<div class="tcard" data-i="${i}"><canvas></canvas><div class="tname">${esc(t.name)}</div><div class="tunit">${esc(t.unit)}</div></div>`;
    }).join('');
    $$('.tcard', box).forEach(card => {
      const i = +card.dataset.i;
      card.addEventListener('mouseenter', () => { if (i !== trackIdx) { sfx.move(); trackIdx = i; updateTrack(); } });
      card.addEventListener('click', () => { trackIdx = i; updateTrack(); goTrack(); });
    });
  }
  requestAnimationFrame(() => $$('.tcard', box).forEach(card => drawTrack(card.querySelector('canvas'), L.tracks[trackIds[+card.dataset.i]], { lineWidth: 5 })));
  updateTrack();
}
function updateTrack() {
  const id = trackIds[trackIdx], t = L.tracks[id], rec = L.records[id] || {};
  $$('.tcard').forEach((c, i) => c.classList.toggle('focus', i === trackIdx));
  $('#tr-unit').textContent = t.unit;
  $('#tr-name').textContent = t.name;
  $('#tr-len').textContent = (t.length_m / 1000).toFixed(2).replace('.', ',') + ' km';
  $('#tr-laps').textContent = laps[id];
  $('#tr-rec').innerHTML = rec.best ? `${formatTime(rec.best.ms)} <span class="muted small">${esc(rec.best.name)}</span>` : '—';
  const tg = L.medals[id] || {};
  const won = ['gold', 'silver', 'bronze'].find(m => rec.mine && rec.mine <= tg[m]);
  $('#tr-mine').innerHTML = rec.mine ? `${won ? `<span class="medal ${won}"></span>` : ''}${formatTime(rec.mine)}` : '—';
  $('#tr-medals').innerHTML = ['gold', 'silver', 'bronze'].map(m => `<span class="medal ${m}"></span>${formatTime(tg[m])}`).join(' ');
  $('#tr-desc').textContent = t.description;
  const records = flow === 'records';
  $('#tr-go').classList.toggle('hidden', records);
  $('#tr-rank').classList.toggle('primary', records);
  $('#tr-go span').textContent = flow === 'solo' ? 'Treinar' : 'Criar sala';
  localStorage.setItem('racers.track', id);
  if (!records) prefetchRace(id, carIds[carIdx]);
}
function changeLaps(d) {
  const id = trackIds[trackIdx];
  laps[id] = Math.max(1, Math.min(20, laps[id] + d));
  sfx.move();
  updateTrack();
}
async function goTrack() {
  if (flow === 'records') { leave(`/tracks/${trackIds[trackIdx]}`); return; }
  sfx.select();
  await createRoom({ track: trackIds[trackIdx], laps: laps[trackIds[trackIdx]], solo: flow === 'solo', car: carIds[carIdx] });
}
$('#tr-go').addEventListener('click', goTrack);
async function goChallenge() {
  if (!L.challenge) return sfx.error();
  await createRoom({ challenge: 1, solo: true });
}
$('#tr-rank').addEventListener('click', () => leave(`/tracks/${trackIds[trackIdx]}`));

function animatePreview() {
  if (current === 'track') {
    previewT = (previewT + 0.0016) % 1;
    drawTrack($('#track-preview'), L.tracks[trackIds[trackIdx]], { progress: previewT, lineWidth: 11, glow: true });
  }
  requestAnimationFrame(animatePreview);
}
animatePreview();

// ------------------------------------------------------------ ao vivo: salas, quem está online, atividade, avisos
const STATE = { lobby: 'aguardando largada', countdown: 'largando', racing: 'em corrida', finished: 'terminada' };
let notifs = [];
async function refreshLive() {
  let d;
  try { d = await (await fetch('/api/live')).json(); } catch { return; }
  rooms = d.rooms;
  $('#rooms-count').textContent = rooms.length;
  $('#rooms-count').classList.toggle('hidden', !rooms.length);
  $('#rooms-sub').textContent = rooms.length ? `${rooms.length} aberta${rooms.length > 1 ? 's' : ''} agora` : 'nenhuma agora';
  $('#online-n').textContent = d.online.length ? `${d.online.length} online` : '';
  const others = d.online.filter(o => o.name !== L.me.name).length;
  $('#online-sub').textContent = others ? `${others} ${others > 1 ? 'colegas' : 'colega'} online agora` : 'até 12 pilotos';
  $('#online-sub').classList.toggle('live-on', others > 0);
  $('#online-list').innerHTML = d.online.length ? d.online.slice(0, 6).map(o =>
    `<div class="who ${o.racing ? 'racing' : ''}"><i>${esc(o.name[0] || '?')}</i><span><b>${esc(o.name)}</b><small>${esc(o.where)}</small></span>` +
    (o.room ? `<button class="mini" data-join="${o.room}">Entrar</button>` : '') + '</div>').join('')
    : '<p class="muted small">Ninguém mais online agora. Chame os colegas!</p>';
  $$('#online-list [data-join]').forEach(b => b.onclick = () => joinRoom(b.dataset.join));
  $('#feed-list').innerHTML = d.feed.length ? d.feed.map(f =>
    `<p><em>${f.icon}</em>${esc(f.text)} <small>${esc(f.ago)}</small></p>`).join('')
    : '<p class="muted small">Sem novidades nos últimos dias.</p>';
  if (d.notifications.length !== notifs.length) {
    notifs = d.notifications;
    $('#bell-n').textContent = notifs.length;
    $('#bell-n').classList.toggle('hidden', !notifs.length);
    $('#notif-list').innerHTML = notifs.length ? notifs.map(n => `<p>${esc(n.text)}</p>`).join('') : '<p class="muted">Nada novo por aqui.</p>';
  }
  renderHero();
  if (current === 'rooms') renderRooms();
}
function renderRooms() {
  const c = L.cars[carIds[carIdx]];
  $('#rooms-car').textContent = `Você entra com: ${c.brand} ${c.model} (troque na Garagem)`;
  roomFocus = Math.min(roomFocus, Math.max(0, rooms.length - 1));
  $('#rooms-list').innerHTML = rooms.length ? rooms.map((r, i) => `
    <div class="row ${i === roomFocus ? 'focus' : ''}" data-room="${r.id}">
      <div><div class="mono">${esc(r.track_name)}</div>
      <div class="muted small">${r.laps} voltas · ${STATE[r.state]} · ${r.players.map(p => esc(p.name)).join(', ') || 'vazia'}</div></div>
      <div class="mono">${r.players.length}<span class="muted">/12</span></div>
    </div>`).join('') : '<p class="muted">Nenhuma sala aberta agora. Que tal criar uma em “Corrida online”?</p>';
  $$('#rooms-list .row').forEach(row => row.addEventListener('click', () => joinRoom(row.dataset.room)));
}
function joinRoom(id) {
  sfx.select();
  leave(`/race/${id}?car=${encodeURIComponent(carIds[carIdx])}`, true);
}
refreshLive();
setInterval(refreshLive, 4000);

function toggleBell(force) {
  const pop = $('#notif-pop');
  const open = force ?? pop.classList.contains('hidden');
  pop.classList.toggle('hidden', !open);
  sfx[open ? 'open' : 'close']();
  if (open && notifs.length) {
    fetch('/api/notifications/seen', { method: 'POST' });
    $('#bell-n').classList.add('hidden');
  }
}
$('#btn-bell').addEventListener('click', (e) => { e.stopPropagation(); toggleBell(); });
addEventListener('click', (e) => { if (!e.target.closest('#notif-pop')) $('#notif-pop').classList.add('hidden'); });
// avisos que chegaram enquanto o jogador estava fora: abre o sino sozinho uma vez
if (($('#notif-list p:not(.muted)') || null) && !L.onboard) setTimeout(() => toggleBell(true), 1200);

// ------------------------------------------------------------ teclado e controle
addEventListener('keydown', (e) => {
  if (e.repeat && e.key === 'Enter') return;
  if (!$('#onb').classList.contains('hidden')) { onbKey(e.key); return; }
  const k = e.key;
  if (k === 'Escape' || k === 'Backspace') { e.preventDefault(); back(); return; }
  if (k.toLowerCase() === 'm' && e.isTrusted) { sfx.toggleMute(); paintMute(); return; }
  if (current === 'home') {
    const dir = { ArrowDown: 'down', ArrowUp: 'up', ArrowLeft: 'left', ArrowRight: 'right' }[k];
    if (dir) { e.preventDefault(); moveHub(dir); }
    else if (k === 'Enter') activate(hubBtns[hubFocus].dataset.go);
  } else if (current === 'car') {
    if (k === 'ArrowRight') changeCar(1);
    else if (k === 'ArrowLeft') changeCar(-1);
    else if (k === 'Enter') confirmCar();
  } else if (current === 'track') {
    if (k === 'ArrowRight') { sfx.move(); trackIdx = (trackIdx + 1) % trackIds.length; updateTrack(); }
    else if (k === 'ArrowLeft') { sfx.move(); trackIdx = (trackIdx - 1 + trackIds.length) % trackIds.length; updateTrack(); }
    else if (k === 'ArrowUp') changeLaps(1);
    else if (k === 'ArrowDown') changeLaps(-1);
    else if (k === 'Enter') goTrack();
    else if (k.toLowerCase() === 'r') leave(`/tracks/${trackIds[trackIdx]}`);
  } else if (current === 'rooms') {
    if (k === 'ArrowDown' && rooms.length) { sfx.move(); roomFocus = (roomFocus + 1) % rooms.length; renderRooms(); }
    else if (k === 'ArrowUp' && rooms.length) { sfx.move(); roomFocus = (roomFocus - 1 + rooms.length) % rooms.length; renderRooms(); }
    else if (k === 'Enter' && rooms[roomFocus]) joinRoom(rooms[roomFocus].id);
  }
});
// botões extras do controle (o resto vira tecla: setas, Enter, Esc)
pad.handler = (b) => {
  if (b === 'y' && $('#onb').classList.contains('hidden')) { if (current === 'track') leave(`/tracks/${trackIds[trackIdx]}`); else toggleBell(); return true; }
  if (b === 'x') { $('#btn-music').click(); return true; }
  if (b === 'lb' && current === 'car') { changeCar(-1); return true; }
  if (b === 'rb' && current === 'car') { changeCar(1); return true; }
  return false;
};

// som e música
const muteBtn = $('#btn-mute'), musicBtn = $('#btn-music');
function paintMute() {
  muteBtn.textContent = sfx.isMuted() ? 'Som: desligado' : 'Som: ligado';
  musicBtn.classList.toggle('off', !sfx.music.isOn() || sfx.isMuted());
}
muteBtn.addEventListener('click', () => { sfx.toggleMute(); sfx.toggle(); paintMute(); });
musicBtn.addEventListener('click', () => { sfx.music.toggle(); sfx.toggle(); paintMute(); });
paintMute();
// com faixas em content/music/menu: o nome aparece no botão de música e N pula de faixa
sfx.music.onTitle = (t) => { musicBtn.title = `Tocando: ${t} (N = próxima)`; musicBtn.textContent = `♪ ${t.length > 22 ? t.slice(0, 21) + '…' : t}`; };
addEventListener('keydown', (e) => { if (e.code === 'KeyN' && !/INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) sfx.music.next(); });
$('#player-chip').addEventListener('click', (e) => { e.preventDefault(); leave('/profile'); });

// guarda quem entrou por último (o login dá "bem-vindo de volta" e já preenche)
localStorage.setItem('racers.me', JSON.stringify({ name: L.me.name }));

// ------------------------------------------------------------ primeiro acesso
const BASE_PAINTS = [['original', 'Original', null], ['branco', 'Branco Gelo', '#eef0f2'], ['prata', 'Prata', '#a9b1ba'], ['preto', 'Preto', '#16181b']];
let onbStep = 0, onbNum = 1 + Math.floor(Math.random() * 98), onbPaint = 'original', onbPaintFocus = 0;
function onbRender() {
  $$('.onb-step').forEach(s => s.classList.toggle('hidden', +s.dataset.step !== onbStep));
  $('#onb-num').textContent = onbNum;
  $('#onb-paints').innerHTML = BASE_PAINTS.map(([id, name, c], i) =>
    `<button class="paint ${id === onbPaint ? 'sel' : ''} ${i === onbPaintFocus ? 'pfocus' : ''}" data-p="${id}"><i style="background:${c || L.cars[carIds[carIdx]].color}"></i><span>${name}</span></button>`).join('');
  $$('#onb-paints [data-p]').forEach((b, i) => b.onclick = () => { onbPaintFocus = i; setPaint(b.dataset.p); });
  $('#onb-next span').textContent = onbStep === 2 ? 'Ir para a pista' : 'Continuar';
  $('#onb-skip span').textContent = onbStep === 2 ? 'Explorar o menu' : 'Pular';
  look = { ...look, number: onbNum, paint: BASE_PAINTS.find(p => p[0] === onbPaint)[2] };
  showroom.show(L.cars[carIds[carIdx]], look, true);
}
function setPaint(id) { onbPaint = id; sfx.move(); onbRender(); }
function setNum(d) { onbNum = ((onbNum - 1 + d + 99) % 99) + 1; sfx.move(); onbRender(); }
$$('[data-num]').forEach(b => b.onclick = () => setNum(+b.dataset.num));
async function onbSave() {
  await fetch('/profile', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ number: onbNum, paint: onbPaint }) });
}
async function onbNext() {
  sfx.select();
  if (onbStep === 0) await onbSave();
  if (onbStep < 2) { onbStep++; onbRender(); return; }
  onbClose();
  // treino no circuito mais curto
  const t = [...trackIds].sort((a, b) => L.tracks[a].length_m - L.tracks[b].length_m)[0];
  await createRoom({ track: t, laps: 2, solo: true, car: carIds[carIdx] }, 'guide=1');   // volta guiada com dicas
}
function onbClose() {
  localStorage.setItem(`racers.onboarded.${L.me.id}`, '1');
  $('#onb').classList.add('hidden');
}
$('#onb-next').onclick = onbNext;
$('#onb-skip').onclick = async () => { sfx.back(); if (onbStep === 0) await onbSave(); onbClose(); };
function onbKey(k) {
  if (k === 'Enter') onbNext();
  else if (k === 'Escape') $('#onb-skip').click();
  else if (onbStep === 0 && k === 'ArrowLeft') setNum(-1);
  else if (onbStep === 0 && k === 'ArrowRight') setNum(1);
  else if (onbStep === 0 && (k === 'ArrowDown' || k === 'ArrowUp')) {
    onbPaintFocus = (onbPaintFocus + (k === 'ArrowDown' ? 1 : -1) + BASE_PAINTS.length) % BASE_PAINTS.length;
    setPaint(BASE_PAINTS[onbPaintFocus][0]);
  }
}
if (L.onboard && !localStorage.getItem(`racers.onboarded.${L.me.id}`)) {
  $('#onb').classList.remove('hidden');
  onbRender();
}

// ------------------------------------------------------------ início
$('#garage-sub').textContent = carName(carIds[carIdx]);
renderHero();
if (L.screen === 'garagem') { show('home'); flow = 'garage'; show('car'); }
else if (L.screen === 'pista') { show('home'); flow = 'solo'; show('track'); }
else show('home');

// "Próxima missão" no pós-corrida: /?go=mission abre direto o treino da missão que falta
if (new URLSearchParams(location.search).get('go') === 'mission') {
  history.replaceState(null, '', '/');
  const mh = missionHero();
  if (mh) { hero = mh; quickStart(); }
}
