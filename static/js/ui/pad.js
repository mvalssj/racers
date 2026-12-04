// Controle (Xbox, PlayStation ou genérico) nos menus de todo o jogo.
// Direcional e analógico esquerdo navegam, A confirma, B volta, Start/Select, LB/RB, X/Y.
// Por padrão cada botão vira uma tecla (setas, Enter, Esc): as telas que já funcionam no teclado
// funcionam no controle sem mudar nada. Páginas sem navegação própria usam a navegação espacial
// (vai para o elemento mais próximo na direção apertada).
const BTN = { 0: 'a', 1: 'b', 2: 'x', 3: 'y', 4: 'lb', 5: 'rb', 6: 'lt', 7: 'rt', 8: 'select', 9: 'start',
              12: 'up', 13: 'down', 14: 'left', 15: 'right' };
const KEYS = { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', a: 'Enter', b: 'Escape', start: 'Enter' };
const REPEAT = { up: 1, down: 1, left: 1, right: 1 };

export const pad = {
  active: true,          // false = o jogo está usando o controle para pilotar
  handler: null,         // (ação) => true se tratou; senão vira tecla / navegação espacial
  spatial: false,        // true = setas/A navegam entre os elementos focáveis da página
  scope: null,           // elemento que limita a navegação espacial (ex.: menu de pausa)
  onBack: null,          // B na navegação espacial
  connected: false,
};

const prev = {};
const held = {};
let lastInput = 0;

function gamepad() {
  const list = [...(navigator.getGamepads?.() || [])].filter(Boolean);
  return list.find(g => g.mapping === 'standard') || list[0] || null;
}

function poll() {
  const gp = gamepad();
  if (gp) {
    const now = performance.now();
    const down = {};
    for (const [i, name] of Object.entries(BTN)) {
      const b = gp.buttons[i];
      if (b && (b.pressed || b.value > 0.5)) down[name] = true;
    }
    const ax = gp.axes[0] || 0, ay = gp.axes[1] || 0;
    if (ax < -0.55) down.left = true; else if (ax > 0.55) down.right = true;
    if (ay < -0.55) down.up = true; else if (ay > 0.55) down.down = true;
    for (const name of new Set([...Object.values(BTN), 'up', 'down', 'left', 'right'])) {
      const on = !!down[name];
      if (on && !prev[name]) { held[name] = now + 380; fire(name); }
      else if (on && REPEAT[name] && now >= held[name]) { held[name] = now + 110; fire(name); }
      prev[name] = on;
    }
  }
  requestAnimationFrame(poll);
}

function fire(name) {
  lastInput = performance.now();
  document.body.classList.add('pad');
  if (!pad.active) return;
  if (pad.handler && pad.handler(name)) return;
  if (pad.spatial) { spatial(name); return; }
  const key = KEYS[name];
  if (key) document.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true }));
}

// ------------------------------------------------------------ navegação espacial
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([type=hidden]):not([disabled]), select:not([disabled]), [data-pad]';

export function focusables(root = pad.scope || document) {
  return [...root.querySelectorAll(FOCUSABLE)].filter(el => {
    if (el.closest('.hidden')) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });
}

/** Elemento mais próximo de `from` na direção dir (up/down/left/right). */
export function pick(list, from, dir) {
  if (!from) return list[0];
  const a = from.getBoundingClientRect(), ac = { x: a.left + a.width / 2, y: a.top + a.height / 2 };
  const d = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[dir];
  let best = null, bestS = Infinity;
  for (const el of list) {
    if (el === from) continue;
    const r = el.getBoundingClientRect(), c = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    const vx = c.x - ac.x, vy = c.y - ac.y;
    const along = vx * d[0] + vy * d[1];
    if (along <= 4) continue;
    const across = Math.abs(vx * d[1] - vy * d[0]);
    const s = along + across * 2.2;
    if (s < bestS) { bestS = s; best = el; }
  }
  return best;
}

function setFocus(el) {
  if (!el) return;
  document.querySelectorAll('.pfocus').forEach(x => x.classList.remove('pfocus'));
  el.classList.add('pfocus');
  if (el.tabIndex < 0 && !el.hasAttribute('tabindex')) el.tabIndex = -1;
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
}

function spatial(name) {
  const list = focusables();
  const cur = list.includes(document.activeElement) ? document.activeElement : null;
  if (['up', 'down', 'left', 'right'].includes(name)) {
    // seletor: esquerda/direita trocam a opção
    if (cur && cur.tagName === 'SELECT' && (name === 'left' || name === 'right')) {
      const n = cur.options.length;
      cur.selectedIndex = (cur.selectedIndex + (name === 'right' ? 1 : -1) + n) % n;
      cur.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    if (cur && cur.type === 'number' && (name === 'left' || name === 'right')) {
      name === 'right' ? cur.stepUp() : cur.stepDown();
      cur.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    setFocus(cur ? pick(list, cur, name) || cur : list[0]);
  } else if (name === 'a' || name === 'start') {
    if (!cur) { setFocus(list[0]); return; }
    if (cur.tagName === 'SELECT') {
      cur.selectedIndex = (cur.selectedIndex + 1) % cur.options.length;
      cur.dispatchEvent(new Event('change', { bubbles: true }));
    } else if (cur.tagName === 'INPUT' && !['checkbox', 'radio', 'submit', 'button'].includes(cur.type)) {
      if (cur.form && name === 'start') cur.form.requestSubmit();
      else cur.focus();
    } else cur.click();
  } else if (name === 'b') {
    if (pad.onBack) pad.onBack();
  }
}

/** Liga a navegação espacial (páginas internas, overlays). */
export function useSpatial({ scope = null, onBack = null } = {}) {
  pad.spatial = true; pad.scope = scope; pad.onBack = onBack;
}

// ------------------------------------------------------------ dicas de botões e aviso de conexão
addEventListener('keydown', (e) => { if (e.isTrusted) document.body.classList.remove('pad'); });
addEventListener('mousemove', () => { if (performance.now() - lastInput > 800) document.body.classList.remove('pad'); });
addEventListener('gamepadconnected', (e) => {
  pad.connected = true;
  const t = document.createElement('div');
  t.className = 'pad-toast';
  t.textContent = '🎮 Controle conectado';
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2600);
});
requestAnimationFrame(poll);
