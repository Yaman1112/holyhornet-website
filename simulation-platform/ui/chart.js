// Time-series chart on canvas. It draws only what a TelemetryStore holds (min/max decimated per
// pixel column, so spikes survive), supports several series with independent y scales, an optional
// reference run overlay, wheel zoom, drag pan, double-click reset and a value cursor.

import { cssVar } from './dom.js';
import { unitLabel } from '../core/units.js';

const COLORS = ['--plot-1', '--plot-2', '--plot-3', '--plot-4'];

export class TimeChart {
  /** @param {HTMLCanvasElement} canvas */
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.store = null;
    this.ref = null; // reference TelemetryStore (another run) or null
    this.ids = [];
    this.range = null; // [t0,t1] when zoomed, null = follow all data
    this.cursorT = null; // externally driven (replay) cursor
    this.hoverX = null;
    this.dirty = true;
    this.onRange = null;
    canvas.addEventListener('wheel', (e) => this._wheel(e), { passive: false });
    canvas.addEventListener('pointerdown', (e) => this._down(e));
    canvas.addEventListener('pointermove', (e) => this._move(e));
    canvas.addEventListener('pointerleave', () => {
      this.hoverX = null;
      this.dirty = true;
    });
    canvas.addEventListener('dblclick', () => this.setRange(null));
    new ResizeObserver(() => (this.dirty = true)).observe(canvas);
  }

  static color(i) {
    return cssVar(COLORS[i % COLORS.length]);
  }

  setRange(r) {
    this.range = r;
    this.dirty = true;
    if (this.onRange) this.onRange(r);
  }

  _span() {
    const s = this.store;
    if (this.range) return this.range;
    if (!s || !s.length) return [0, 1];
    const a = s.tStart;
    const b = s.tEnd > a ? s.tEnd : a + 1;
    return [a, b];
  }

  _plot() {
    const r = this.canvas.getBoundingClientRect();
    return { L: 8, R: 8, T: 8, B: 20, w: r.width, h: r.height };
  }

  _tAt(clientX) {
    const p = this._plot();
    const r = this.canvas.getBoundingClientRect();
    const [a, b] = this._span();
    return a + ((clientX - r.left - p.L) / Math.max(1, p.w - p.L - p.R)) * (b - a);
  }

  _wheel(e) {
    if (!this.store || !this.store.length) return;
    e.preventDefault();
    const [a, b] = this._span();
    const t = this._tAt(e.clientX);
    const k = e.deltaY > 0 ? 1.25 : 0.8;
    let na = t - (t - a) * k;
    let nb = t + (b - t) * k;
    const lo = this.store.tStart;
    const hi = Math.max(this.store.tEnd, lo + 1e-6);
    if (nb - na >= hi - lo) return this.setRange(null);
    if (nb - na < 0.05) return;
    na = Math.max(lo, na);
    nb = Math.min(hi, nb);
    this.setRange([na, nb]);
  }

  _down(e) {
    if (!this.range) return;
    const start = e.clientX;
    const [a, b] = this.range;
    const p = this._plot();
    const perPx = (b - a) / Math.max(1, p.w - p.L - p.R);
    this.canvas.setPointerCapture(e.pointerId);
    const move = (ev) => {
      let d = (start - ev.clientX) * perPx;
      const lo = this.store.tStart;
      const hi = this.store.tEnd;
      d = Math.max(lo - a, Math.min(hi - b, d));
      this.setRange([a + d, b + d]);
    };
    const up = () => {
      this.canvas.removeEventListener('pointermove', move);
      this.canvas.removeEventListener('pointerup', up);
    };
    this.canvas.addEventListener('pointermove', move);
    this.canvas.addEventListener('pointerup', up);
  }

  _move(e) {
    this.hoverX = e.clientX - this.canvas.getBoundingClientRect().left;
    this.dirty = true;
  }

  draw() {
    this.dirty = false;
    const { canvas, ctx } = this;
    const dpr = window.devicePixelRatio || 1;
    const p = this._plot();
    if (p.w < 10 || p.h < 10) return;
    if (canvas.width !== Math.round(p.w * dpr) || canvas.height !== Math.round(p.h * dpr)) {
      canvas.width = Math.round(p.w * dpr);
      canvas.height = Math.round(p.h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, p.w, p.h);
    const line = cssVar('--line');
    const soft = cssVar('--soft');
    const ink = cssVar('--ink');
    const pw = p.w - p.L - p.R;
    const ph = p.h - p.T - p.B;
    const [a, b] = this._span();
    const X = (t) => p.L + ((t - a) / (b - a)) * pw;
    ctx.font = '11px ' + cssVar('--sans');
    // time grid
    ctx.strokeStyle = line;
    ctx.fillStyle = soft;
    ctx.lineWidth = 1;
    const step = niceStep((b - a) / Math.max(2, Math.floor(pw / 90)));
    ctx.beginPath();
    for (let t = Math.ceil(a / step) * step; t <= b + 1e-9; t += step) {
      const x = Math.round(X(t)) + 0.5;
      ctx.moveTo(x, p.T);
      ctx.lineTo(x, p.T + ph);
      ctx.fillText(trim(t) + ' s', Math.min(x + 3, p.w - 40), p.h - 6);
    }
    ctx.stroke();
    ctx.strokeRect(p.L + 0.5, p.T + 0.5, pw - 1, ph - 1);
    const s = this.store;
    if (!s || !s.length || !this.ids.length) {
      ctx.fillStyle = soft;
      ctx.textAlign = 'center';
      ctx.fillText(this.ids.length ? 'No telemetry recorded yet' : 'Add a channel from the telemetry panel to plot it', p.w / 2, p.T + ph / 2);
      ctx.textAlign = 'left';
      return;
    }
    const buckets = Math.max(50, Math.floor(pw));
    const scales = [];
    this.ids.forEach((id, i) => {
      if (!s.index.has(id)) return;
      const w = s.window(id, a, b, buckets);
      const rw = this.ref && this.ref.index.has(id) && this.ref.length ? this.ref.window(id, a, b, buckets) : null;
      let lo = Infinity;
      let hi = -Infinity;
      for (const src of [w, rw]) {
        if (!src) continue;
        for (let k = 0; k < src.t.length; k += 1) {
          if (src.lo[k] < lo) lo = src.lo[k];
          if (src.hi[k] > hi) hi = src.hi[k];
        }
      }
      if (lo === Infinity) return;
      if (hi - lo < 1e-9) {
        hi += 0.5;
        lo -= 0.5;
      }
      const pad = (hi - lo) * 0.08;
      lo -= pad;
      hi += pad;
      const Y = (v) => p.T + (1 - (v - lo) / (hi - lo)) * ph;
      const color = TimeChart.color(i);
      const ch = s.channels[s.index.get(id)];
      scales.push({ id, lo, hi, color, ch, Y });
      // operating limits
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = cssVar('--bad');
      for (const k of ['min', 'max']) {
        if (ch[k] === undefined || ch[k] < lo || ch[k] > hi) continue;
        ctx.beginPath();
        ctx.moveTo(p.L, Y(ch[k]));
        ctx.lineTo(p.L + pw, Y(ch[k]));
        ctx.stroke();
      }
      ctx.setLineDash([]);
      const stroke = (src, col, width) => {
        ctx.strokeStyle = col;
        ctx.lineWidth = width;
        ctx.beginPath();
        for (let k = 0; k < src.t.length; k += 1) {
          const x = X(src.t[k]);
          if (k === 0) ctx.moveTo(x, Y(src.lo[k]));
          else ctx.lineTo(x, Y(src.lo[k]));
          if (src.hi[k] !== src.lo[k]) ctx.lineTo(x, Y(src.hi[k]));
        }
        ctx.stroke();
      };
      if (rw) {
        ctx.setLineDash([2, 3]);
        stroke(rw, color, 1.1);
        ctx.setLineDash([]);
      }
      stroke(w, color, 1.5);
    });
    // axis labels: min/max per series, stacked at the left
    scales.forEach((sc, i) => {
      ctx.fillStyle = sc.color;
      ctx.fillText(trim(sc.hi), p.L + 5 + i * 62, p.T + 12);
      ctx.fillText(trim(sc.lo), p.L + 5 + i * 62, p.T + ph - 5);
    });
    // cursors
    const cursorT = this.hoverX !== null ? a + ((this.hoverX - p.L) / pw) * (b - a) : this.cursorT;
    if (cursorT !== null && cursorT >= a && cursorT <= b) {
      const x = Math.round(X(cursorT)) + 0.5;
      ctx.strokeStyle = ink;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, p.T);
      ctx.lineTo(x, p.T + ph);
      ctx.stroke();
      const sample = s.sampleAt(cursorT);
      if (sample) {
        const rows = scales.map((sc) => ({ sc, v: sample[sc.id] })).filter((r) => r.v !== null && r.v !== undefined);
        const texts = [`t = ${sample.t.toFixed(2)} s`, ...rows.map((r) => `${r.sc.ch.label}: ${trim(r.v)} ${unitLabel(r.sc.ch.unit)}`)];
        const wBox = Math.max(...texts.map((t) => ctx.measureText(t).width)) + 14;
        const bx = x + wBox + 8 > p.w ? x - wBox - 6 : x + 6;
        ctx.fillStyle = cssVar('--card');
        ctx.strokeStyle = line;
        ctx.fillRect(bx, p.T + 18, wBox, texts.length * 15 + 8);
        ctx.strokeRect(bx + 0.5, p.T + 18.5, wBox, texts.length * 15 + 8);
        texts.forEach((t, i) => {
          ctx.fillStyle = i === 0 ? soft : rows[i - 1].sc.color;
          ctx.fillText(t, bx + 7, p.T + 33 + i * 15);
        });
        for (const r of rows) {
          ctx.fillStyle = r.sc.color;
          ctx.beginPath();
          ctx.arc(x, r.sc.Y(r.v), 3, 0, 6.3);
          ctx.fill();
        }
      }
    }
  }
}

function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(Math.max(raw, 1e-9)));
  const n = raw / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

function trim(v) {
  if (!Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  if (a !== 0 && (a >= 1e5 || a < 1e-3)) return v.toExponential(1);
  return String(Math.round(v * (a >= 100 ? 10 : a >= 10 ? 100 : 1000)) / (a >= 100 ? 10 : a >= 10 ? 100 : 1000));
}
