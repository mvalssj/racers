// Som do carro. M liga/desliga. Combustão: loops gravados (static/audio/engine, CC0) que seguem o giro, com a síntese
// por baixo completando o giro alto; dá para trocar para "só sintetizado" no menu de pausa.
// Combustão: a frequência segue as explosões reais (rpm/60 × cilindros/2), com harmônicos, ruído
// pulsado de combustão, admissão, distorção leve, corte de giro, trocas de marcha e estalos ao
// tirar o pé. Diesel tem o "tec-tec" dos bicos. Elétrico: assobio do motor e da redução que sobe
// com a velocidade, chiado do inversor, som de alerta (AVAS) em baixa e regeneração ao aliviar.
// Para todos: pneu cantando, vento, ronco de rodagem, zebra/grama e batida no muro.

const PROFILES = {
  gasoline: { idle: 850, redline: 6800 },
  diesel: { idle: 750, redline: 4600 },
};

export class Engine {
  constructor() {
    this.ctx = null;
    this.muted = localStorage.getItem('racers.muted') === '1';
    this.lastHit = 0;
    this.cfg = { type: 'gasoline', cylinders: 4 };
    this.voice = null;
    this.prevThr = 0;
    this.useSamples = localStorage.getItem('racers.engineSamples') !== '0';
    this.samples = null;      // { low, high } AudioBuffers, carregados no start()
  }

  /** Liga/desliga o motor gravado (combustão). */
  setSamples(on) {
    this.useSamples = on;
    localStorage.setItem('racers.engineSamples', on ? '1' : '0');
    if (this.ctx) this.buildVoice();
  }
  get isCombustion() { return this.cfg.type !== 'electric'; }

  async loadSamples() {
    try {
      const get = async (n) => this.ctx.decodeAudioData(await (await fetch(`/static/audio/engine/${n}.wav`)).arrayBuffer());
      const [low, high] = await Promise.all([get('low'), get('high')]);
      this.samples = { low, high };
      if (this.voice?.kind === 'combustion' && this.useSamples) this.buildVoice();
    } catch { /* sem os arquivos: fica só a síntese */ }
  }

  /** engine: { type: 'gasoline' | 'diesel' | 'electric', cylinders } do JSON do carro. */
  setCar(engine) {
    this.cfg = { type: engine?.type || 'gasoline', cylinders: engine?.cylinders || 4 };
    if (this.ctx) this.buildVoice();
  }

  start() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = this.ctx = new AC();
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 1;
    // compressor suave: junta as camadas sem estourar
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18; comp.ratio.value = 3; comp.attack.value = 0.01; comp.release.value = 0.2;
    this.master.connect(comp).connect(ctx.destination);

