import { formatTime } from './util.js';

const $ = (id) => document.getElementById(id);

// escreve no DOM só quando o valor muda (evita recálculo de layout a cada quadro)
const _last = new WeakMap();
export function setText(el, v) {
  v = String(v);
  if (_last.get(el) !== v) { _last.set(el, v); el.textContent = v; }
}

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
    this.e = Object.fromEntries(['h-speed', 'h-gear', 'h-rpm', 'h-lap', 'h-laps', 'h-time', 'h-best', 'h-last', 'h-pos', 'h-total']
      .map(id => [id, $(id)]));
    this.rpmW = -1;
    // traçado do minimapa desenhado uma vez numa tela separada; a cada quadro só se copia
    this.trackImg = document.createElement('canvas');
    this.trackImg.width = this.trackImg.height = size;
    const c = this.trackImg.getContext('2d'), s = this.scale;
    c.lineWidth = Math.max(3, track.def.width * s);
    c.strokeStyle = '#ddd';
    c.lineJoin = 'round';
    c.beginPath();
    track.samples.forEach((p, i) => {
      const x = this.ox + p.x * s, y = this.oz + p.z * s;
      i ? c.lineTo(x, y) : c.moveTo(x, y);
    });
    c.closePath(); c.stroke();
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
    const e = this.e;
    setText(e['h-speed'], Math.round(this.kmh < 0.5 ? 0 : this.kmh));
    if (gear != null) {
      setText(e['h-gear'], gear === 0 ? 'R' : electric ? 'D' : gear);
      const w = Math.round(Math.min(1, rpm) * 100);
      if (w !== this.rpmW) {
        this.rpmW = w;
        e['h-rpm'].style.width = `${w}%`;
        e['h-rpm'].classList.toggle('red', w > 90);
      }
    }
    setText(e['h-lap'], Math.min(lap, laps));
    setText(e['h-laps'], laps);
    setText(e['h-time'], formatTime(time));
    setText(e['h-best'], formatTime(best));
    setText(e['h-last'], formatTime(last));
    setText(e['h-pos'], pos || '-');
    setText(e['h-total'], total || 1);
  }

  board(rows) {
    const html = rows.map(r =>
      `<div class="${r.me ? 'me' : ''}">${r.pos}. ${escapeHtml(r.name)}${r.done ? ' 🏁' : ''}</div>`).join('');
    if (html !== this.boardHtml) { this.boardHtml = html; $('h-board').innerHTML = html; }
  }

  minimap(cars) {
    const c = this.mini, s = this.scale;
    c.clearRect(0, 0, 180, 180);
    c.drawImage(this.trackImg, 0, 0);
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
