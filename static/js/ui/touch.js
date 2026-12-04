// Controles na tela para celular/tablet.
// Esquerda: arraste o dedo para os lados para esterçar (analógico; a origem acompanha o dedo, então
// inverter a direção é imediato). Direita: acelerador grande, freio e freio de mão. Topo: câmera,
// voltar à pista e pausa (disparam as mesmas teclas do teclado, então tudo funciona igual).
import { MOBILE } from '../perf.js';

const capture = (el, id) => { try { el.setPointerCapture(id); } catch { /* sem captura: segue sem ela */ } };

export const touch = { active: false, throttle: 0, brake: 0, steer: 0, handbrake: false };
const RANGE = 64;     // px de arraste para esterçar tudo

export function initTouch() {
  if (!MOBILE && new URLSearchParams(location.search).get('touch') !== '1') return null;
  document.body.classList.add('mobile');
  const el = document.createElement('div');
  el.id = 'touch';
  el.className = 'touch';
  el.innerHTML = `
    <div class="t-steer" id="t-steer"><div class="t-wheel" id="t-wheel"><i id="t-knob"></i></div><span class="t-tip">arraste para virar</span></div>
    <div class="t-top">
      <button class="t-small" data-key="KeyC" aria-label="Câmera">🎥</button>
      <button class="t-small" data-key="KeyR" aria-label="Voltar à pista">↺</button>
      <button class="t-small" data-key="Escape" data-k="Escape" aria-label="Pausa">❚❚</button>
    </div>
    <button class="t-pedal t-hb" id="t-hb">FREIO<br>DE MÃO</button>
    <button class="t-pedal t-brake" id="t-brake">FREIO</button>
    <button class="t-pedal t-gas" id="t-gas">ACELERA</button>`;
  document.body.appendChild(el);
  const $ = (id) => document.getElementById(id);
  const wake = () => { touch.active = true; };

  // esterço
  const zone = $('t-steer'), wheel = $('t-wheel'), knob = $('t-knob');
  let sid = null, x0 = 0;
  zone.addEventListener('pointerdown', (e) => {
    wake(); sid = e.pointerId; x0 = e.clientX;
    capture(zone, e.pointerId);
    const r = zone.getBoundingClientRect();
    wheel.style.left = (e.clientX - r.left) + 'px'; wheel.style.top = (e.clientY - r.top) + 'px';
    zone.classList.add('on');
    e.preventDefault();
  });
  zone.addEventListener('pointermove', (e) => {
    if (e.pointerId !== sid) return;
    let dx = e.clientX - x0;
    if (dx > RANGE) { x0 = e.clientX - RANGE; dx = RANGE; }
    if (dx < -RANGE) { x0 = e.clientX + RANGE; dx = -RANGE; }
    const s = dx / RANGE;
    touch.steer = -Math.sign(s) * Math.abs(s) ** 1.3;   // esquerda = positivo (igual ao teclado)
    knob.style.transform = `translateX(${dx}px)`;
  });
  const endSteer = (e) => {
    if (e.pointerId !== sid) return;
    sid = null; touch.steer = 0; knob.style.transform = ''; zone.classList.remove('on');
  };
  zone.addEventListener('pointerup', endSteer);
  zone.addEventListener('pointercancel', endSteer);

  // pedais (multitoque: cada dedo segura um botão)
  const hold = (id, on, off) => {
    const b = $(id);
    b.addEventListener('pointerdown', (e) => { wake(); capture(b, e.pointerId); b.classList.add('on'); on(); e.preventDefault(); });
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(ev, () => { b.classList.remove('on'); off(); });
  };
  hold('t-gas', () => { touch.throttle = 1; }, () => { touch.throttle = 0; });
  hold('t-brake', () => { touch.brake = 1; }, () => { touch.brake = 0; });
  hold('t-hb', () => { touch.handbrake = true; }, () => { touch.handbrake = false; });

  // botões de cima: mesma tecla do teclado
  for (const b of el.querySelectorAll('[data-key]')) {
    b.addEventListener('pointerdown', (e) => {
      wake(); e.preventDefault();
      dispatchEvent(new KeyboardEvent('keydown', { code: b.dataset.key, key: b.dataset.k || b.dataset.key.replace('Key', '').toLowerCase(), bubbles: true }));
    });
  }
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  return {
    show(on) {
      if (el.classList.contains('show') === on) return;
      el.classList.toggle('show', on);
      if (!on) { touch.throttle = touch.brake = touch.steer = 0; touch.handbrake = false; }
    },
  };
}
