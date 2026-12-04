// Tela de abertura: cena 3D ao fundo, "Pressione para começar", login sem atrito e transição para o lobby.
import { startTitleScene } from './titlescene.js';
import { sfx } from './sfx.js';
import { pad, useSpatial } from './pad.js';
import { wipeIn } from './fx.js';

const T = window.TITLE;
const $ = (id) => document.getElementById(id);
const root = $('title-root'), form = $('auth');
wipeIn();

// 3D de fundo (se não der, fica o fundo 2D animado)
const scene = startTitleScene($('title3d'), T.cars || []);
if (scene) $('bg').remove();
else import('./bg.js');
sfx.music.want();

// quem entrou por último: já preenche e dá "bem-vindo de volta"
const lastEmail = localStorage.getItem('racers.lastEmail');
let me = null;
try { me = JSON.parse(localStorage.getItem('racers.me') || 'null'); } catch { /* ignora */ }
if (T.mode === 'login' && lastEmail && !$('email').value) $('email').value = lastEmail;
if (T.mode === 'login' && me?.name && lastEmail) {
  $('welcome').classList.remove('hidden');
  $('welcome').querySelector('b').textContent = me.name.split(' ')[0];
}

function open() {
  if (root.classList.contains('open')) return;
  root.classList.add('open');
  sfx.bigRev();
  setTimeout(() => (($('email').value ? $('password') : $('email')) || $('email')).focus(), 350);
}
if (root.classList.contains('open')) setTimeout(() => (document.querySelector('.auth input:not([value=""])') ? $('password') : form.querySelector('input')).focus(), 200);
$('press')?.addEventListener('click', open);
addEventListener('keydown', (e) => {
  if (!root.classList.contains('open') && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(); }
});

// controle: A/Start abre; dentro do formulário navega entre os campos e o botão
useSpatial({ scope: form, onBack: () => {} });
pad.handler = (b) => {
  if (!root.classList.contains('open')) { if (b === 'a' || b === 'start') open(); return true; }
  return false;
};

// Caps Lock e mostrar senha
const pw = $('password');
const caps = (e) => $('caps').classList.toggle('hidden', !e.getModifierState?.('CapsLock'));
pw.addEventListener('keydown', caps); pw.addEventListener('keyup', caps);
$('eye').addEventListener('click', () => { pw.type = pw.type === 'password' ? 'text' : 'password'; pw.focus(); });

// envio: ronco do motor + cortina, depois manda o formulário
let sending = false;
form.addEventListener('submit', (e) => {
  if (sending) return;
  if (!form.checkValidity()) return;
  e.preventDefault();
  sending = true;
  localStorage.setItem('racers.lastEmail', $('email').value.trim().toLowerCase());
  $('go').querySelector('span').textContent = T.mode === 'login' ? 'Ligando motores…' : 'Emitindo licença…';
  $('go').disabled = true;
  sfx.bigRev();
  sfx.music.stop();
  const w = document.createElement('div');
  w.className = 'wipe';
  document.body.appendChild(w);
  requestAnimationFrame(() => w.classList.add('in'));
  sessionStorage.setItem('racers.wipe', '1');
  setTimeout(() => form.submit(), 650);
});
addEventListener('pageshow', (e) => { if (e.persisted) { sending = false; $('go').disabled = false; } });
