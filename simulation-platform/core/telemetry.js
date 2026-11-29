// Telemetry store: the single place simulation outputs live once they leave an engine.
//
// Columnar Float64 storage on a shared time base. Charts, the telemetry panel, replay, analysis,
// CSV/JSON export and reports all read from here, so what a chart shows is by construction what the
// engine produced. Non-finite values are never stored as numbers that could leak into JSON: they are
// kept as gaps (NaN inside the typed array, `null` on export) and counted per channel.

import { isKnownUnit, UnitError } from './units.js';

/**
 * @typedef {Object} ChannelSpec
 * @property {string} id        stable identifier, e.g. "alt"
 * @property {string} label     human label, e.g. "Altitude"
 * @property {string} unit      unit name from core/units.js (values are stored in this unit)
 * @property {string} [group]   panel group: position | velocity | attitude | power | propulsion | navigation | environment | mission | system
 * @property {number} [min]     operating limit; samples below raise a limit anomaly in analysis
 * @property {number} [max]     operating limit; samples above raise a limit anomaly in analysis
 * @property {number} [digits]  decimals for display
 * @property {string} [source]  where the engine gets it: "state" | "sensor" | "estimate" | "derived"
 */

const GROUPS = ['position', 'velocity', 'attitude', 'power', 'propulsion', 'navigation', 'environment', 'mission', 'system'];

export function validateChannels(channels) {
  const issues = [];
  const seen = new Set();
  if (!Array.isArray(channels) || channels.length === 0) return ['A module must declare at least one telemetry channel'];
  for (const c of channels) {
    if (!c || typeof c.id !== 'string' || !/^[a-z][a-z0-9_]*$/i.test(c.id)) {
      issues.push(`Channel id "${c && c.id}" must be an identifier`);
      continue;
    }
    if (c.id === 't') issues.push('Channel id "t" is reserved for simulation time');
    if (seen.has(c.id)) issues.push(`Duplicate channel id "${c.id}"`);
    seen.add(c.id);
    if (!c.label) issues.push(`Channel "${c.id}" has no label`);
    if (!isKnownUnit(c.unit)) issues.push(`Channel "${c.id}" uses unknown unit "${c.unit}"`);
    if (c.group && !GROUPS.includes(c.group)) issues.push(`Channel "${c.id}" uses unknown group "${c.group}"`);
    if (c.min !== undefined && c.max !== undefined && !(c.min < c.max)) issues.push(`Channel "${c.id}" has min >= max`);
  }
  return issues;
}

export class TelemetryStore {
  /**
   * @param {ChannelSpec[]} channels
   * @param {{capacity?:number}} [opts] capacity = maximum samples kept; when full the store thins itself
   *        by dropping every second stored sample (keeping first and last), so long runs stay bounded
   *        in memory while the whole time span remains plottable.
   */
  constructor(channels, opts = {}) {
    const issues = validateChannels(channels);
    if (issues.length) throw new UnitError('Invalid telemetry channels: ' + issues.join('; '));
    this.channels = channels.map((c) => ({ ...c }));
    this.index = new Map(this.channels.map((c, i) => [c.id, i]));
    this.capacity = Math.max(64, opts.capacity || 200000);
    this.length = 0;
    this.t = new Float64Array(Math.min(4096, this.capacity));
    this.cols = this.channels.map(() => new Float64Array(this.t.length));
    this.nonFinite = this.channels.map(() => 0);
    this.rejected = 0; // samples refused (bad or non-monotonic time)
    this.thinned = 0; // how many times the store halved its resolution
    this.total = 0; // samples accepted since the last clear, before thinning
  }

  clear() {
    this.length = 0;
    this.total = 0;
    this.rejected = 0;
    this.thinned = 0;
    this.nonFinite.fill(0);
  }

  _grow() {
    if (this.t.length >= this.capacity) {
      // thin: keep every second sample plus the last one
      let w = 0;
      const n = this.length;
      for (let r = 0; r < n; r += 2) {
        this.t[w] = this.t[r];
        for (const col of this.cols) col[w] = col[r];
        w += 1;
      }
      if ((n - 1) % 2 !== 0) {
        this.t[w] = this.t[n - 1];
        for (const col of this.cols) col[w] = col[n - 1];
        w += 1;
      }
      this.length = w;
      this.thinned += 1;
      return;
    }
    const size = Math.min(this.capacity, this.t.length * 2);
    const nt = new Float64Array(size);
    nt.set(this.t.subarray(0, this.length));
    this.t = nt;
    this.cols = this.cols.map((col) => {
      const nc = new Float64Array(size);
      nc.set(col.subarray(0, this.length));
      return nc;
    });
  }

