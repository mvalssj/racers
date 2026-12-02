// Desenha o traçado da pista (spline igual à do jogo) num canvas, com um carrinho percorrendo.
import * as THREE from 'three';

const cache = new Map();

function sample(track) {
  if (cache.has(track.id)) return cache.get(track.id);
  const curve = new THREE.CatmullRomCurve3(track.points.map(p => new THREE.Vector3(p[0], p[1], p[2])), true, 'centripetal');
  const pts = curve.getSpacedPoints(400).map(v => [v.x, v.z]);
  cache.set(track.id, pts);
  return pts;
}

export function drawTrack(canvas, track, { progress = null, lineWidth = 7, glow = false } = {}) {
  const dpr = Math.min(devicePixelRatio, 2);
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== w * dpr) { canvas.width = w * dpr; canvas.height = h * dpr; }
  const c = canvas.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, h);
  const pts = sample(track);
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [x, z] of pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
  const pad = lineWidth * 2 + 4;
  const s = Math.min((w - pad * 2) / (x1 - x0 || 1), (h - pad * 2) / (z1 - z0 || 1));
  const ox = (w - (x1 - x0) * s) / 2 - x0 * s, oz = (h - (z1 - z0) * s) / 2 - z0 * s;
  const P = ([x, z]) => [ox + x * s, oz + z * s];

  c.lineJoin = c.lineCap = 'round';
  const path = () => { c.beginPath(); pts.forEach((p, i) => { const [a, b] = P(p); i ? c.lineTo(a, b) : c.moveTo(a, b); }); c.closePath(); };
  path(); c.strokeStyle = 'rgba(0,0,0,.6)'; c.lineWidth = lineWidth + 6; c.stroke();
  path(); c.strokeStyle = '#e9ecf2'; c.lineWidth = lineWidth; c.stroke();
  if (glow) { path(); c.strokeStyle = 'rgba(255,90,31,.9)'; c.lineWidth = Math.max(2, lineWidth * 0.3); c.stroke(); }

  // linha de largada
  const [sx, sz] = P(pts[0]), [nx, nz] = P(pts[3]);
  const ang = Math.atan2(nz - sz, nx - sx);
  c.save(); c.translate(sx, sz); c.rotate(ang);
  for (let k = 0; k < 4; k++) { c.fillStyle = k % 2 ? '#111' : '#fff'; c.fillRect(-3, -lineWidth + k * lineWidth / 2, 6, lineWidth / 2); }
  c.restore();

  if (progress != null) {
    const [px, pz] = P(pts[Math.floor(progress * pts.length) % pts.length]);
    c.fillStyle = '#ffc531'; c.shadowColor = '#ffc531'; c.shadowBlur = 14;
    c.beginPath(); c.arc(px, pz, lineWidth * 0.75, 0, Math.PI * 2); c.fill();
    c.shadowBlur = 0;
  }
}
