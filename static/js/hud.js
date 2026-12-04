import { formatTime } from './util.js';

const $ = (id) => document.getElementById(id);

export class Hud {
  constructor(track) {
    this.track = track;
    this.el = $('hud');
    this.mini = $('minimap').getContext('2d');
    this.msgTimer = null;
    // pré-calcula a escala do minimapa
    const { minX, maxX, minZ, maxZ } = track.bounds;
    const size = 180, pad = 14;
    this.scale = (size - pad * 2) / Math.max(maxX - minX, maxZ - minZ);
    this.ox = pad + ((size - pad * 2) - (maxX - minX) * this.scale) / 2 - minX * this.scale;
    this.oz = pad + ((size - pad * 2) - (maxZ - minZ) * this.scale) / 2 - minZ * this.scale;
  }

  show(v) { this.el.classList.toggle('hidden', !v); }

  message(text, ms = 0, small = false) {
    const m = $('h-msg');
    m.textContent = text;
    m.classList.toggle('small', small);
    clearTimeout(this.msgTimer);
    if (ms) this.msgTimer = setTimeout(() => (m.textContent = ''), ms);
  }

  update({ speed, lap, laps, time, best, last, pos, total, gear, rpm, electric }) {
    // mostrador suavizado (como um velocímetro de verdade, sem pular de número)
    this.kmh = (this.kmh ?? 0) + (Math.abs(speed) * 3.6 - (this.kmh ?? 0)) * 0.35;
    $('h-speed').textContent = Math.round(this.kmh < 0.5 ? 0 : this.kmh);
    if (gear != null) {
      $('h-gear').textContent = gear === 0 ? 'R' : electric ? 'D' : gear;
      const r = Math.min(1, rpm);
      $('h-rpm').style.width = `${r * 100}%`;
      $('h-rpm').classList.toggle('red', r > 0.9);
    }
    $('h-lap').textContent = Math.min(lap, laps);
    $('h-laps').textContent = laps;
    $('h-time').textContent = formatTime(time);
    $('h-best').textContent = formatTime(best);
    $('h-last').textContent = formatTime(last);
    $('h-pos').textContent = pos || '-';
    $('h-total').textContent = total || 1;
  }

  board(rows) {
    $('h-board').innerHTML = rows.map(r =>
      `<div class="${r.me ? 'me' : ''}">${r.pos}. ${escapeHtml(r.name)}${r.done ? ' 🏁' : ''}</div>`).join('');
  }

  minimap(cars) {
    const c = this.mini, s = this.scale;
    c.clearRect(0, 0, 180, 180);
    c.lineWidth = Math.max(3, this.track.def.width * s);
    c.strokeStyle = '#ddd';
    c.lineJoin = 'round';
    c.beginPath();
    this.track.samples.forEach((p, i) => {
      const x = this.ox + p.x * s, y = this.oz + p.z * s;
      i ? c.lineTo(x, y) : c.moveTo(x, y);
    });
    c.closePath(); c.stroke();
    for (const car of cars) {
      c.fillStyle = car.color;
      c.strokeStyle = car.me ? '#fff' : '#000';
      c.lineWidth = 2;
      c.beginPath(); c.arc(this.ox + car.x * s, this.oz + car.z * s, car.me ? 6 : 4.5, 0, Math.PI * 2);
      c.fill(); c.stroke();
    }
  }
}

export function escapeHtml(s) {
  const d = document.createElement('div');
  d.textContent = s ?? '';
  return d.innerHTML;
}
