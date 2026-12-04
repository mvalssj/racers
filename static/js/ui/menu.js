// Lobby em estilo de jogo: telas sem recarregar a página, navegação por teclado e mouse, sons e showroom 3D.
import { Showroom } from './showroom.js';
import { drawTrack } from './trackpreview.js';
import { sfx } from './sfx.js';
import { formatTime } from '../util.js';

const L = window.LOBBY;
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => { const d = document.createElement('div'); d.textContent = s ?? ''; return d.innerHTML; };

const carIds = Object.keys(L.cars);
const trackIds = Object.keys(L.tracks);
let carIdx = Math.max(0, carIds.indexOf(localStorage.getItem('racers.car')));
let trackIdx = Math.max(0, trackIds.indexOf(localStorage.getItem('racers.track')));
const laps = Object.fromEntries(trackIds.map(id => [id, L.tracks[id].laps]));
let flow = null;            // online | solo | garage | records
const stack = [];
let current = null;
let roomFocus = 0, rooms = [];

const showroom = new Showroom($('#showroom'));
showroom.show(L.cars[carIds[carIdx]]);

// ------------------------------------------------------------ telas
const KEYS = {
  home: [['↑↓', 'Navegar'], ['Enter', 'Selecionar']],
  car: [['←→', 'Trocar carro'], ['Enter', 'Confirmar'], ['Esc', 'Voltar']],
  track: [['←→', 'Trocar pista'], ['↑↓', 'Voltas'], ['Enter', 'Largar'], ['R', 'Recordes'], ['Esc', 'Voltar']],
  rooms: [['↑↓', 'Navegar'], ['Enter', 'Entrar'], ['Esc', 'Voltar']],
};

function show(name, push = true) {
  if (push && current) stack.push(current);
  current = name;
  document.body.dataset.screen = name;
  $$('.screen').forEach(s => s.classList.toggle('active', s.dataset.screen === name));
  const sc = $(`.screen[data-screen="${name}"]`);
  const titles = { garage: 'Garagem', records: 'Recordes', online: 'Corrida online', solo: 'Treino livre' };
  $('#crumb').innerHTML = name === 'home' ? '<b>Menu principal</b>'
    : `Menu <span class="accent">/</span> <b>${esc(titles[flow] || '')}</b> <span class="accent">/</span> ${esc(sc.dataset.title)}`;
  $('#keys').innerHTML = (KEYS[name] || []).map(([k, t]) => `<span><kbd>${k}</kbd>${t}</span>`).join('');
  showroom.setOffset(name === 'car' ? 0.2 : name === 'home' ? 0.22 : 0.3);
  showroom.setCarVisible(name !== 'track');
  if (name === 'car') renderCar();
  if (name === 'track') renderTracks();
  if (name === 'rooms') renderRooms();
  if (name === 'home') focusMenu(menuFocus);
}

function back() {
  if (!stack.length) return;
  sfx.back();
  show(stack.pop(), false);
}

// ------------------------------------------------------------ menu principal
const menuBtns = $$('.menu .mbtn');
let menuFocus = 0;
function focusMenu(i) {
  menuFocus = (i + menuBtns.length) % menuBtns.length;
  menuBtns.forEach((b, k) => b.classList.toggle('focus', k === menuFocus));
  $('#mdesc').textContent = menuBtns[menuFocus].dataset.desc;
}
menuBtns.forEach((b, k) => {
  b.addEventListener('mouseenter', () => { if (k !== menuFocus) { sfx.move(); focusMenu(k); } });
  b.addEventListener('click', () => activate(b.dataset.go));
});

