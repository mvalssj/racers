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

// ------------------------------------------------------------ sons gravados de interface (static/audio/ui, CC0 Kenney)
// Carregam no primeiro clique/tecla; até lá (ou se falhar) toca a versão sintetizada.
const UI = ['focus', 'select', 'back', 'error', 'toggle', 'open', 'close', 'reveal', 'tick'];
const bufs = {};
let loading = null;
function loadUi() {
  if (loading) return loading;
  const a = ac();
  if (!a) return null;
  loading = Promise.all(UI.map(n => fetch(`/static/audio/ui/${n}.ogg`)
    .then(r => (r.ok ? r.arrayBuffer() : Promise.reject(r.status)))
    .then(b => a.decodeAudioData(b)).then(d => { bufs[n] = d; }).catch(() => {})));
  return loading;
}
for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, () => loadUi(), { once: true });
addEventListener('gamepadconnected', () => loadUi(), { once: true });
/** Toca um som gravado; devolve false se ainda não carregou (aí quem chamou usa o sintetizado). */
function sample(name, vol = 0.5, rate = 1) {
  if (muted()) return true;
  const b = bufs[name];
  if (!b) return false;
  const a = ac();
  const s = a.createBufferSource(); s.buffer = b; s.playbackRate.value = rate;
  const g = a.createGain(); g.gain.value = vol;
  s.connect(g); g.connect(a.destination); s.start();
  return true;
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

// ------------------------------------------------------------ trilha em arquivos (content/music/menu e /race)
// Se houver arquivos para o tipo pedido, eles tocam em ordem aleatória; senão, o menu usa a música sintetizada.
let lists = null;
const loadLists = () => (lists ||= fetch('/api/music', { credentials: 'same-origin' })
  .then(r => (r.ok ? r.json() : {})).catch(() => ({})));
const VOL = { menu: 0.5, race: 0.4 };
const file = { el: null, kind: null, list: [], queue: [], cur: null, duck: 1, fails: 0 };
let onTitle = null;

function fadeOut(el, ms = 700) {
  if (!el) return;
  const v0 = el.volume, t0 = performance.now();
  const id = setInterval(() => {
    const k = Math.min(1, (performance.now() - t0) / ms);
    el.volume = v0 * (1 - k);
    if (k >= 1) { clearInterval(id); el.pause(); el.removeAttribute('src'); el.load(); }
  }, 40);
}
function fileVol() { if (file.el) file.el.volume = Math.min(1, (VOL[file.kind] || 0.5) * file.duck); }
function playEl(el) {
  el.play().catch(() => {
    // navegador bloqueou o som antes do primeiro clique/tecla: tenta de novo no próximo gesto
    const again = () => { if (file.el === el) el.play().catch(() => {}); };
    for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, again, { once: true });
  });
}
function nextFile() {
  if (!file.list.length) return;
  if (!file.queue.length) {
    file.queue = [...file.list].sort(() => Math.random() - 0.5);
    if (file.queue.length > 1 && file.queue[0] === file.cur) file.queue.push(file.queue.shift());   // não repete a última
  }
  const t = file.queue.shift();
  const old = file.el;
  const el = new Audio(t.url);
  el.preload = 'auto';
  file.el = el; file.cur = t;
  fileVol();
  el.onended = () => { if (file.el === el) nextFile(); };
  el.onplaying = () => { file.fails = 0; };
  el.onerror = () => { if (file.el === el && ++file.fails < file.list.length) setTimeout(nextFile, 300); };
  fadeOut(old, 500);
  playEl(el);
  onTitle?.(t.title);
}
function stopFile(ms = 800) {
  fadeOut(file.el, ms);
  file.el = null; file.kind = null; file.cur = null;
}
// ------------------------------------------------------------ ambiente de porto (menu): ondas, gaivotas, apito de navio
let amb = null;
function startAmb() {
  if (amb || muted()) return;
  const a = ac();
  if (!a) return;
  const out = a.createGain(); out.gain.value = 0; out.connect(a.destination);
  out.gain.setTargetAtTime(1, a.currentTime, 1.5);
  // ondas: ruído grave que sobe e desce devagar
  const len = a.sampleRate * 4, buf = a.createBuffer(1, len, a.sampleRate), d = buf.getChannelData(0);
  let last = 0;
  for (let i = 0; i < len; i++) { last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02; d[i] = last * 3.5; }   // ruído marrom
  const src = a.createBufferSource(); src.buffer = buf; src.loop = true;
  const lp = a.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 650;
  const wg = a.createGain(); wg.gain.value = 0.05;
  const lfo = a.createOscillator(); lfo.frequency.value = 0.09;
  const lg = a.createGain(); lg.gain.value = 0.035;
  lfo.connect(lg); lg.connect(wg.gain);
  src.connect(lp); lp.connect(wg); wg.connect(out);
  src.start(); lfo.start();
  const gull = () => {
    const t = a.currentTime;
    for (let k = 0; k < 2 + Math.floor(Math.random() * 2); k++) {
      const o = a.createOscillator(), g = a.createGain(), t0 = t + k * 0.32;
      o.type = 'sine';
      o.frequency.setValueAtTime(1500 + Math.random() * 300, t0);
      o.frequency.exponentialRampToValueAtTime(950, t0 + 0.24);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.012, t0 + 0.04);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.26);
      o.connect(g); g.connect(out); o.start(t0); o.stop(t0 + 0.3);
    }
  };
  const horn = () => {
    const t = a.currentTime, g = a.createGain(), f = a.createBiquadFilter();
    f.type = 'lowpass'; f.frequency.value = 320;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.03, t + 0.4);
    g.gain.setValueAtTime(0.03, t + 2.2);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 3.4);
    for (const fr of [62, 93]) { const o = a.createOscillator(); o.type = 'sawtooth'; o.frequency.value = fr; o.connect(f); o.start(t); o.stop(t + 3.5); }
    f.connect(g); g.connect(out);
  };
  amb = { out, src, lfo, timers: [] };
  const loop = (fn, min, max, first) => {
    const go = () => { if (!amb) return; fn(); amb.timers.push(setTimeout(go, (min + Math.random() * (max - min)) * 1000)); };
    amb.timers.push(setTimeout(go, first * 1000));
  };
  loop(gull, 8, 18, 3);
  loop(horn, 50, 90, 14);
}
function stopAmb(fade = 0.8) {
  if (!amb) return;
  const m = amb, a = ac();
  amb = null;
  m.timers.forEach(clearTimeout);
  m.out.gain.setTargetAtTime(0, a.currentTime, fade / 3);
  setTimeout(() => { try { m.src.stop(); m.lfo.stop(); } catch { /* já parou */ } m.out.disconnect(); }, fade * 1000 + 200);
}

