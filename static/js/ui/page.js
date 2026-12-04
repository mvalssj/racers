// Páginas internas (perfil, temporada, recordes, Copa): transição, controle e atalhos de volta ao menu.
import { useSpatial } from './pad.js';
import { wipeTo, wipeIn } from './fx.js';
import { sfx } from './sfx.js';

wipeIn();
const home = document.body.dataset.home || '/';
const back = () => { sfx.back(); wipeTo(home); };
// controle: navegação espacial pela página; B volta ao menu
useSpatial({ onBack: back });
addEventListener('keydown', (e) => {
  if (e.key === 'Escape' || (e.key === 'Backspace' && !/INPUT|TEXTAREA|SELECT/.test(e.target.tagName))) { e.preventDefault(); back(); }
});
// links internos com cortina
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href]');
  if (!a || a.target || e.ctrlKey || e.metaKey || e.shiftKey || !a.href.startsWith(location.origin) || a.getAttribute('href').startsWith('#')) return;
  e.preventDefault();
  sfx.select();
  wipeTo(a.href);
});
