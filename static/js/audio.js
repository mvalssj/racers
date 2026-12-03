// Som sintetizado (sem arquivos de áudio): motor que segue a rotação e as trocas de marcha,
// chiado de pneu ao escorregar, vento, zebra/grama e batida no muro. M liga/desliga.
export class Engine {
  constructor() {
    this.ctx = null;
    this.muted = localStorage.getItem('racers.muted') === '1';
    this.lastHit = 0;
  }

  start() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = this.ctx = new AC();
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 1;
    this.master.connect(ctx.destination);

    // motor: dente de serra + quadrada meia oitava abaixo + harmônico, por um filtro que abre com o acelerador
    this.eGain = ctx.createGain(); this.eGain.gain.value = 0;
    this.eFilter = ctx.createBiquadFilter(); this.eFilter.type = 'lowpass'; this.eFilter.frequency.value = 700; this.eFilter.Q.value = 2;
    this.o1 = ctx.createOscillator(); this.o1.type = 'sawtooth';
    this.o2 = ctx.createOscillator(); this.o2.type = 'square';
    this.o3 = ctx.createOscillator(); this.o3.type = 'triangle';
    const g2 = ctx.createGain(); g2.gain.value = 0.4;
    const g3 = ctx.createGain(); g3.gain.value = 0.25;
    this.o1.connect(this.eFilter); this.o2.connect(g2).connect(this.eFilter); this.o3.connect(g3).connect(this.eFilter);
    this.eFilter.connect(this.eGain).connect(this.master);
    [this.o1, this.o2, this.o3].forEach(o => o.start());

    // ruído branco compartilhado
    const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const noise = (type, freq, q) => {
      const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
      const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
      const g = ctx.createGain(); g.gain.value = 0;
      src.connect(f).connect(g).connect(this.master); src.start();
      return { f, g };
    };
    this.squeal = noise('bandpass', 950, 9);
    this.wind = noise('lowpass', 420, 0.7);
    this.rumble = noise('lowpass', 110, 1.5);
    this.buf = buf;
  }

  toggle() {
    this.muted = !this.muted;
    localStorage.setItem('racers.muted', this.muted ? '1' : '0');
    if (this.master) this.master.gain.setTargetAtTime(this.muted ? 0 : 1, this.ctx.currentTime, 0.05);
  }

  /** p: física do carro local (rpm, throttle, slip, onRoad, onKerb, wallHit, forwardSpeed). */
  update(p, active) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime, v = Math.abs(p.forwardSpeed);
    // motor de 4 cilindros: 800–6500 rpm -> 2 explosões por volta
    const rpm = 800 + Math.min(1.05, p.rpm) * 5700;
    const f = 26 + rpm / 6500 * 165;   // tom audível (o real seria grave demais nos alto-falantes)
    this.o1.frequency.setTargetAtTime(f, t, 0.03);
    this.o2.frequency.setTargetAtTime(f * 0.5, t, 0.03);
    this.o3.frequency.setTargetAtTime(f * 1.5, t, 0.03);
    const thr = active ? p.throttle : 0;
    this.eFilter.frequency.setTargetAtTime(500 + thr * 1400 + p.rpm * 600, t, 0.05);
    this.eGain.gain.setTargetAtTime(0.045 + thr * 0.055 + p.rpm * 0.02, t, 0.06);

    // pneu: começa a chiar perto do limite de aderência
    const sq = Math.max(0, Math.min(1, (p.slip - 0.85) / 0.6)) * Math.min(1, v / 6);
    this.squeal.g.gain.setTargetAtTime(sq * 0.09, t, 0.05);
    this.squeal.f.frequency.setTargetAtTime(850 + sq * 250 + Math.sin(t * 23) * 40, t, 0.02);
    // vento cresce com o quadrado da velocidade
    this.wind.g.gain.setTargetAtTime(Math.min(0.07, (v / 45) ** 2 * 0.06), t, 0.2);
    // zebra e grama: ronco grave
    const rough = p.onKerb ? 0.12 : (!p.onRoad ? 0.08 : 0);
    this.rumble.g.gain.setTargetAtTime(rough * Math.min(1, v / 10), t, 0.04);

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
