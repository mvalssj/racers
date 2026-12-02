// Fundo animado: estrada em perspectiva com faixas e "riscos" de velocidade. Leve (canvas 2D).
const cv = document.getElementById('bg');
if (cv) {
  const c = cv.getContext('2d');
  let w, h, t = 0;
  const streaks = Array.from({ length: 70 }, () => ({ x: Math.random(), y: Math.random(), s: 0.4 + Math.random(), l: 0.05 + Math.random() * 0.2 }));
  const resize = () => { w = cv.width = innerWidth; h = cv.height = innerHeight; };
  addEventListener('resize', resize);
  resize();

  function frame() {
    t += 1 / 60;
    const g = c.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#0b0d14'); g.addColorStop(0.55, '#1a0f0c'); g.addColorStop(1, '#07080c');
    c.fillStyle = g; c.fillRect(0, 0, w, h);

    // brilho no horizonte
    const hy = h * 0.58;
    const glow = c.createRadialGradient(w / 2, hy, 10, w / 2, hy, w * 0.6);
    glow.addColorStop(0, 'rgba(255,90,31,.35)'); glow.addColorStop(1, 'rgba(255,90,31,0)');
    c.fillStyle = glow; c.fillRect(0, 0, w, h);

    // estrada em perspectiva
    c.fillStyle = '#0d0e12';
    c.beginPath(); c.moveTo(w / 2 - 6, hy); c.lineTo(w / 2 + 6, hy); c.lineTo(w * 0.95, h); c.lineTo(w * 0.05, h); c.fill();
    c.strokeStyle = 'rgba(255,255,255,.5)'; c.lineWidth = 2;
    c.beginPath(); c.moveTo(w / 2 - 6, hy); c.lineTo(w * 0.05, h); c.moveTo(w / 2 + 6, hy); c.lineTo(w * 0.95, h); c.stroke();
    // faixas centrais que vêm na direção da câmera
    for (let i = 0; i < 14; i++) {
      const p = ((i / 14) + t * 0.9) % 1, p2 = p + 0.03;
      const y1 = hy + (h - hy) * p * p, y2 = hy + (h - hy) * p2 * p2;
      c.fillStyle = `rgba(255,197,49,${0.25 + p * 0.7})`;
      const ww = 2 + p * 16;
      c.fillRect(w / 2 - ww / 2, y1, ww, Math.max(1, y2 - y1));
    }
    // riscos de velocidade
    for (const s of streaks) {
      s.x += s.s * 0.012;
      if (s.x > 1.2) { s.x = -0.3; s.y = Math.random(); }
      const x = s.x * w, y = s.y * hy * 0.95;
      const grad = c.createLinearGradient(x - s.l * w, y, x, y);
      grad.addColorStop(0, 'rgba(255,255,255,0)'); grad.addColorStop(1, `rgba(255,${120 + s.s * 80},60,.5)`);
      c.strokeStyle = grad; c.lineWidth = 1 + s.s;
      c.beginPath(); c.moveTo(x - s.l * w, y); c.lineTo(x, y); c.stroke();
    }
    requestAnimationFrame(frame);
  }
  frame();
}
