// Som de motor sintetizado (sem arquivos de áudio). M liga/desliga.
export class Engine {
  constructor() {
    this.ctx = null;
    this.muted = localStorage.getItem('racers.muted') === '1';
  }

  start() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = this.ctx = new AC();
    this.gain = ctx.createGain();
    this.gain.gain.value = 0;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass'; filter.frequency.value = 900;
    this.o1 = ctx.createOscillator(); this.o1.type = 'sawtooth';
    this.o2 = ctx.createOscillator(); this.o2.type = 'square';
    const g2 = ctx.createGain(); g2.gain.value = 0.35;
    this.o1.connect(filter); this.o2.connect(g2).connect(filter);
    filter.connect(this.gain).connect(ctx.destination);
    this.o1.start(); this.o2.start();
  }

  toggle() {
    this.muted = !this.muted;
    localStorage.setItem('racers.muted', this.muted ? '1' : '0');
  }

  update(speed, maxSpeed, throttle) {
    if (!this.ctx) return;
    // 5 "marchas": a rotação sobe e cai a cada faixa de velocidade
    const r = Math.min(1, Math.abs(speed) / maxSpeed);
    const gear = Math.min(4, Math.floor(r * 5));
    const rpm = 0.25 + ((r * 5 - gear) * 0.75);
    const f = 45 + rpm * 120 + gear * 8;
    const t = this.ctx.currentTime;
    this.o1.frequency.setTargetAtTime(f, t, 0.05);
    this.o2.frequency.setTargetAtTime(f * 0.5, t, 0.05);
    const vol = this.muted ? 0 : 0.05 + (throttle ? 0.06 : 0.02);
    this.gain.gain.setTargetAtTime(vol, t, 0.1);
  }
}