  /**
   * Append one sample. `values` maps channel id -> number in the channel's declared unit.
   * Missing channels are stored as gaps. Returns false when the sample was refused.
   */
  append(t, values) {
    if (!Number.isFinite(t)) {
      this.rejected += 1;
      return false;
    }
    if (this.length > 0 && t < this.t[this.length - 1]) {
      this.rejected += 1;
      return false;
    }
    if (this.length === this.t.length) this._grow();
    const i = this.length;
    this.t[i] = t;
    for (let c = 0; c < this.channels.length; c += 1) {
      const v = values[this.channels[c].id];
      if (v === undefined || v === null) {
        this.cols[c][i] = NaN;
      } else if (typeof v === 'number' && Number.isFinite(v)) {
        this.cols[c][i] = v;
      } else {
        this.cols[c][i] = NaN;
        this.nonFinite[c] += 1;
      }
    }
    this.length += 1;
    this.total += 1;
    return true;
  }

  get tStart() {
    return this.length ? this.t[0] : 0;
  }

  get tEnd() {
    return this.length ? this.t[this.length - 1] : 0;
  }

  column(id) {
    const c = this.index.get(id);
    if (c === undefined) throw new Error(`Unknown channel "${id}"`);
    return this.cols[c].subarray(0, this.length);
  }

  time() {
    return this.t.subarray(0, this.length);
  }

  /** Index of the last sample with time <= t (binary search); -1 when before the first sample. */
  indexAt(t) {
    let lo = 0;
    let hi = this.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.t[mid] <= t) {
        ans = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return ans;
  }

  /** Values of every channel at the last sample with time <= t (null for gaps). */
  sampleAt(t) {
    const i = this.indexAt(t);
    if (i < 0) return null;
    const out = { t: this.t[i] };
    for (let c = 0; c < this.channels.length; c += 1) {
      const v = this.cols[c][i];
      out[this.channels[c].id] = Number.isFinite(v) ? v : null;
    }
    return out;
  }

  latest() {
    return this.length ? this.sampleAt(this.t[this.length - 1]) : null;
  }

  /**
   * Min/max decimation of one channel over [t0, t1] to at most `buckets` buckets, for plotting.
   * Returns {t, lo, hi} arrays; every extreme in the raw data survives, so spikes are never hidden.
   */
  window(id, t0, t1, buckets = 800) {
    const col = this.column(id);
    const n = this.length;
    if (n === 0) return { t: [], lo: [], hi: [] };
    const a = Math.max(0, this.indexAt(t0));
    const b = Math.max(a, this.indexAt(t1));
    const count = b - a + 1;
    const T = [];
    const lo = [];
    const hi = [];
    if (count <= buckets) {
      for (let i = a; i <= b; i += 1) {
        const v = col[i];
        if (!Number.isFinite(v)) continue;
        T.push(this.t[i]);
        lo.push(v);
        hi.push(v);
      }
      return { t: T, lo, hi };
    }
    const size = count / buckets;
    for (let k = 0; k < buckets; k += 1) {
      const s = a + Math.floor(k * size);
      const e = Math.min(b + 1, a + Math.floor((k + 1) * size));
      let mn = Infinity;
      let mx = -Infinity;
      for (let i = s; i < e; i += 1) {
        const v = col[i];
        if (!Number.isFinite(v)) continue;
        if (v < mn) mn = v;
        if (v > mx) mx = v;
      }
      if (mn === Infinity) continue;
      T.push(this.t[s + ((e - s) >> 1)]);
      lo.push(mn);
      hi.push(mx);
    }
    return { t: T, lo, hi };
  }

  /** Plain-JSON columnar snapshot; gaps become null so the result is always valid JSON. */
  toJSON() {
    const n = this.length;
    const cols = {};
    for (let c = 0; c < this.channels.length; c += 1) {
      const src = this.cols[c];
      const arr = new Array(n);
      for (let i = 0; i < n; i += 1) arr[i] = Number.isFinite(src[i]) ? src[i] : null;
      cols[this.channels[c].id] = arr;
    }
    return {
      channels: this.channels,
      t: Array.from(this.t.subarray(0, n)),
      columns: cols,
      stats: { samples: n, accepted: this.total, rejected: this.rejected, thinned: this.thinned, nonFinite: Object.fromEntries(this.channels.map((c, i) => [c.id, this.nonFinite[i]])) }
    };
  }

  static fromJSON(obj, opts) {
    const store = new TelemetryStore(obj.channels, opts);
    const n = obj.t.length;
    for (let i = 0; i < n; i += 1) {
      const values = {};
      for (const c of obj.channels) values[c.id] = obj.columns[c.id][i];
      store.append(obj.t[i], values);
    }
    return store;
  }
}