/** Começa a trilha do tipo pedido: arquivos se houver, senão a sintetizada (só no menu). */
async function startAny(kind) {
  if (muted() || !musicOn()) return;
  if (kind === 'menu') startAmb();
  const l = (await loadLists())[kind] || [];
  if (!sfx.music.wanted || sfx.music.kind !== kind || muted() || !musicOn()) return;
  if (l.length) {
    stopMusic(0.3);
    if (file.el && file.kind === kind) { if (file.el.paused) playEl(file.el); return; }
    stopFile(300);
    file.kind = kind; file.list = l; file.queue = []; file.fails = 0;
    nextFile();
  } else if (kind === 'menu') startMusic();
}
function stopAll(fade = 0.8) { stopMusic(fade); stopFile(fade * 1000); stopAmb(fade); }

export const sfx = {
  move: () => sample('focus', 0.35, 0.97 + Math.random() * 0.06) || tone(880, 0.05, 'square', 0.025),
  select: () => sample('select', 0.45) || (tone(520, 0.08, 'square', 0.04, 500), tone(1040, 0.1, 'square', 0.035, 0, 0.06)),
  back: () => sample('back', 0.45) || tone(500, 0.1, 'triangle', 0.05, -260),
  error: () => sample('error', 0.45) || tone(160, 0.2, 'sawtooth', 0.04),
  tick: () => sample('tick', 0.3, 0.95 + Math.random() * 0.15) || tone(1320, 0.04, 'square', 0.02),
  toggle: () => sample('toggle', 0.45) || tone(700, 0.06, 'square', 0.03),
  open: () => sample('open', 0.4) || tone(600, 0.08, 'triangle', 0.04, 300),
  close: () => sample('close', 0.4) || tone(600, 0.08, 'triangle', 0.04, -300),
  levelUp: () => { sample('select', 0.4, 1.2); [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.22, 'triangle', 0.04, 0, i * 0.09)); tone(1568, 0.5, 'triangle', 0.045, 0, 0.36); },
  reveal: () => sample('reveal', 0.5) || (tone(300, 0.25, 'sawtooth', 0.03, 900), tone(1200, 0.3, 'triangle', 0.04, 0, 0.18)),
  rev: () => rev(),
  bigRev: () => rev(260, 1.3, 0.09),
  toggleMute() {
    localStorage.setItem('racers.muted', muted() ? '0' : '1');
    sfx.music.sync();
    return muted();
  },
  isMuted: muted,
  music: {
    wanted: false,
    kind: 'menu',
    /** Pede a música ('menu' ou 'race'); começa no primeiro gesto do usuário, se ainda não puder tocar. */
    want(kind = 'menu') {
      this.wanted = true; this.kind = kind;
      const go = () => { if (this.wanted) startAny(this.kind); };
      go();
      for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, go, { once: true });
      addEventListener('gamepadconnected', go, { once: true });
    },
    stop() { this.wanted = false; stopAll(); },
    toggle() {
      localStorage.setItem('racers.music', musicOn() ? '0' : '1');
      if (musicOn()) { this.wanted = true; startAny(this.kind); } else stopAll(0.4);
      return musicOn();
    },
    /** Reaplica mudo/música depois que alguém mexeu no "som" (tecla M, menu de pausa). */
    sync() {
      if (muted() || !musicOn()) stopAll(0.2);
      else if (this.wanted) startAny(this.kind);
    },
    /** Abaixa a trilha (menus, pausa): 1 = volume normal. */
    duck(x) { if (file.duck !== x) { file.duck = x; fileVol(); } },
    /** Pula para a próxima faixa (só com arquivos). */
    next() { if (file.el) nextFile(); },
    hasFiles: () => !!file.el,
    title: () => file.cur?.title || null,
    /** Estado para conferir se está tocando de verdade (testes). */
    state: () => (file.el ? { title: file.cur?.title, t: +file.el.currentTime.toFixed(2), paused: file.el.paused,
      vol: +file.el.volume.toFixed(2), ready: file.el.readyState, err: file.el.error?.code || null } : null),
    set onTitle(fn) { onTitle = fn; },
    isOn: musicOn,
  },
};
window.racersMusicState = () => sfx.music.state();   // para conferir nos testes
