// Post-run analysis computed only from recorded telemetry and events.

/** Per-channel statistics over finite samples (time-weighted mean by trapezoid). */
export function channelStats(store, id) {
  const col = store.column(id);
  const t = store.time();
  let n = 0;
  let min = Infinity;
  let max = -Infinity;
  let tMin = null;
  let tMax = null;
  let sum = 0;
  let sumSq = 0;
  let area = 0;
  let span = 0;
  let first = null;
  let last = null;
  let prevT = null;
  let prevV = null;
  for (let i = 0; i < col.length; i += 1) {
    const v = col[i];
    if (!Number.isFinite(v)) {
      prevT = null;
      continue;
    }
    if (first === null) first = v;
    last = v;
    n += 1;
    sum += v;
    sumSq += v * v;
    if (v < min) {
      min = v;
      tMin = t[i];
    }
    if (v > max) {
      max = v;
      tMax = t[i];
    }
    if (prevT !== null) {
      const dt = t[i] - prevT;
      area += 0.5 * (v + prevV) * dt;
      span += dt;
    }
    prevT = t[i];
    prevV = v;
  }
  if (n === 0) return { n: 0, min: null, max: null, mean: null, rms: null, first: null, last: null, tMin: null, tMax: null, integral: null };
  return {
    n,
    min,
    max,
    tMin,
    tMax,
    mean: span > 0 ? area / span : sum / n,
    rms: Math.sqrt(sumSq / n),
    first,
    last,
    integral: area // channel unit x seconds (e.g. W·s = J for a power channel)
  };
}

/**
 * Anomaly detection from recorded data:
 *  - LIMIT_HIGH / LIMIT_LOW: a channel left its declared operating limits (one anomaly per excursion)
 *  - NON_FINITE: the engine produced NaN/Infinity on a channel (count)
 *  - TIME_GAP: a gap in the time base larger than `gapFactor` x the median step
 *  - REJECTED_SAMPLES: samples refused for bad or non-monotonic time
 */
export function detectAnomalies(store, { gapFactor = 8 } = {}) {
  const out = [];
  const t = store.time();
  for (let c = 0; c < store.channels.length; c += 1) {
    const ch = store.channels[c];
    const col = store.column(ch.id);
    if (store.nonFinite[c] > 0) {
      out.push({ code: 'NON_FINITE', severity: 'critical', channel: ch.id, t: null, message: `${ch.label}: ${store.nonFinite[c]} non-finite value(s) from the engine were recorded as gaps` });
    }
    for (const [bound, code, cmp] of [
      ['max', 'LIMIT_HIGH', (v, b) => v > b],
      ['min', 'LIMIT_LOW', (v, b) => v < b]
    ]) {
      const b = ch[bound];
      if (b === undefined) continue;
      let inside = false;
      let start = 0;
      let peak = 0;
      for (let i = 0; i <= col.length; i += 1) {
        const v = i < col.length ? col[i] : NaN;
        const viol = Number.isFinite(v) && cmp(v, b);
        if (viol && !inside) {
          inside = true;
          start = t[i];
          peak = v;
        } else if (viol) {
          if (cmp(v, peak)) peak = v;
        } else if (inside && (Number.isFinite(v) || i === col.length)) {
          inside = false;
          const end = t[Math.min(i, col.length - 1)];
          out.push({
            code,
            severity: 'warn',
            channel: ch.id,
            t: start,
            tEnd: end,
            peak,
            limit: b,
            message: `${ch.label} ${bound === 'max' ? 'above' : 'below'} its ${bound === 'max' ? 'upper' : 'lower'} limit of ${b} ${ch.unit} (peak ${round(peak, 4)} ${ch.unit}) from t=${round(start, 3)} s to t=${round(end, 3)} s`
          });
        }
      }
    }
  }
  if (t.length > 4) {
    const steps = [];
    for (let i = 1; i < t.length; i += 1) steps.push(t[i] - t[i - 1]);
    const sorted = steps.slice().sort((a, b) => a - b);
    const med = sorted[sorted.length >> 1];
    if (med > 0) {
      let gaps = 0;
      let worst = 0;
      let at = 0;
      for (let i = 0; i < steps.length; i += 1) {
        if (steps[i] > gapFactor * med) {
          gaps += 1;
          if (steps[i] > worst) {
            worst = steps[i];
            at = t[i];
          }
        }
      }
      if (gaps) out.push({ code: 'TIME_GAP', severity: 'warn', channel: null, t: at, message: `${gaps} gap(s) in the telemetry time base; the largest is ${round(worst, 4)} s at t=${round(at, 3)} s (median step ${round(med, 5)} s)` });
    }
  }
  if (store.rejected > 0) {
    out.push({ code: 'REJECTED_SAMPLES', severity: 'warn', channel: null, t: null, message: `${store.rejected} sample(s) were refused because their time stamp was not finite or went backwards` });
  }
  return out;
}

export function round(v, digits = 3) {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

/** Full analysis block stored in a run record. */
export function analyseRun(store, events = []) {
  const stats = {};
  for (const ch of store.channels) stats[ch.id] = channelStats(store, ch.id);
  const anomalies = detectAnomalies(store);
  const critical = events.filter((e) => e.severity === 'critical');
  const warnings = events.filter((e) => e.severity === 'warn');
  return {
    stats,
    anomalies,
    eventCounts: { total: events.length, critical: critical.length, warn: warnings.length },
    duration: store.length ? store.tEnd - store.tStart : 0
  };
}

/** Channel-by-channel comparison of two runs' statistics (for the experiment comparison view). */
export function compareRuns(a, b) {
  const rows = [];
  const ids = new Set([...Object.keys(a.analysis.stats), ...Object.keys(b.analysis.stats)]);
  const chanA = new Map(a.telemetry.channels.map((c) => [c.id, c]));
  const chanB = new Map(b.telemetry.channels.map((c) => [c.id, c]));
  for (const id of ids) {
    const ca = chanA.get(id);
    const cb = chanB.get(id);
    const sa = a.analysis.stats[id];
    const sb = b.analysis.stats[id];
    const comparable = Boolean(ca && cb && ca.unit === cb.unit);
    const row = { id, label: (ca || cb).label, unit: (ca || cb).unit, comparable, a: sa || null, b: sb || null, delta: null };
    if (comparable && sa && sb && sa.n && sb.n) {
      row.delta = { mean: sb.mean - sa.mean, max: sb.max - sa.max, min: sb.min - sa.min, last: sb.last - sa.last };
    }
    rows.push(row);
  }
  return rows;
}
