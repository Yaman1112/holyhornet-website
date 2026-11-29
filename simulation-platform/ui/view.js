// Trajectory view: a metric plan view (east/north) or profile view (east/up) of the recorded path,
// drawn from the telemetry store. Pan by drag, zoom by wheel, "Fit" and "Follow" camera modes.
// Extra scene objects (platforms, other vehicles, planned path, goal) come from module.getState().

import { cssVar } from './dom.js';

export class TrajectoryView {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{x:string,y:string,z:string,ref?:{x:string,y:string,z:string,label:string}}} map channel ids
   */
  constructor(canvas, map) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.map = map;
    this.unit = map.unit === undefined ? 'm' : map.unit; // unit of the two plotted channels (metres unless the module says otherwise)
    this.store = null;
    this.refStore = null;
    this.mode = 'plan'; // plan | profile
    this.follow = true;
    this.scale = 4; // px per metre
    this.cx = 0;
    this.cy = 0;
    this.cursorT = null;
    this.scene = null;
    this.dirty = true;
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const k = e.deltaY > 0 ? 0.85 : 1.18;
      this.scale = Math.max(0.01, Math.min(400, this.scale * k));
      this.dirty = true;
    }, { passive: false });
    canvas.addEventListener('pointerdown', (e) => {
      const sx = e.clientX;
      const sy = e.clientY;
      const ox = this.cx;
      const oy = this.cy;
      this.follow = false;
      canvas.setPointerCapture(e.pointerId);
      const move = (ev) => {
        this.cx = ox - (ev.clientX - sx) / this.scale;
        this.cy = oy + (ev.clientY - sy) / this.scale;
        this.dirty = true;
      };
      const up = () => {
        canvas.removeEventListener('pointermove', move);
        canvas.removeEventListener('pointerup', up);
        if (this.onCamera) this.onCamera();
      };
      canvas.addEventListener('pointermove', move);
      canvas.addEventListener('pointerup', up);
    });
    new ResizeObserver(() => (this.dirty = true)).observe(canvas);
  }

  _cols(store, m) {
    if (!store || !store.length || !store.index.has(m.x)) return null;
    const v = this.mode === 'plan' ? m.y : m.z;
    if (!store.index.has(v)) return null;
    return [store.column(m.x), store.column(v)];
  }

  fit() {
    const c = this._cols(this.store, this.map);
    const r = this.canvas.getBoundingClientRect();
    if (!c) return;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < c[0].length; i += 1) {
      const x = c[0][i];
      const y = c[1][i];
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    if (x0 === Infinity) return;
    this.cx = (x0 + x1) / 2;
    this.cy = (y0 + y1) / 2;
    this.scale = Math.max(0.01, Math.min(400, 0.85 * Math.min(r.width / Math.max(x1 - x0, 4), r.height / Math.max(y1 - y0, 4))));
    this.follow = false;
    this.dirty = true;
  }

  draw() {
    this.dirty = false;
    const { canvas, ctx } = this;
    const dpr = window.devicePixelRatio || 1;
    const r = canvas.getBoundingClientRect();
    if (r.width < 10 || r.height < 10) return;
    if (canvas.width !== Math.round(r.width * dpr) || canvas.height !== Math.round(r.height * dpr)) {
      canvas.width = Math.round(r.width * dpr);
      canvas.height = Math.round(r.height * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, r.width, r.height);
    const s = this.store;
    const c = this._cols(s, this.map);
    const idx = c ? (this.cursorT === null ? c[0].length - 1 : Math.max(0, s.indexAt(this.cursorT))) : -1;
    if (c && this.follow && idx >= 0 && Number.isFinite(c[0][idx]) && Number.isFinite(c[1][idx])) {
      this.cx = c[0][idx];
      this.cy = c[1][idx];
    }
    const X = (x) => r.width / 2 + (x - this.cx) * this.scale;
    const Y = (y) => r.height / 2 - (y - this.cy) * this.scale;
    // metric grid
    const step = niceStep(70 / this.scale);
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255,255,255,.06)';
    ctx.fillStyle = '#8f988f';
    ctx.font = '10px ' + cssVar('--sans');
    ctx.beginPath();
    const gx0 = this.cx - r.width / 2 / this.scale;
    const gy0 = this.cy - r.height / 2 / this.scale;
    for (let x = Math.ceil(gx0 / step) * step; X(x) < r.width; x += step) {
      ctx.moveTo(Math.round(X(x)) + 0.5, 0);
      ctx.lineTo(Math.round(X(x)) + 0.5, r.height);
      ctx.fillText(label(x, this.unit), X(x) + 3, r.height - 22);
    }
    for (let y = Math.ceil(gy0 / step) * step; Y(y) > 0; y += step) {
      ctx.moveTo(0, Math.round(Y(y)) + 0.5);
      ctx.lineTo(r.width, Math.round(Y(y)) + 0.5);
      ctx.fillText(label(y, this.unit), r.width - 44, Y(y) - 3);
    }
    ctx.stroke();
    if (this.mode === 'profile') {
      ctx.strokeStyle = 'rgba(255,255,255,.35)';
      ctx.beginPath();
      ctx.moveTo(0, Y(0));
      ctx.lineTo(r.width, Y(0));
      ctx.stroke();
    }
    const honey = cssVar('--honey');
    const sc = this.scene;
    // scene objects from module state (plan view only: they are positions in the horizontal plane)
    if (sc && this.mode === 'plan') {
      for (const p of sc.platforms || []) {
        ctx.save();
        ctx.translate(X(p.position[0]), Y(p.position[1]));
        ctx.rotate(-(p.heading || 0));
        const L = Math.max(6, (p.length || 6) * this.scale);
        const W = Math.max(4, (p.width || 2.5) * this.scale);
        ctx.fillStyle = 'rgba(127,212,146,.22)';
        ctx.strokeStyle = '#7fd492';
        ctx.fillRect(-L / 2, -W / 2, L, W);
        ctx.strokeRect(-L / 2, -W / 2, L, W);
        ctx.restore();
        ctx.fillStyle = '#7fd492';
        ctx.fillText(p.id, X(p.position[0]) + 8, Y(p.position[1]) - 8);
      }
      if (sc.path && sc.path.length > 1) {
        ctx.strokeStyle = '#8fc3d6';
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        sc.path.forEach((q, i) => (i ? ctx.lineTo(X(q[0]), Y(q[1])) : ctx.moveTo(X(q[0]), Y(q[1]))));
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (sc.goal) {
        ctx.strokeStyle = '#8fc3d6';
        ctx.beginPath();
        ctx.arc(X(sc.goal[0]), Y(sc.goal[1]), 7, 0, 6.3);
        ctx.stroke();
      }
      for (const v of (sc.vehicles || []).slice(1)) {
        ctx.fillStyle = '#d99bd0';
        ctx.beginPath();
        ctx.arc(X(v.position[0]), Y(v.position[1]), 4, 0, 6.3);
        ctx.fill();
        ctx.fillText(v.id, X(v.position[0]) + 7, Y(v.position[1]) + 4);
      }
    }
    const path = (cols, n, color, dash, width) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.beginPath();
      let pen = false;
      const stride = Math.max(1, Math.floor(n / 6000));
      for (let i = 0; i < n; i += stride) {
        const x = cols[0][i];
        const y = cols[1][i];
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          pen = false;
          continue;
        }
        if (pen) ctx.lineTo(X(x), Y(y));
        else ctx.moveTo(X(x), Y(y));
        pen = true;
      }
      ctx.stroke();
      ctx.setLineDash([]);
    };
    const refRun = this._cols(this.refStore, this.map);
    if (refRun) path(refRun, refRun[0].length, cssVar('--plot-ref'), [2, 4], 1.2);
    if (this.map.ref) {
      const truth = this._cols(s, this.map.ref);
      if (truth) path(truth, idx + 1, '#8fc3d6', [5, 4], 1.2);
    }
    if (!c) return;
    path(c, idx + 1, honey, [], 1.8);
    if (idx >= 0 && Number.isFinite(c[0][idx]) && Number.isFinite(c[1][idx])) {
      const px = X(c[0][idx]);
      const py = Y(c[1][idx]);
      ctx.fillStyle = '#fff';
      ctx.strokeStyle = honey;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(px, py, 5, 0, 6.3);
      ctx.fill();
      ctx.stroke();
      // direction of travel from the last two recorded points
      const j = Math.max(0, idx - 3);
      const dx = c[0][idx] - c[0][j];
      const dy = c[1][idx] - c[1][j];
      const d = Math.hypot(dx, dy);
      if (d > 1e-3) {
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px + (dx / d) * 16, py - (dy / d) * 16);
        ctx.stroke();
      }
    }
  }
}

function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(Math.max(raw, 1e-9)));
  const n = raw / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

function label(v, unit = 'm') {
  if (unit !== 'm') return Math.round(v * 100) / 100 + ' ' + unit;
  const a = Math.abs(v);
  return (a >= 1000 ? (v / 1000).toFixed(a >= 10000 ? 0 : 1) + ' km' : (Math.round(v * 100) / 100) + ' m');
}
