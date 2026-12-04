// Sons de interface e música de menu, tudo sintetizado (sem arquivos). Respeita o "mudo" do jogo (tecla M)
// e a opção de música (racers.music). A música só começa depois do primeiro toque/tecla (regra dos navegadores).
let ctx = null;
const muted = () => localStorage.getItem('racers.muted') === '1';
const musicOn = () => localStorage.getItem('racers.music') !== '0';

function ac() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

function tone(freq, dur, type = 'square', vol = 0.05, slide = 0, delay = 0) {
  if (muted()) return;
  const a = ac();
  if (!a) return;
  const t = a.currentTime + delay;
  const o = a.createOscillator(), g = a.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), t + dur);
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(a.destination);
  o.start(t); o.stop(t + dur);
}

function rev(peak = 190, dur = 0.75, vol = 0.07) {
  if (muted()) return;
  const a = ac();
  if (!a) return;
  const o = a.createOscillator(), o2 = a.createOscillator(), g = a.createGain(), f = a.createBiquadFilter();
  o.type = 'sawtooth'; o2.type = 'square'; f.type = 'lowpass'; f.frequency.value = 800;
  for (const [osc, m] of [[o, 1], [o2, 0.5]]) {
    osc.frequency.setValueAtTime(55 * m, a.currentTime);
    osc.frequency.exponentialRampToValueAtTime(peak * m, a.currentTime + dur * 0.33);
    osc.frequency.exponentialRampToValueAtTime(70 * m, a.currentTime + dur * 0.93);
    osc.connect(f);
  }
  g.gain.setValueAtTime(0.0001, a.currentTime);
  g.gain.exponentialRampToValueAtTime(vol, a.currentTime + 0.05);
  g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + dur);
  f.connect(g).connect(a.destination);
  o.start(); o2.start(); o.stop(a.currentTime + dur + 0.05); o2.stop(a.currentTime + dur + 0.05);
}

// ------------------------------------------------------------ música de menu (synthwave leve, 4 acordes)
const BPM = 96, STEP = 60 / BPM / 4;     // semicolcheias
const CHORDS = [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]];   // Lá menor, Fá, Dó, Sol (MIDI)
const midi = (n) => 440 * Math.pow(2, (n - 69) / 12);
let music = null;

function startMusic() {
  if (music || muted() || !musicOn()) return;
  const a = ac();
  if (!a) return;
  const master = a.createGain();
  master.gain.setValueAtTime(0.0001, a.currentTime);
  master.gain.exponentialRampToValueAtTime(0.055, a.currentTime + 3);
  // eco leve para dar espaço
  const delay = a.createDelay(1), fb = a.createGain(), wet = a.createGain();
  delay.delayTime.value = STEP * 3; fb.gain.value = 0.32; wet.gain.value = 0.35;
  delay.connect(fb).connect(delay); delay.connect(wet).connect(master);
  master.connect(a.destination);
  const noise = a.createBuffer(1, a.sampleRate * 0.2, a.sampleRate);
  const nd = noise.getChannelData(0);
  for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
  music = { master, delay, step: 0, next: a.currentTime + 0.1, noise, timer: 0 };

  const note = (freq, t, dur, type, vol, cutoff, toDelay = false) => {
    const o = a.createOscillator(), g = a.createGain(), f = a.createBiquadFilter();
    o.type = type; o.frequency.value = freq;
    f.type = 'lowpass'; f.frequency.value = cutoff;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + Math.min(0.02, dur / 4));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(f).connect(g).connect(master);
    if (toDelay) g.connect(music.delay);
    o.start(t); o.stop(t + dur + 0.02);
  };
  const schedule = () => {
    while (music && music.next < a.currentTime + 0.25) {
      const s = music.step, t = music.next, bar = Math.floor(s / 16) % 4, i = s % 16;
      const ch = CHORDS[bar];
      // baixo pulsando em colcheias
      if (i % 2 === 0) note(midi(ch[0] - 24), t, STEP * 1.8, 'sawtooth', 0.5, 420);
      // arpejo
      const arp = [0, 1, 2, 1, 2, 0, 1, 2][i % 8];
      if (i % 2 === 1 || i % 4 === 0) note(midi(ch[arp] + 12), t, STEP * 1.4, 'square', 0.12, 1800, true);
      // pad no começo de cada compasso
      if (i === 0) for (const n of ch) { note(midi(n), t, STEP * 16, 'sawtooth', 0.07, 900); note(midi(n) * 1.004, t, STEP * 16, 'sawtooth', 0.05, 900); }
      // bumbo e chimbal
      if (i % 4 === 0) {
        const o = a.createOscillator(), g = a.createGain();
        o.frequency.setValueAtTime(120, t); o.frequency.exponentialRampToValueAtTime(40, t + 0.15);
        g.gain.setValueAtTime(0.8, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
        o.connect(g).connect(master); o.start(t); o.stop(t + 0.25);
      }
      if (i % 4 === 2) {
        const src = a.createBufferSource(), g = a.createGain(), f = a.createBiquadFilter();
        src.buffer = music.noise; f.type = 'highpass'; f.frequency.value = 7000;
        g.gain.setValueAtTime(0.12, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
        src.connect(f).connect(g).connect(master); src.start(t); src.stop(t + 0.06);
      }
      music.step++; music.next += STEP;
    }
  };
  schedule();
  music.timer = setInterval(schedule, 60);
}

function stopMusic(fade = 0.8) {
  if (!music) return;
  const m = music, a = ac();
  music = null;
  clearInterval(m.timer);
  m.master.gain.cancelScheduledValues(a.currentTime);
  m.master.gain.setValueAtTime(Math.max(0.0001, m.master.gain.value), a.currentTime);
  m.master.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + fade);
  setTimeout(() => m.master.disconnect(), fade * 1000 + 100);
}

export const sfx = {
  move: () => tone(880, 0.05, 'square', 0.025),
  select: () => { tone(520, 0.08, 'square', 0.04, 500); tone(1040, 0.1, 'square', 0.035, 0, 0.06); },
  back: () => tone(500, 0.1, 'triangle', 0.05, -260),
  error: () => tone(160, 0.2, 'sawtooth', 0.04),
  tick: () => tone(1320, 0.04, 'square', 0.02),
  levelUp: () => { [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.22, 'square', 0.045, 0, i * 0.09)); tone(1568, 0.5, 'triangle', 0.05, 0, 0.36); },
  reveal: () => { tone(300, 0.25, 'sawtooth', 0.03, 900); tone(1200, 0.3, 'triangle', 0.04, 0, 0.18); },
  rev: () => rev(),
  bigRev: () => rev(260, 1.3, 0.09),
  toggleMute() {
    localStorage.setItem('racers.muted', muted() ? '0' : '1');
    if (muted()) stopMusic(0.2); else sfx.music.wanted && startMusic();
    return muted();
  },
  isMuted: muted,
  music: {
    wanted: false,
    /** Pede a música (começa no primeiro gesto do usuário, se ainda não puder tocar). */
    want() {
      this.wanted = true;
      const go = () => { if (this.wanted) startMusic(); };
      if (ctx && ctx.state === 'running') go();
      for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, go, { once: true });
      addEventListener('gamepadconnected', go, { once: true });
    },
    stop() { this.wanted = false; stopMusic(); },
    toggle() {
      localStorage.setItem('racers.music', musicOn() ? '0' : '1');
      if (musicOn()) { this.wanted = true; startMusic(); } else stopMusic();
      return musicOn();
    },
    isOn: musicOn,
  },
};