function activate(go) {
  sfx.select();
  if (go === 'online' || go === 'solo') { flow = go; show('car'); }
  else if (go === 'garage') { flow = 'garage'; show('car'); }
  else if (go === 'records') { flow = 'records'; show('track'); }
  else if (go === 'rooms') { flow = 'online'; show('rooms'); }
  else if (go === 'challenge') goChallenge();
  else if (go === 'profile') location.href = '/profile';
  else if (go === 'season') location.href = '/season';
  else if (go === 'cup') location.href = L.tournaments.length === 1 ? `/tournaments/${L.tournaments[0].id}` : '/tournaments';
  else if (go === 'logout') location.href = '/logout';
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
  showroom.show(L.cars[carIds[carIdx]]);
  renderCar();
}
$$('[data-car]').forEach(b => b.addEventListener('click', () => changeCar(+b.dataset.car)));
$('#car-ok').addEventListener('click', confirmCar);
function confirmCar() {
  localStorage.setItem('racers.car', carIds[carIdx]);
  sfx.select();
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
}
function changeLaps(d) {
  const id = trackIds[trackIdx];
  laps[id] = Math.max(1, Math.min(20, laps[id] + d));
  sfx.move();
  updateTrack();
}
async function goTrack() {
  if (flow === 'records') { location.href = `/tracks/${trackIds[trackIdx]}`; return; }
  sfx.select();
  const r = await fetch('/api/rooms', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ track: trackIds[trackIdx], laps: laps[trackIds[trackIdx]], solo: flow === 'solo', car: carIds[carIdx] }),
  });
  const data = await r.json();
  if (data.url) location.href = data.url; else sfx.error();
}
$('#tr-go').addEventListener('click', goTrack);
async function goChallenge() {
  if (!L.challenge) return sfx.error();
  const r = await fetch('/api/rooms', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ challenge: 1, solo: true }),
  });
  const data = await r.json();
  if (data.url) location.href = data.url; else sfx.error();
}
$('#tr-rank').addEventListener('click', () => { location.href = `/tracks/${trackIds[trackIdx]}`; });

function animatePreview() {
  if (current === 'track') {
    previewT = (previewT + 0.0016) % 1;
    drawTrack($('#track-preview'), L.tracks[trackIds[trackIdx]], { progress: previewT, lineWidth: 11, glow: true });
  }
  requestAnimationFrame(animatePreview);
}
animatePreview();

// ------------------------------------------------------------ salas
const STATE = { lobby: 'aguardando largada', countdown: 'largando', racing: 'em corrida', finished: 'terminada' };
async function refreshRooms() {
  try { rooms = await (await fetch('/api/rooms')).json(); } catch { return; }
  $('#rooms-count').textContent = rooms.length;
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
  location.href = `/race/${id}?car=${encodeURIComponent(carIds[carIdx])}`;
}
refreshRooms();
setInterval(refreshRooms, 3000);

// ------------------------------------------------------------ teclado
addEventListener('keydown', (e) => {
  if (e.repeat && e.key === 'Enter') return;
  const k = e.key;
  if (k === 'Escape' || k === 'Backspace') { e.preventDefault(); back(); return; }
  if (current === 'home') {
    if (k === 'ArrowDown') { sfx.move(); focusMenu(menuFocus + 1); }
    else if (k === 'ArrowUp') { sfx.move(); focusMenu(menuFocus - 1); }
    else if (k === 'Enter') activate(menuBtns[menuFocus].dataset.go);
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
    else if (k.toLowerCase() === 'r') location.href = `/tracks/${trackIds[trackIdx]}`;
  } else if (current === 'rooms') {
    if (k === 'ArrowDown' && rooms.length) { sfx.move(); roomFocus = (roomFocus + 1) % rooms.length; renderRooms(); }
    else if (k === 'ArrowUp' && rooms.length) { sfx.move(); roomFocus = (roomFocus - 1 + rooms.length) % rooms.length; renderRooms(); }
    else if (k === 'Enter' && rooms[roomFocus]) joinRoom(rooms[roomFocus].id);
  }
});

// som
const muteBtn = $('#btn-mute');
const paintMute = () => { muteBtn.textContent = sfx.isMuted() ? 'Som: desligado' : 'Som: ligado'; };
muteBtn.addEventListener('click', () => { sfx.toggleMute(); paintMute(); });
paintMute();

// tela inicial (ex.: /?tela=garagem)
if (L.screen === 'garagem') { show('home'); flow = 'garage'; show('car'); }
else if (L.screen === 'pista') { show('home'); flow = 'solo'; show('track'); }
else show('home');
