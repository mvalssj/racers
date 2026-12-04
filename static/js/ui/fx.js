// Transições entre telas (cortina inclinada), números que contam e utilidades de animação.

/** Fecha a cortina e navega (a próxima página abre a cortina ao carregar). */
export function wipeTo(url, delay = 0) {
  if (wipeTo.busy) return;
  wipeTo.busy = true;
  setTimeout(() => {
    const w = document.createElement('div');
    w.className = 'wipe';
    document.body.appendChild(w);
    requestAnimationFrame(() => w.classList.add('in'));
    sessionStorage.setItem('racers.wipe', '1');
    setTimeout(() => { location.href = url; }, 420);
  }, delay);
  // se a navegação for cancelada (ex.: voltar do cache), libera de novo
  setTimeout(() => { wipeTo.busy = false; }, 3000);
}

/** Abre a cortina na chegada, se a página anterior fechou. */
export function wipeIn() {
  if (sessionStorage.getItem('racers.wipe') !== '1') return;
  sessionStorage.removeItem('racers.wipe');
  const w = document.createElement('div');
  w.className = 'wipe in';
  document.body.appendChild(w);
  requestAnimationFrame(() => requestAnimationFrame(() => { w.classList.add('out'); }));
  setTimeout(() => w.remove(), 700);
}

/** Conta de `from` até `to` em `ms` (com formatação opcional). */
export function countUp(el, to, ms = 700, from = 0, fmt = (v) => Math.round(v).toLocaleString('pt-BR')) {
  const t0 = performance.now();
  const step = (now) => {
    const k = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - k, 3);
    el.textContent = fmt(from + (to - from) * e);
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

export const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// páginas voltando do histórico (bfcache) não podem ficar com a cortina fechada
addEventListener('pageshow', (e) => { if (e.persisted) document.querySelectorAll('.wipe').forEach(w => w.remove()); });