    const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    this.buf = buf;
    this.squeal = this.noise('bandpass', 950, 9);
    this.wind = this.noise('lowpass', 420, 0.7);
    this.rumble = this.noise('lowpass', 110, 1.5);
    this.road = this.noise('lowpass', 300, 0.8);   // rodagem: pneu no asfalto (importante no elétrico)
    this.roar = this.noise('bandpass', 700, 0.6);  // ronco do pneu em velocidade (faixa média)
    this.buildVoice();
    this.loadSamples();
  }

  noise(type, freq, q, dest = this.master) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource(); src.buffer = this.buf; src.loop = true;
    src.playbackRate.value = 0.9 + Math.random() * 0.2;
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain(); g.gain.value = 0;
    src.connect(f).connect(g).connect(dest); src.start();
    return { src, f, g };
  }

  osc(type, freq, dest, gain = 1) {
    const o = this.ctx.createOscillator();
    if (typeof type === 'string') o.type = type; else o.setPeriodicWave(type);
    o.frequency.value = freq;
    const g = this.ctx.createGain(); g.gain.value = gain;
    o.connect(g).connect(dest); o.start();
    return { o, g };
  }

  buildVoice() {
    if (this.voice) {
      const old = this.voice;
      old.out.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
      old.extraOut?.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
      setTimeout(() => { old.nodes.forEach(n => { try { n.stop?.(); } catch { /* já parado */ } }); old.out.disconnect(); old.extraOut?.disconnect(); }, 400);
    }
    this.voice = this.cfg.type === 'electric' ? this.buildElectric() : this.buildCombustion();
  }

  // ------------------------------------------------------------------ combustão
  buildCombustion() {
    const ctx = this.ctx, diesel = this.cfg.type === 'diesel';
    const out = ctx.createGain(); out.gain.value = 0; out.connect(this.master);
    // corpo: realce grave (escapamento) e filtro que abre com a carga
    const body = ctx.createBiquadFilter(); body.type = 'peaking'; body.frequency.value = diesel ? 110 : 150; body.Q.value = 1.2; body.gain.value = 5;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 0.9; lp.frequency.value = 800;
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    const drive = diesel ? 3.2 : 2.2;
    for (let i = 0; i < curve.length; i++) { const x = i / 511.5 - 1; curve[i] = Math.tanh(x * drive) / Math.tanh(drive); }
    shaper.curve = curve; shaper.oversample = '2x';
    const mix = ctx.createGain(); mix.gain.value = 0.5;
    mix.connect(shaper).connect(lp).connect(body).connect(out);

    // onda de pulsos de escape: harmônicos caindo devagar, com fases "irregulares" (cilindros não idênticos)
    const N = 40, re = new Float32Array(N), im = new Float32Array(N);
    let seed = this.cfg.cylinders * 17 + (diesel ? 5 : 0);
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let n = 1; n < N; n++) {
      const a = 1 / Math.pow(n, diesel ? 0.75 : 0.95) * (0.7 + rnd() * 0.6);
      const ph = rnd() * Math.PI * 2;
      re[n] = a * Math.cos(ph); im[n] = a * Math.sin(ph);
    }
    const pulse = ctx.createPeriodicWave(re, im);
    const fire = this.osc(pulse, 40, mix, 0.9);
    // ordens do virabrequim: dão o "jeito" de cada motor (3 cilindros tem o meio-tom característico)
    const sub = this.osc('triangle', 20, mix, this.cfg.cylinders === 3 ? 0.55 : 0.3);
    const half = this.osc(pulse, 60, mix, this.cfg.cylinders === 3 ? 0.3 : 0.12);

    // combustão: ruído "pulsado" no ritmo das explosões (dá textura de motor de verdade)
    const comb = this.noise('bandpass', 300, 0.9, mix);
    comb.g.gain.value = 0.15;
    const gate = this.osc('square', 40, comb.g.gain, 0.15);
    // admissão: sopro que cresce com acelerador e giro
    const intake = this.noise('bandpass', 900, 1.4, out);
    // diesel: batida dos bicos injetores
    let clatter = null, clatGate = null;
    if (diesel) {
      clatter = this.noise('highpass', 2600, 0.7, out);
      clatGate = this.osc('square', 40, clatter.g.gain, 0.02);
    }
    // motor gravado: dois loops (grave ~43 Hz e agudo ~76 Hz de explosões) com o tom seguindo o giro
    let layers = null;
    if (this.useSamples && this.samples) {
      const sOut = ctx.createGain(); sOut.gain.value = 0;
      const sLp = ctx.createBiquadFilter(); sLp.type = 'lowpass'; sLp.Q.value = 0.7; sLp.frequency.value = 1200;
      const sShaper = ctx.createWaveShaper(); sShaper.curve = curve; sShaper.oversample = '2x';
      sLp.connect(sShaper).connect(sOut).connect(this.master);
      const mk = (buf, f0) => {
        const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
        const g = ctx.createGain(); g.gain.value = 0;
        src.connect(g).connect(sLp); src.start(0, Math.random() * buf.duration);
        return { src, g, f0 };
      };
      layers = { sOut, sLp, low: mk(this.samples.low, 42.6), high: mk(this.samples.high, 76.2) };
    }
    return { kind: 'combustion', out, lp, fire, sub, half, comb, gate, intake, clatter, clatGate, layers,
             nodes: [fire.o, sub.o, half.o, gate.o, comb.src, intake.src, clatter?.src, clatGate?.o,
                     layers?.low.src, layers?.high.src].filter(Boolean),
             extraOut: layers?.sOut };
  }

  // ------------------------------------------------------------------ elétrico
  buildElectric() {
    // Elétrico de verdade quase não "apita": o que se ouve é o pneu e o vento, com um zumbido do motor
    // por baixo. O zumbido aqui é ruído filtrado bem estreito (tem tom, mas soa "soprado", não um apito).
    const ctx = this.ctx;
    const out = ctx.createGain(); out.gain.value = 0; out.connect(this.master);
    const whir = this.noise('bandpass', 200, 16, out);      // ordem elétrica do motor
    const mesh = this.noise('bandpass', 520, 10, out);      // engrenagens da redução (mais fraco)
    const growlLp = ctx.createBiquadFilter(); growlLp.type = 'lowpass'; growlLp.frequency.value = 380; growlLp.Q.value = 0.8;
    growlLp.connect(out);
    const growl = this.osc('sawtooth', 40, growlLp, 0);     // "empurrão" grave sob aceleração
    const inverter = this.osc('sine', 2900, out, 0);        // chiado do inversor, quase inaudível
    const hum = this.osc('sine', 95, out, 0);               // zumbido grave da eletrônica
    // AVAS: som de alerta para pedestres abaixo de ~30 km/h (obrigatório nos elétricos), suave
    const avasLp = ctx.createBiquadFilter(); avasLp.type = 'lowpass'; avasLp.frequency.value = 900; avasLp.connect(out);
    const avas1 = this.osc('triangle', 220, avasLp, 0), avas2 = this.osc('triangle', 330, avasLp, 0);
    const vib = this.osc('sine', 4.5, avas2.o.frequency, 3);
    return { kind: 'electric', out, whir, mesh, growl, inverter, hum, avas1, avas2,
             nodes: [whir.src, mesh.src, growl.o, inverter.o, hum.o, avas1.o, avas2.o, vib.o] };
  }

  toggle() {
    this.muted = !this.muted;
    localStorage.setItem('racers.muted', this.muted ? '1' : '0');
    if (this.master) this.master.gain.setTargetAtTime(this.muted ? 0 : 1, this.ctx.currentTime, 0.05);
  }

  burst(t, freq, dur, gain, q = 1.5) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource(); src.buffer = this.buf;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(gain, t + 0.004); g.gain.exponentialRampToValueAtTime(0.0005, t + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t, Math.random() * 1.5); src.stop(t + dur + 0.02);
  }

  /** p: física do carro local (rpm, throttle, slip, onRoad, onKerb, wallHit, forwardSpeed, gear, shiftT). */
  /** Chuva (chiado + gotas), pneu na pista molhada e vento da tempestade. */
  weather(rain, wet, speed) {
    if (!this.ctx) return;
    if (!this.rainA) {
      this.rainA = this.noise('highpass', 3200, 0.4);       // chiado fino da chuva
      this.rainB = this.noise('bandpass', 1300, 0.7);       // gotas batendo na lataria
      this.wetTire = this.noise('bandpass', 2600, 1.1);     // pneu jogando água
    }
    const t = this.ctx.currentTime, set = (p, v) => p.setTargetAtTime(v, t, 0.25);
    set(this.rainA.g.gain, rain * 0.045);
    set(this.rainB.g.gain, rain * 0.03);
    set(this.wetTire.g.gain, wet * Math.min(1, Math.abs(speed) / 25) * 0.07);
    set(this.wetTire.f.frequency, 1800 + Math.abs(speed) * 30);
  }

  /** Trovão: estalo (se perto) e ronco grave que rola por alguns segundos. dist 0 = perto, 1 = longe. */
  thunder(dist = 0.5) {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx, t = ctx.currentTime, dur = 3.5 + dist * 2.5;
    const len = Math.floor(ctx.sampleRate * dur), b = ctx.createBuffer(1, len, ctx.sampleRate), d = b.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const x = i / len;
      last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02;              // ruído marrom
      const roll = 0.5 + 0.5 * Math.sin(x * 23 + Math.sin(x * 7) * 3);     // "rolamento" do trovão
      d[i] = last * 3.2 * roll * Math.pow(1 - x, 1.6) + (x < 0.03 && dist < 0.4 ? (Math.random() * 2 - 1) * (1 - x / 0.03) * 0.6 : 0);
    }
    const src = ctx.createBufferSource(); src.buffer = b;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 900 - dist * 650;
    const g = ctx.createGain(); g.gain.value = 0;
    g.gain.linearRampToValueAtTime(0.7 * (1 - dist * 0.55), t + 0.06 + dist * 0.4);
    src.connect(lp).connect(g).connect(this.master);
    src.start(t);
  }

  update(p, active) {
    if (!this.ctx || !this.voice) return;
    const t = this.ctx.currentTime, v = Math.abs(p.forwardSpeed), V = this.voice;
    const thr = active ? p.throttle : 0;
    const set = (param, val, tc = 0.03) => param.setTargetAtTime(val, t, tc);

    if (V.kind === 'combustion') {
      const prof = PROFILES[this.cfg.type] || PROFILES.gasoline, cyl = this.cfg.cylinders;
      const limiter = p.rpm > 1.0 && thr > 0.5;
      const rpm = prof.idle + Math.min(1.04, Math.max(0, (p.rpm - 0.14) / 0.86)) * (prof.redline - prof.idle);
      const f = rpm / 60 * cyl / 2;                    // explosões por segundo
      const crank = rpm / 60;
      set(V.fire.o.frequency, f); set(V.half.o.frequency, f * 1.5);
      set(V.sub.o.frequency, cyl === 3 ? crank * 1.5 / 2 : crank);
      set(V.gate.o.frequency, f); set(V.comb.f.frequency, 180 + f * 2.2);
      if (V.clatGate) set(V.clatGate.o.frequency, f);
      // carga: com o pé no fundo o som abre e fica áspero; aliviando, fica abafado
      const shifting = p.shiftT > 0;
      const load = shifting ? 0.1 : thr;
      set(V.lp.frequency, 260 + load * 1900 + p.rpm * 1300 + (this.cfg.type === 'diesel' ? -150 : 0), 0.05);
      set(V.gate.g.gain, 0.06 + load * 0.16);
      set(V.comb.g.gain, 0.08 + load * 0.14);
      let lvl = 0.09 + load * 0.08 + p.rpm * 0.05;
      if (limiter) lvl *= Math.floor(t * 16) % 2 ? 0.35 : 1;   // corte de giro: "bate" no limitador
      if (shifting) lvl *= 0.6;
      if (V.layers) {
        // tom dos loops = explosões/s pedidas ÷ explosões/s gravadas; troca do grave para o agudo entre 48 e 72 Hz
        const L = V.layers, w = Math.min(1, Math.max(0, (f - 48) / 24));
        const rate = (layer) => Math.min(3.4, Math.max(0.45, f / layer.f0));
        set(L.low.src.playbackRate, rate(L.low), 0.03); set(L.high.src.playbackRate, rate(L.high), 0.03);
        set(L.low.g.gain, Math.cos(w * Math.PI / 2), 0.04); set(L.high.g.gain, Math.sin(w * Math.PI / 2), 0.04);
        set(L.sLp.frequency, 500 + load * 2600 + p.rpm * 1500, 0.05);
        const top = Math.max(0, (p.rpm - 0.55) / 0.45);           // giro alto: a síntese assume mais
        let sl = (0.2 + load * 0.16) * (1 - top * 0.45);
        if (limiter) sl *= Math.floor(t * 16) % 2 ? 0.35 : 1;
        if (shifting) sl *= 0.6;
        set(L.sOut.gain, sl, 0.025);
        lvl *= 0.35 + top * 0.55;
      }
      set(V.out.gain, lvl, 0.025);
      set(V.intake.g.gain, load * p.rpm * 0.05, 0.05);
      set(V.intake.f.frequency, 500 + p.rpm * 1500, 0.05);
      if (V.clatter) set(V.clatter.g.gain, 0.03 * (1 - p.rpm * 0.6), 0.05);
      // estalos no escapamento ao tirar o pé em giro alto
      if (this.prevThr > 0.6 && thr < 0.15 && p.rpm > 0.55 && this.cfg.type !== 'diesel') {
        const n = 3 + Math.floor(Math.random() * 4);
        for (let i = 0; i < n; i++) this.burst(t + 0.05 + Math.random() * 0.45, 700 + Math.random() * 900, 0.03 + Math.random() * 0.04, 0.18 + Math.random() * 0.2);
      }
    } else {
      // elétrico: tudo segue a velocidade da roda (não há marchas nem marcha lenta)
      const regen = thr < 0.05 && v > 2;
      const load = Math.max(thr, regen ? 0.3 : 0);
      const vs = Math.min(1, v / 5);
      const fm = 90 + v * 26;                       // ~1,2 kHz no máximo (antes passava de 5 kHz: apito)
      set(V.whir.f.frequency, fm, 0.05); set(V.mesh.f.frequency, fm * 2.6, 0.05);
      set(V.whir.g.gain, vs * (0.05 + load * 0.12), 0.06);
      set(V.mesh.g.gain, vs * (0.012 + load * 0.03), 0.06);
      set(V.growl.o.frequency, 32 + v * 2.2, 0.05);
      set(V.growl.g.gain, Math.min(1, v / 3 + thr) * thr * 0.05, 0.08);
      set(V.inverter.o.frequency, 2900 + v * 6 + (regen ? -350 : 0), 0.1);
      set(V.inverter.g.gain, 0.0012 * load * Math.min(1, v / 2 + thr), 0.08);
      set(V.hum.g.gain, 0.012 + load * 0.02, 0.05);
      const avas = Math.max(0, 1 - v / 8.3);     // some aos ~30 km/h, como no carro real
      set(V.avas1.o.frequency, 220 + v * 10); set(V.avas2.o.frequency, 330 + v * 15);
      set(V.avas1.g.gain, avas * 0.012, 0.1); set(V.avas2.g.gain, avas * 0.007, 0.1);
      set(V.out.gain, 1, 0.1);
    }
    this.prevThr = thr;

    // pneu: começa a chiar perto do limite de aderência
    const sq = Math.max(0, Math.min(1, (p.slip - 0.85) / 0.6)) * Math.min(1, v / 6);
    set(this.squeal.g.gain, sq * 0.09, 0.05);
    set(this.squeal.f.frequency, 850 + sq * 250 + Math.sin(t * 23) * 40, 0.02);
    set(this.wind.g.gain, Math.min(0.08, (v / 45) ** 2 * (this.cfg.type === 'electric' ? 0.075 : 0.06)), 0.2);
    // rodagem: o pneu no asfalto (no elétrico é o som principal em velocidade)
    set(this.road.g.gain, Math.min(1, v / 30) * (this.cfg.type === 'electric' ? 0.07 : 0.03) * (p.onRoad ? 1 : 1.6), 0.15);
    set(this.road.f.frequency, 180 + v * 9, 0.2);
    // ronco do pneu: no elétrico é o som dominante em velocidade
    const ev = this.cfg.type === 'electric';
    set(this.roar.g.gain, Math.pow(Math.min(1, v / 32), 1.3) * (ev ? 0.07 : 0.03) * (p.onRoad ? 1 : 1.4), 0.15);
    set(this.roar.f.frequency, 380 + v * 14, 0.2);
    const rough = p.onKerb ? 0.12 : (!p.onRoad ? 0.08 : 0);
    set(this.rumble.g.gain, rough * Math.min(1, v / 10), 0.04);

    // batida no muro
    if (p.wallHit > 0.12 && t - this.lastHit > 0.4) {
      this.lastHit = t;
      const src = this.ctx.createBufferSource(); src.buffer = this.buf;
      const fl = this.ctx.createBiquadFilter(); fl.type = 'lowpass'; fl.frequency.value = 600;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(Math.min(0.5, p.wallHit), t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
      src.connect(fl).connect(g).connect(this.master); src.start(t); src.stop(t + 0.4);
    }
  }
}
