// Celular/tablet: qualquer toque coloca o jogo em tela cheia e trava na horizontal.
// (Android/Chrome aceita os dois. iPhone não deixa um site entrar em tela cheia nem travar a rotação:
// lá aparece o aviso para girar o aparelho, e "Adicionar à Tela de Início" abre o jogo sem barras.)
const coarse = matchMedia('(pointer: coarse)').matches && !matchMedia('(pointer: fine)').matches;
if (coarse) {
  document.documentElement.classList.add('is-mobile');
  const go = () => {
    const d = document, el = d.documentElement;
    const inFs = d.fullscreenElement || d.webkitFullscreenElement;
    const lock = () => screen.orientation?.lock?.('landscape').catch(() => {});
    if (inFs) { lock(); return; }
    const req = el.requestFullscreen || el.webkitRequestFullscreen;
    if (!req) return;
    try {
      const p = req.call(el, { navigationUI: 'hide' });
      if (p?.then) p.then(lock).catch(() => {}); else lock();
    } catch { /* navegador recusou: segue normal */ }
  };
  addEventListener('pointerup', go, { capture: true, passive: true });
  addEventListener('touchend', go, { capture: true, passive: true });
}
