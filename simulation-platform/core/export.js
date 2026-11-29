// Export and reporting: CSV, structured JSON and a branded engineering report (HTML, printed to PDF
// by the browser). Everything here is a pure function of a run record, so it is covered by tests and
// a report can never show a number that is not in the recorded data.

import { unitLabel } from './units.js';
import { FIDELITY_LABEL } from './contract.js';
import { findNonFinite, PARAM_GROUPS, getPath } from './scenario.js';
import { round } from './analysis.js';

function csvCell(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  const s = String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/** Telemetry as CSV: first row ids, second row units, then one row per sample. Gaps are empty cells. */
export function telemetryToCSV(telemetry) {
  const ids = telemetry.channels.map((c) => c.id);
  const lines = [['t', ...ids].join(','), ['s', ...telemetry.channels.map((c) => csvCell(c.unit))].join(',')];
  const n = telemetry.t.length;
  for (let i = 0; i < n; i += 1) {
    const row = [csvCell(telemetry.t[i])];
    for (const id of ids) row.push(csvCell(telemetry.columns[id][i]));
    lines.push(row.join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

export function eventsToCSV(events) {
  const lines = ['t_s,severity,code,message'];
  for (const e of events) lines.push([csvCell(e.t), csvCell(e.severity), csvCell(e.code), csvCell(e.message)].join(','));
  return lines.join('\r\n') + '\r\n';
}

/** Strict JSON: throws rather than emit NaN/Infinity (which JSON.stringify would silently turn into null). */
export function runToJSON(run, space = 0) {
  const bad = findNonFinite(run);
  if (bad.length) throw new Error('Run record contains non-finite numbers at ' + bad.slice(0, 5).join(', '));
  return JSON.stringify(run, null, space);
}

const esc = (s) => String(s === null || s === undefined ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export function fmt(v, digits = 3) {
  if (v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v))) return '—';
  if (typeof v !== 'number') return String(v);
  const a = Math.abs(v);
  if (a !== 0 && (a >= 1e6 || a < 1e-3)) return v.toExponential(2);
  return String(round(v, a >= 100 ? Math.min(digits, 1) : digits));
}

/** Min/max-decimated polyline of one recorded channel as inline SVG. Returns '' when there is no data. */
export function svgChart(telemetry, id, { width = 640, height = 150, buckets = 320 } = {}) {
  const ch = telemetry.channels.find((c) => c.id === id);
  const col = telemetry.columns[id];
  const t = telemetry.t;
  if (!ch || !col) return '';
  const pts = [];
  for (let i = 0; i < t.length; i += 1) if (col[i] !== null && Number.isFinite(col[i])) pts.push([t[i], col[i]]);
  if (pts.length < 2) return '';
  const t0 = pts[0][0];
  const t1 = pts[pts.length - 1][0];
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of pts) {
    if (p[1] < lo) lo = p[1];
    if (p[1] > hi) hi = p[1];
  }
  if (hi === lo) {
    hi += 1;
    lo -= 1;
  }
  const L = 54;
  const R = 8;
  const T = 8;
  const B = 22;
  const X = (x) => L + ((x - t0) / (t1 - t0 || 1)) * (width - L - R);
  const Y = (y) => T + (1 - (y - lo) / (hi - lo)) * (height - T - B);
  // bucket to min/max pairs so spikes survive
  const size = Math.max(1, Math.ceil(pts.length / buckets));
  let d = '';
  for (let s = 0; s < pts.length; s += size) {
    let mn = pts[s];
    let mx = pts[s];
    for (let i = s; i < Math.min(pts.length, s + size); i += 1) {
      if (pts[i][1] < mn[1]) mn = pts[i];
      if (pts[i][1] > mx[1]) mx = pts[i];
    }
    const pair = mn[0] <= mx[0] ? [mn, mx] : [mx, mn];
    for (const p of pair) d += (d ? 'L' : 'M') + X(p[0]).toFixed(1) + ' ' + Y(p[1]).toFixed(1);
  }
  const limits = ['min', 'max']
    .filter((k) => ch[k] !== undefined && ch[k] >= lo && ch[k] <= hi)
    .map((k) => `<line class="lim" x1="${L}" x2="${width - R}" y1="${Y(ch[k]).toFixed(1)}" y2="${Y(ch[k]).toFixed(1)}"/>`)
    .join('');
  const u = unitLabel(ch.unit);
  return (
    `<svg class="hh-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(ch.label)} over time">` +
    `<rect class="plot" x="${L}" y="${T}" width="${width - L - R}" height="${height - T - B}"/>` +
    limits +
    `<path class="line" d="${d}"/>` +
    `<text class="ax" x="${L - 6}" y="${T + 9}" text-anchor="end">${esc(fmt(hi))}</text>` +
    `<text class="ax" x="${L - 6}" y="${height - B}" text-anchor="end">${esc(fmt(lo))}</text>` +
    `<text class="ax" x="${L}" y="${height - 6}">${esc(fmt(t0))} s</text>` +
    `<text class="ax" x="${width - R}" y="${height - 6}" text-anchor="end">${esc(fmt(t1))} s</text>` +
    `<text class="ttl" x="${L + 6}" y="${T + 13}">${esc(ch.label)}${u ? ' (' + esc(u) + ')' : ''}</text>` +
    '</svg>'
  );
}

/** Engineering conclusions derived only from recorded outcome, events and anomalies. */
export function conclusions(run) {
  const out = [];
  const a = run.analysis;
  if (run.outcome === 'completed') out.push('The simulation ran to completion.');
  else if (run.outcome === 'failed') out.push(`The simulation failed: ${run.error || 'engine error'}. Results up to the failure are reported.`);
  else out.push(`The simulation was ${run.outcome} before completing; results cover ${fmt(run.simDuration)} s of simulated time.`);
  if (a.anomalies.length === 0) out.push('No telemetry anomalies were detected: every channel with declared operating limits stayed inside them and the time base had no gaps.');
  else out.push(`${a.anomalies.length} telemetry anomal${a.anomalies.length === 1 ? 'y was' : 'ies were'} detected (listed under Detected anomalies).`);
  if (a.eventCounts.critical) out.push(`${a.eventCounts.critical} critical event(s) were raised by the engine.`);
  const classNote = {
    validated: 'The model has published validation results; see the model basis below for what was validated.',
    engineering: 'Results are engineering approximations. Use them for comparison and trade studies, not as predicted flight performance.',
    educational: 'This is a simplified model intended for understanding behaviour. Do not use the numbers for design decisions.',
    experimental: 'This is an experimental model without validation. Treat every number as indicative only.'
  }[run.fidelity];
  out.push(classNote);
  out.push('This report describes a simulation. Nothing in it is flight-certified or evidence of flight readiness.');
  return out;
}

export const REPORT_CSS = `
:root{--bg:#1d211f;--card:#272d29;--ink:#ebe7dd;--soft:#a9b0a8;--line:#363d38;--honey:#efb446;--alt:#232825}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:400 15px/1.55 "Source Sans 3","Segoe UI",Arial,sans-serif}
.doc{max-width:900px;margin:0 auto;padding:40px 32px 64px}
header.rep{display:flex;align-items:center;gap:14px;padding-bottom:18px;border-bottom:2px solid var(--honey);margin-bottom:26px}
header.rep img{height:40px}
.brand b{display:block;font:700 19px/1 "Barlow","Bahnschrift",sans-serif;letter-spacing:.12em;text-transform:uppercase}
.brand small{display:block;font:600 10px/1 "Barlow","Bahnschrift",sans-serif;letter-spacing:.32em;text-transform:uppercase;color:var(--honey);margin-top:5px}
.docid{margin-left:auto;text-align:right;font-size:12px;color:var(--soft);font-variant-numeric:tabular-nums}
h1{font:400 34px/1.15 "Newsreader",Georgia,serif;margin:0 0 6px}h2{font:400 23px/1.2 "Newsreader",Georgia,serif;margin:34px 0 10px;padding-top:14px;border-top:1px solid var(--line)}
p{margin:0 0 10px}.soft{color:var(--soft)}
.cls{display:inline-block;font-weight:700;font-size:12px;padding:3px 10px;border-radius:999px;background:#3a3222;color:var(--honey);margin:8px 0 0}
table{width:100%;border-collapse:collapse;font-size:13.5px;margin:6px 0 4px}th,td{text-align:left;padding:6px 10px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-weight:600;color:var(--soft)}td.n,th.n{text-align:right;font-variant-numeric:tabular-nums}
ul{margin:6px 0 0;padding-left:20px}li{margin-bottom:4px}
.charts{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.hh-chart{width:100%;height:auto;background:var(--alt);border:1px solid var(--line);border-radius:10px}
.hh-chart .plot{fill:none;stroke:var(--line)}.hh-chart .line{fill:none;stroke:var(--honey);stroke-width:1.4;stroke-linejoin:round}
.hh-chart .lim{stroke:#e06a52;stroke-width:1;stroke-dasharray:5 4}.hh-chart .ax{fill:var(--soft);font:11px "Source Sans 3",Arial,sans-serif}.hh-chart .ttl{fill:var(--ink);font:600 12px "Source Sans 3",Arial,sans-serif}
.sev-critical{color:#f08a78;font-weight:700}.sev-warn{color:var(--honey);font-weight:600}
footer.rep{margin-top:40px;padding-top:14px;border-top:1px solid var(--line);font-size:12px;color:var(--soft)}
@media print{:root{--bg:#fff;--card:#fff;--ink:#1c2420;--soft:#56605a;--line:#d9d4c8;--honey:#8f5c00;--alt:#faf7f1}.doc{padding:0}.cls{background:#fbf0d9}h2{break-after:avoid}table,.hh-chart{break-inside:avoid}@page{margin:16mm}}
`;

/**
 * Branded engineering report for one run.
 * @param {Object} run  hh.run/1 record
 * @param {{parameters?:Object[], logoUrl?:string, objective?:string, chartIds?:string[], maxCharts?:number}} [opts]
 */
export function buildReportHTML(run, opts = {}) {
  const specs = opts.parameters || [];
  const tel = run.telemetry;
  const stats = run.analysis.stats;
  const chartIds = (opts.chartIds || tel.channels.map((c) => c.id)).filter((id) => stats[id] && stats[id].n > 1).slice(0, opts.maxCharts || 12);
  const section = (group) => {
    const rows = specs
      .filter((p) => p.group === group)
      .map((p) => {
        const v = getPath(run.config, p.path);
        const shown = p.type === 'enum' ? (p.options.find((o) => o.value === v) || { label: v }).label : typeof v === 'boolean' ? (v ? 'On' : 'Off') : fmt(v, 4);
        return `<tr><td>${esc(p.label)}</td><td class="n">${esc(shown)}</td><td>${esc(p.unit ? unitLabel(p.unit) : '')}</td></tr>`;
      });
    return rows.length ? `<table><thead><tr><th>Parameter</th><th class="n">Value</th><th>Unit</th></tr></thead><tbody>${rows.join('')}</tbody></table>` : '';
  };
  const groupTitles = Object.fromEntries(PARAM_GROUPS);
  const cfgBlocks = [
    ['Aircraft and system configuration', ['aircraft', 'components', 'sensors']],
    ['Initial and flight conditions', ['flight']],
    ['Environmental conditions', ['environment']],
    ['Mission profile', ['mission']],
    ['Simulation parameters', ['simulation']]
  ]
    .map(([title, groups]) => {
      const body = groups.map((g) => { const s = section(g); return s ? (groups.length > 1 ? `<p class="soft">${esc(groupTitles[g])}</p>` : '') + s : ''; }).join('');
      return body ? `<h2>${esc(title)}</h2>${body}` : '';
    })
    .join('');
  const known = new Set(specs.map((p) => p.path));
  const rawCfg = specs.length === 0 || Object.keys(run.config || {}).some((k) => ![...known].some((p) => p === k || p.startsWith(k + '.')))
    ? `<h2>Configuration (as sent to the engine)</h2><pre style="white-space:pre-wrap;font-size:12px;background:var(--alt);border:1px solid var(--line);border-radius:10px;padding:12px">${esc(JSON.stringify(run.config, null, 2))}</pre>`
    : '';
  const statRows = tel.channels
    .map((c) => {
      const s = stats[c.id];
      if (!s || !s.n) return `<tr><td>${esc(c.label)}</td><td>${esc(unitLabel(c.unit))}</td><td class="n" colspan="5">no data recorded</td></tr>`;
      return `<tr><td>${esc(c.label)}</td><td>${esc(unitLabel(c.unit))}</td><td class="n">${fmt(s.min)}</td><td class="n">${fmt(s.mean)}</td><td class="n">${fmt(s.max)}</td><td class="n">${fmt(s.last)}</td><td class="n">${s.n}</td></tr>`;
    })
    .join('');
  const crit = run.events.filter((e) => e.severity !== 'info').slice(0, 200);
  const eventRows = crit.map((e) => `<tr><td class="n">${fmt(e.t)}</td><td class="sev-${esc(e.severity)}">${esc(e.severity)}</td><td>${esc(e.code)}</td><td>${esc(e.message)}</td></tr>`).join('');
  const anomalies = run.analysis.anomalies;
  const list = (items) => (items && items.length ? `<ul>${items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '<p class="soft">None recorded.</p>');
  const title = run.label || (run.scenario ? run.scenario.name : run.moduleName + ' run');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Simulation report · Holy Hornet</title>
<link href="https://fonts.googleapis.com/css2?family=Newsreader:opsz,wght@6..72,400&family=Source+Sans+3:wght@400;600;700&family=Barlow:wght@600;700&display=swap" rel="stylesheet">
<style>${REPORT_CSS}</style></head><body><div class="doc">
<header class="rep">${opts.logoUrl ? `<img src="${esc(opts.logoUrl)}" alt="">` : ''}<div class="brand"><b>Holy Hornet</b><small>UAV Systems</small></div>
<div class="docid">Simulation engineering report<br>Run ${esc(run.id)}<br>${esc(run.startedAt || '')}</div></header>
<h1>${esc(title)}</h1>
<p class="soft">${esc(run.moduleName)} · engine ${esc(run.engine.name)} ${esc(run.engine.version)} (${esc(run.engine.runtime)}) · platform ${esc(run.platformVersion)}</p>
<span class="cls">${esc(FIDELITY_LABEL[run.fidelity] || run.fidelity)}</span>
<h2>Simulation objective</h2><p>${esc(opts.objective || (run.scenario && run.scenario.description) || 'No objective was entered for this run.')}</p>
<table><tbody>
<tr><th>Scenario</th><td>${esc(run.scenario ? `${run.scenario.name} (revision ${run.scenario.revision})` : 'Unsaved configuration')}</td></tr>
<tr><th>Outcome</th><td>${esc(run.outcome)}${run.error ? ' — ' + esc(run.error) : ''}</td></tr>
<tr><th>Simulated time</th><td>${fmt(run.simDuration)} s</td></tr>
<tr><th>Wall-clock time</th><td>${fmt(run.wallDuration)} s</td></tr>
<tr><th>Samples recorded</th><td>${tel.stats.samples}${tel.stats.thinned ? ` (thinned ${tel.stats.thinned}× from ${tel.stats.accepted})` : ''}</td></tr>
</tbody></table>
${cfgBlocks}${rawCfg}
<h2>Model basis and assumptions</h2><p>${esc(run.fidelityNote)}</p>${list(run.assumptions)}
<h2>Performance results</h2>
<table><thead><tr><th>Channel</th><th>Unit</th><th class="n">Min</th><th class="n">Mean</th><th class="n">Max</th><th class="n">Final</th><th class="n">Samples</th></tr></thead><tbody>${statRows}</tbody></table>
<h2>Telemetry</h2>${chartIds.length ? `<div class="charts">${chartIds.map((id) => svgChart(tel, id)).join('')}</div>` : '<p class="soft">No telemetry was recorded.</p>'}
<h2>Critical events</h2>${eventRows ? `<table><thead><tr><th class="n">t (s)</th><th>Severity</th><th>Code</th><th>Event</th></tr></thead><tbody>${eventRows}</tbody></table>` : '<p class="soft">The engine raised no warnings or critical events.</p>'}
<h2>Detected anomalies</h2>${anomalies.length ? `<ul>${anomalies.map((a) => `<li><span class="sev-${esc(a.severity)}">${esc(a.code)}</span> ${esc(a.message)}</li>`).join('')}</ul>` : '<p class="soft">None detected in the recorded telemetry.</p>'}
<h2>Engineering conclusions</h2>${list(conclusions(run))}
<h2>Model limitations</h2>${list(run.limitations)}
<footer class="rep">Generated by the Holy Hornet Simulation Platform ${esc(run.platformVersion)} from recorded simulation output. Simulation results only: not flight-certified and not evidence of flight readiness. © Holy Hornet UAV Systems &amp; Consultancy</footer>
</div></body></html>`;
}
