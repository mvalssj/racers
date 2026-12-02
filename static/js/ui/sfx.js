// Sons de interface sintetizados (sem arquivos). Respeita o mesmo "mudo" do jogo (tecla M).
let ctx = null;
const muted = () => localStorage.getItem('racers.muted') === '1';

function ac() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

function tone(freq, dur, type = 'square', vol = 0.05, slide = 0) {
  if (muted()) return;
  const a = ac();
  if (!a) return;
  const o = a.createOscillator(), g = a.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, a.currentTime);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), a.currentTime + dur);
  g.gain.setValueAtTime(vol, a.currentTime);
  g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + dur);
  o.connect(g).connect(a.destination);
  o.start(); o.stop(a.currentTime + dur);
}

export const sfx = {
  move: () => tone(880, 0.05, 'square', 0.025),
  select: () => { tone(520, 0.08, 'square', 0.04, 500); setTimeout(() => tone(1040, 0.1, 'square', 0.035), 60); },
  back: () => tone(500, 0.1, 'triangle', 0.05, -260),
  error: () => tone(160, 0.2, 'sawtooth', 0.04),
  rev: () => {
    // ronco de motor curto ao trocar de carro
    if (muted()) return;
    const a = ac();
    if (!a) return;
    const o = a.createOscillator(), g = a.createGain(), f = a.createBiquadFilter();
    o.type = 'sawtooth'; f.type = 'lowpass'; f.frequency.value = 700;
    o.frequency.setValueAtTime(55, a.currentTime);
    o.frequency.exponentialRampToValueAtTime(190, a.currentTime + 0.25);
    o.frequency.exponentialRampToValueAtTime(70, a.currentTime + 0.7);
    g.gain.setValueAtTime(0.0001, a.currentTime);
    g.gain.exponentialRampToValueAtTime(0.07, a.currentTime + 0.05);
    g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + 0.75);
    o.connect(f).connect(g).connect(a.destination);
    o.start(); o.stop(a.currentTime + 0.8);
  },
  toggleMute() {
    localStorage.setItem('racers.muted', muted() ? '0' : '1');
    return muted();
  },
  isMuted: muted,
};
