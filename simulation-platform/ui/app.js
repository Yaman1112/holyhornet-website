// Holy Hornet Simulation Platform shell: overview dashboard, simulation workspace, results and
// diagnostics. All numbers shown come from SimulationSession / TelemetryStore / RunStore.

import { SimulationManager, PLATFORM_VERSION } from '../core/manager.js';
import { LIFECYCLE, FIDELITY_LABEL } from '../core/contract.js';
import { TelemetryStore } from '../core/telemetry.js';
import { ScenarioStore, RunStore, createScenario, defaultConfig, checkValue, getPath, setPath, diffConfigs, PARAM_GROUPS, SCENARIO_SCHEMA } from '../core/scenario.js';
import { ReplayPlayer } from '../core/replay.js';
import { telemetryToCSV, runToJSON, buildReportHTML, fmt } from '../core/export.js';
import { compareRuns } from '../core/analysis.js';
import { unitLabel } from '../core/units.js';
import { CATALOGUE, registerAll, catalogueEntry } from '../modules/registry.js';
import { IdbBackend } from './storage.js';
import { TimeChart } from './chart.js';
import { TrajectoryView } from './view.js';
import { h, clear, toast, download, pickFile, promptText, confirmBox, dialog, fmtNum, fmtTime } from './dom.js';

const CFG = Object.assign({ projectsBase: '/projects', siteBase: '/', logo: '/assets/logo-mark.png' }, window.HH_PLATFORM || {});
const manager = registerAll(new SimulationManager());
const backend = new IdbBackend();
const scenarios = new ScenarioStore(backend);
const runs = new RunStore(backend);
const L = LIFECYCLE;

// Handle for diagnostics and the browser integration checks in tools/browser_checks.js.
window.hhPlatform = { manager, scenarios, runs, config: CFG, version: PLATFORM_VERSION, session: null };

const root = document.getElementById('app');
let teardown = null; // cleanup of the current page

const ICON = {
  play: 'M8 5v14l11-7z',
  pause: 'M6 5h4v14H6zm8 0h4v14h-4z',
  stop: 'M6 6h12v12H6z',
  step: 'M6 5l9 7-9 7zM17 5h2v14h-2z',
  reset: 'M12 5V2L7 6l5 4V7a5 5 0 1 1-5 5H5a7 7 0 1 0 7-7z'
};
const icon = (name) => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', ICON[name]);
  s.append(p);
  return s;
};

const FID_PILL = { validated: 'ok', engineering: 'info', educational: 'warn', experimental: 'bad' };
const LIFE_PILL = { created: '', initialized: '', configured: 'info', ready: 'info', running: 'ok run', paused: 'warn', completed: 'ok', stopped: 'warn', failed: 'bad' };

// ---- shell -----------------------------------------------------------------------------------
function shell(active, ctx) {
  const theme = h('button', { class: 'btn icon', title: 'Switch colour theme', 'aria-label': 'Switch colour theme', onclick: () => {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('hh-theme', next); } catch (e) { /* private mode */ }
    window.dispatchEvent(new Event('hh-theme'));
  } }, '◐');
  const link = (href, label, key) => h('a', { href, 'aria-current': active === key ? 'page' : null }, label);
  const top = h('header', { class: 'top' },
    h('a', { class: 'mark', href: CFG.siteBase, 'aria-label': 'Holy Hornet UAV Systems, home' }, h('img', { src: CFG.logo, alt: '' }), h('span', {}, h('b', { text: 'Holy Hornet' }), h('small', { text: 'Simulation Platform' }))),
    h('nav', { 'aria-label': 'Platform' }, link('#/', 'Overview', 'overview'), link('#/results', 'Results', 'results'), link('#/health', 'System health', 'health')),
    h('div', { class: 'ctx grow' }, ctx || null),
    theme);
  const main = h('main', { class: 'main', id: 'main' });
  clear(root).append(h('div', { class: 'app' }, top, main));
  return main;
}

// ---- overview --------------------------------------------------------------------------------
async function overviewPage() {
  const main = shell('overview');
  const page = h('div', { class: 'page' });
  main.append(page);
  const [allRuns, allScn] = await Promise.all([runs.list(), scenarios.list()]);
  const adapted = CATALOGUE.filter((c) => c.integration === 'adapter');
  page.append(
    h('span', { class: 'kicker', text: 'Simulations' }),
    h('h1', {}, 'Simulation ', h('em', { text: 'platform' })),
    h('p', { class: 'lead', text: 'Every Holy Hornet simulator in one place: configure a system, define a scenario, run it, watch live telemetry, analyse the results and produce an engineering report. Each module states what kind of model it is and what it has been checked against.' }),
    h('div', { class: 'grid kpis', style: { marginTop: '24px' } },
      kpi(CATALOGUE.length, 'Simulation modules', 'published under holyhornet.com/projects'),
      kpi(adapted.length, 'Run in the unified workspace', `${CATALOGUE.length - adapted.length} open in their own interface`),
      kpi(allScn.length, 'Saved scenarios', 'stored in this browser'),
      kpi(allRuns.length, 'Recorded runs', allRuns.length ? 'latest ' + new Date(allRuns[0].startedAt || Date.now()).toLocaleString() : 'none yet')));

  let filter = 'all';
  const grid = h('div', { class: 'grid mods' });
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Filter modules' });
  const filters = [['all', 'All'], ['workspace', 'Unified workspace'], ['flight', 'Flight and autonomy'], ['surveillance', 'Detection'], ['operations', 'Operations']];
  const paint = () => {
    clear(seg);
    for (const [k, label] of filters) seg.append(h('button', { 'aria-pressed': String(filter === k), onclick: () => { filter = k; paint(); }, text: label }));
    clear(grid);
    const list = CATALOGUE.filter((c) => filter === 'all' || (filter === 'workspace' ? c.integration === 'adapter' : c.category === filter))
      .sort((a, b) => (a.integration === b.integration ? 0 : a.integration === 'adapter' ? -1 : 1));
    for (const c of list) grid.append(moduleCard(c));
  };
  paint();
  page.append(h('div', { class: 'sec-h' }, h('h2', { text: 'Simulation modules' }), h('div', { class: 'aside' }, seg)), grid);

  page.append(h('div', { class: 'sec-h' }, h('h2', { text: 'Recent runs' }), h('a', { class: 'aside', href: '#/results', text: 'All results →' })));
  page.append(allRuns.length ? runTable(allRuns.slice(0, 5), { compact: true }) : h('div', { class: 'empty', text: 'No runs recorded yet. Open a module in the workspace and run a scenario.' }));
}

function kpi(value, label, sub) {
  return h('div', { class: 'card kpi' }, h('div', { class: 'l', text: label }), h('div', { class: 'v num', text: String(value) }), h('div', { class: 's', text: sub }));
}

function moduleCard(c) {
  const adapter = c.integration === 'adapter';
  return h('article', { class: 'card mod' },
    h('span', { class: 'dom', text: c.domain }),
    h('h3', { text: c.name }),
    h('p', { text: c.summary }),
    h('div', { class: 'row' },
      h('span', { class: 'pill ' + FID_PILL[c.fidelity], title: 'Model fidelity class' }, FIDELITY_LABEL[c.fidelity]),
      h('span', { class: 'pill ' + (adapter ? 'ok' : '') }, adapter ? 'Unified workspace' : 'Own interface')),
    h('details', {}, h('summary', { text: 'Engineering audit' }),
      h('dl', {},
        h('dt', { text: 'Method' }), h('dd', { text: c.method }),
        h('dt', { text: 'Engine and tests' }), h('dd', { text: `${c.engine}. ${c.tests}.` }),
        h('dt', { text: 'Lifecycle the engine has natively' }), h('dd', { text: c.native.join(', ') + (c.missing.length ? `. Not available: ${c.missing.join(', ')}.` : '.') }),
        h('dt', { text: 'Integration' }), h('dd', { text: c.hook }),
        h('dt', { text: 'Audit findings' }), h('dd', {}, h('ul', {}, c.findings.map((f) => h('li', { text: f })))))),
    h('div', { class: 'acts' },
      adapter ? h('a', { class: 'btn main', href: '#/sim/' + c.id, text: 'Open workspace' }) : null,
      h('a', { class: 'btn', href: `${CFG.projectsBase}/${c.id}/`, text: adapter ? 'Full simulator' : 'Open simulator' })));
}

// ---- results ---------------------------------------------------------------------------------
function runTable(list, { compact = false, selected = null, onChange = null } = {}) {
  const rows = list.map((r) => h('tr', {},
    compact ? null : h('td', {}, h('input', { type: 'checkbox', 'aria-label': 'Select run for comparison', checked: selected && selected.has(r.id), onchange: (e) => { if (e.target.checked) selected.add(r.id); else selected.delete(r.id); onChange(); } })),
    h('td', {}, h('b', { text: r.label || r.scenarioName || 'Unsaved configuration' }), h('div', { class: 'note', text: r.moduleName })),
    h('td', { text: r.startedAt ? new Date(r.startedAt).toLocaleString() : '—' }),
    h('td', {}, h('span', { class: 'pill ' + (LIFE_PILL[r.outcome] || '') }, h('i'), r.outcome)),
    h('td', { class: 'n', text: fmtTime(r.simDuration) }),
    h('td', { class: 'n', text: String(r.samples) }),
    h('td', { class: 'n' }, r.anomalies ? h('span', { class: 'pill warn', text: String(r.anomalies) }) : '0'),
    h('td', {}, h('div', { style: { display: 'flex', gap: '6px', justifyContent: 'flex-end', flexWrap: 'wrap' } },
      manager.has(r.moduleId) ? h('a', { class: 'btn sm', href: `#/sim/${r.moduleId}?run=${r.id}`, text: 'Replay' }) : null,
      h('button', { class: 'btn sm', onclick: () => openReport(r.id), text: 'Report' }),
      compact ? null : h('button', { class: 'btn sm', onclick: () => exportRun(r.id, 'csv'), text: 'CSV' }),
      compact ? null : h('button', { class: 'btn sm', onclick: () => exportRun(r.id, 'json'), text: 'JSON' }),
      compact ? null : h('button', { class: 'btn sm danger', onclick: async () => { if (await confirmBox('Delete this run?', 'The recorded telemetry and events of this run will be removed from this browser. This cannot be undone.', 'Delete')) { await runs.remove(r.id); route(); } }, text: 'Delete' })))));
  return h('div', { class: 'card', style: { padding: '6px 10px' } }, h('table', { class: 'tbl' },
    h('thead', {}, h('tr', {}, compact ? null : h('th', {}), h('th', { text: 'Run' }), h('th', { text: 'Started' }), h('th', { text: 'Outcome' }), h('th', { class: 'n', text: 'Sim time' }), h('th', { class: 'n', text: 'Samples' }), h('th', { class: 'n', text: 'Anomalies' }), h('th', {}))),
    h('tbody', {}, rows)));
}

async function openReport(id) {
  const run = await runs.get(id);
  if (!run) return toast('This run is no longer stored.', 'bad');
  const d = manager.descriptors().find((x) => x.id === run.moduleId);
  let html = buildReportHTML(run, { parameters: d ? d.parameters : [], logoUrl: new URL(CFG.logo, location.href).href });
  html = html.replace('</body>', '<button onclick="print()" style="position:fixed;right:16px;top:16px;padding:9px 16px;border:0;border-radius:999px;background:#efb446;color:#2a1d00;font:700 14px sans-serif;cursor:pointer" class="np">Print or save as PDF</button><style>@media print{.np{display:none}}</style></body>');
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  if (!window.open(url, '_blank')) download(`report-${run.id}.html`, html, 'text/html');
}

async function exportRun(id, kind) {
  const run = await runs.get(id);
  if (!run) return toast('This run is no longer stored.', 'bad');
  try {
    if (kind === 'csv') download(`${run.moduleId}-${run.id}.csv`, telemetryToCSV(run.telemetry), 'text/csv');
    else download(`${run.moduleId}-${run.id}.json`, runToJSON(run, 1), 'application/json');
  } catch (e) {
    toast('Export failed: ' + e.message, 'bad');
  }
}

async function resultsPage() {
  const main = shell('results');
  const page = h('div', { class: 'page' });
  main.append(page);
  const list = await runs.list();
  const selected = new Set();
  const cmpBtn = h('button', { class: 'btn main', disabled: true, text: 'Compare selected', onclick: () => compare() });
  const out = h('div', {});
  const onChange = () => { cmpBtn.disabled = selected.size !== 2; cmpBtn.textContent = selected.size === 2 ? 'Compare selected' : `Compare (select 2, ${selected.size} selected)`; };
  page.append(h('span', { class: 'kicker', text: 'Results' }), h('h1', { text: 'Runs, reports and comparison' }),
    h('p', { class: 'lead', text: 'Every run recorded in the workspace is kept in this browser with its configuration, telemetry, events and analysis. Replay it, export CSV or JSON, or open the engineering report and print it to PDF.' }),
    h('div', { class: 'sec-h' }, h('h2', { text: 'Recorded runs' }), h('div', { class: 'aside' }, cmpBtn)),
    list.length ? runTable(list, { selected, onChange }) : h('div', { class: 'empty', text: 'No runs recorded yet.' }), out);
  onChange();
  async function compare() {
    const [a, b] = await Promise.all([...selected].map((id) => runs.get(id)));
    if (!a || !b) return;
    const rows = compareRuns(a, b);
    const name = (r) => r.label || (r.scenario ? r.scenario.name : 'Unsaved') + ' · ' + new Date(r.startedAt).toLocaleTimeString();
    const cfgDiff = a.moduleId === b.moduleId ? diffConfigs(a.config, b.config) : null;
    clear(out).append(
      h('div', { class: 'sec-h' }, h('h2', { text: 'Comparison' }), h('span', { class: 'aside', text: `A = ${name(a)}   ·   B = ${name(b)}` })),
      cfgDiff === null ? h('div', { class: 'banner warn', text: 'These runs come from different modules; only channels with the same id and unit are compared.' })
        : h('div', { class: 'card', style: { padding: '6px 10px', marginBottom: '14px' } }, cfgDiff.length ? h('table', { class: 'tbl' }, h('thead', {}, h('tr', {}, h('th', { text: 'Configuration difference' }), h('th', { class: 'n', text: 'A' }), h('th', { class: 'n', text: 'B' }))), h('tbody', {}, cfgDiff.map((d) => h('tr', {}, h('td', { text: d.path }), h('td', { class: 'n', text: String(d.a) }), h('td', { class: 'n', text: String(d.b) }))))) : h('p', { class: 'note', style: { padding: '10px' }, text: 'The two runs used identical configurations.' })),
      h('div', { class: 'card', style: { padding: '6px 10px' } }, h('table', { class: 'tbl' },
        h('thead', {}, h('tr', {}, h('th', { text: 'Channel' }), h('th', { text: 'Unit' }), h('th', { class: 'n', text: 'Mean A' }), h('th', { class: 'n', text: 'Mean B' }), h('th', { class: 'n', text: 'Δ mean' }), h('th', { class: 'n', text: 'Max A' }), h('th', { class: 'n', text: 'Max B' }), h('th', { class: 'n', text: 'Final A' }), h('th', { class: 'n', text: 'Final B' }))),
        h('tbody', {}, rows.filter((r) => r.comparable).map((r) => h('tr', {}, h('td', { text: r.label }), h('td', { text: unitLabel(r.unit) }),
          h('td', { class: 'n', text: fmt(r.a && r.a.mean) }), h('td', { class: 'n', text: fmt(r.b && r.b.mean) }), h('td', { class: 'n', text: r.delta ? fmt(r.delta.mean) : '—' }),
          h('td', { class: 'n', text: fmt(r.a && r.a.max) }), h('td', { class: 'n', text: fmt(r.b && r.b.max) }), h('td', { class: 'n', text: fmt(r.a && r.a.last) }), h('td', { class: 'n', text: fmt(r.b && r.b.last) })))))));
    out.scrollIntoView({ behavior: 'smooth' });
  }
}

// ---- system health ---------------------------------------------------------------------------
async function healthPage() {
  const main = shell('health');
  const page = h('div', { class: 'page' });
  main.append(page);
  page.append(h('span', { class: 'kicker', text: 'System health' }), h('h1', { text: 'Diagnostics' }),
    h('p', { class: 'lead', text: 'Live checks of this browser and of each simulation engine. Nothing here is cached: every row is measured when the page opens.' }));
  const row = (name, state, detail) => h('tr', {}, h('td', { text: name }), h('td', {}, h('span', { class: 'pill ' + (state === true ? 'ok' : state === false ? 'bad' : 'warn') }, h('i'), state === true ? 'OK' : state === false ? 'Failed' : state)), h('td', { class: 'note', text: detail }));
  const body = h('tbody', {});
  page.append(h('div', { class: 'sec-h' }, h('h2', { text: 'Browser' })), h('div', { class: 'card', style: { padding: '6px 10px' } }, h('table', { class: 'tbl' }, body)));
  body.append(row('Web Workers', typeof Worker === 'function', 'Engines run off the main thread so the interface stays responsive.'));
  body.append(row('WebAssembly', typeof WebAssembly === 'object', 'Python engines run on Pyodide (CPython compiled to WebAssembly).'));
  let idb = false; let idbNote = '';
  try { await backend.set('hh.health', { t: Date.now() }); idb = (await backend.get('hh.health')) !== null; await backend.delete('hh.health'); } catch (e) { idbNote = e.message; }
  body.append(row('Scenario and run storage (IndexedDB)', idb, idb ? 'Write, read and delete succeeded.' : 'Saving scenarios and runs is unavailable: ' + idbNote));
  if (navigator.storage && navigator.storage.estimate) {
    const est = await navigator.storage.estimate();
    body.append(row('Storage used', true, `${((est.usage || 0) / 1048576).toFixed(1)} MB of ${((est.quota || 0) / 1048576).toFixed(0)} MB available to this site.`));
  }
  body.append(row('Hardware threads', navigator.hardwareConcurrency >= 4 ? true : 'Limited', `${navigator.hardwareConcurrency || 'unknown'} logical cores reported.`));
  body.append(row('Platform version', true, `Simulation platform ${PLATFORM_VERSION}; ${manager.descriptors().length} adapters registered; ${CATALOGUE.length} modules catalogued.`));

  const eb = h('tbody', {});
  page.append(h('div', { class: 'sec-h' }, h('h2', { text: 'Simulation engines' }), h('span', { class: 'aside', text: 'Reachability of each published module' })), h('div', { class: 'card', style: { padding: '6px 10px' } }, h('table', { class: 'tbl' }, h('thead', {}, h('tr', {}, h('th', { text: 'Module' }), h('th', { text: 'State' }), h('th', { text: 'Detail' }))), eb)));
  for (const c of CATALOGUE) {
    const tr = row(c.name, 'Checking', '');
    eb.append(tr);
    const url = `${CFG.projectsBase}/${c.id}/`;
    fetch(url, { method: 'GET', redirect: 'manual', cache: 'no-store' }).then((res) => {
      const ok = res.ok;
      const locked = res.type === 'opaqueredirect' || res.status === 302;
      tr.replaceWith(row(c.name, ok ? true : locked ? 'Locked' : false, ok ? `Reachable. ${c.integration === 'adapter' ? 'Runs in the unified workspace.' : 'Opens in its own interface.'}` : locked ? 'Not open in your membership (the site redirected the request).' : `HTTP ${res.status}`));
    }).catch((e) => tr.replaceWith(row(c.name, false, e.message)));
  }
}

// ---- workspace -------------------------------------------------------------------------------
async function workspacePage(id, query) {
  const d = manager.descriptors().find((x) => x.id === id);
  if (!d) {
    const main = shell('overview');
    const c = catalogueEntry(id);
    main.append(h('div', { class: 'page' }, h('h1', { text: c ? c.name : 'Unknown module' }), h('p', { class: 'lead', text: c ? 'This module is not yet adapted to the unified workspace. It opens in its own interface.' : 'There is no simulation module with this address.' }),
      h('div', { style: { marginTop: '18px', display: 'flex', gap: '10px' } }, c ? h('a', { class: 'btn main', href: `${CFG.projectsBase}/${c.id}/`, text: 'Open simulator' }) : null, h('a', { class: 'btn', href: '#/', text: 'Back to overview' }))));
    return;
  }

  const st = {
    session: null, config: defaultConfig(d.parameters), scenario: null, dirty: false, busy: false,
    store: new TelemetryStore(d.channels), events: [], replayRun: null, refStore: null, refName: null,
    player: null, chartIds: (d.view && d.view.charts) || d.channels.slice(0, 2).map((c) => c.id), engineStatus: 'Starting the simulation engine…', engineError: null, saved: false, alive: true
  };

  // top bar context: module name, scenario selector, save/load, status
  const scnSel = h('select', { class: 'sel', 'aria-label': 'Scenario', style: { maxWidth: '230px' }, onchange: () => loadScenario(scnSel.value) });
  const statusPill = h('span', { class: 'pill' }, h('i'), 'starting');
  const menuBtn = (label, fn, title) => h('button', { class: 'btn sm', onclick: fn, title: title || null, text: label });
  const ctx = [h('span', { class: 'title', text: d.name }), scnSel,
    menuBtn('Save', () => saveScenario(false)), menuBtn('Save as', () => saveScenario(true)), menuBtn('Duplicate', dupScenario), menuBtn('Delete', delScenario),
    menuBtn('Import', importScenario), menuBtn('Export', exportScenario), h('span', { class: 'grow' }), statusPill];
  const main = shell('workspace', ctx);
  main.style.overflow = 'hidden';

  // ---- layout
  const ws = h('div', { class: 'ws' });
  const left = h('aside', { class: 'panel left', 'aria-label': 'Engineering configuration' });
  const right = h('aside', { class: 'panel right tele', 'aria-label': 'Telemetry' });
  const viewCanvas = h('canvas', { 'aria-label': 'Simulation environment: recorded trajectory' });
  const overlay = h('div', { class: 'overlay' });
  const hud = h('div', { class: 'hud' });
  const view = new TrajectoryView(viewCanvas, d.view || { x: d.channels[0].id, y: d.channels[1].id, z: d.channels[2].id });
  view.store = st.store;
  const viewTools = h('div', { class: 'tools' });
  const legend = h('div', { class: 'legend' });
  const chartCanvas = h('canvas', { 'aria-label': 'Telemetry chart' });
  const chart = new TimeChart(chartCanvas);
  chart.store = st.store;
  chart.ids = st.chartIds;
  const chips = h('div', { class: 'chips' });
  const refSel = h('select', { class: 'sel', 'aria-label': 'Reference run overlay', style: { minHeight: '28px', fontSize: '12.5px' }, onchange: () => setReference(refSel.value) });
  const centre = h('section', { class: 'centre' },
    h('div', { class: 'view' }, viewCanvas, hud, viewTools, legend, overlay),
    h('div', { class: 'vsplit', role: 'separator', 'aria-orientation': 'horizontal', title: 'Drag to resize' }),
    h('div', { class: 'charts' }, h('div', { class: 'cbar' }, chips, h('span', { class: 'grow', style: { flex: 1 } }), h('span', { class: 'note', text: 'Overlay' }), refSel, h('button', { class: 'btn sm', onclick: () => chart.setRange(null), text: 'Reset zoom', title: 'Wheel to zoom, drag to pan, double-click to reset' })), h('div', { class: 'plot' }, chartCanvas)));
  const timeline = h('footer', { class: 'timeline', 'aria-label': 'Simulation timeline' });
  const splitL = h('div', { class: 'hsplit l', role: 'separator', title: 'Drag to resize' });
  const splitR = h('div', { class: 'hsplit r', role: 'separator', title: 'Drag to resize' });
  ws.append(left, splitL, centre, splitR, right, timeline);
  main.append(ws);

  // panel resize + collapse (remembered)
  const prefs = (() => { try { return JSON.parse(localStorage.getItem('hh-ws') || '{}'); } catch (e) { return {}; } })();
  const savePrefs = () => { try { localStorage.setItem('hh-ws', JSON.stringify(prefs)); } catch (e) { /* ignore */ } };
  const applyPrefs = () => {
    if (prefs.lw) ws.style.setProperty('--lw', prefs.lw + 'px');
    if (prefs.rw) ws.style.setProperty('--rw', prefs.rw + 'px');
    if (prefs.vh) centre.style.setProperty('--vh', prefs.vh + '%');
    ws.classList.toggle('no-left', Boolean(prefs.noLeft));
    ws.classList.toggle('no-right', Boolean(prefs.noRight));
  };
  applyPrefs();
  const drag = (el, fn) => el.addEventListener('pointerdown', (e) => {
    el.setPointerCapture(e.pointerId); el.classList.add('drag');
    const move = (ev) => fn(ev);
    const up = () => { el.classList.remove('drag'); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); savePrefs(); };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up);
  });
  drag(splitL, (e) => { prefs.lw = Math.max(220, Math.min(520, e.clientX - ws.getBoundingClientRect().left)); applyPrefs(); });
  drag(splitR, (e) => { prefs.rw = Math.max(220, Math.min(520, ws.getBoundingClientRect().right - e.clientX)); applyPrefs(); });
  drag(centre.querySelector('.vsplit'), (e) => { const r = centre.getBoundingClientRect(); prefs.vh = Math.max(20, Math.min(80, ((e.clientY - r.top) / r.height) * 100)); applyPrefs(); });

  viewTools.append(
    h('button', { class: 'btn sm', onclick: () => { prefs.noLeft = !prefs.noLeft; applyPrefs(); savePrefs(); }, text: 'Config', title: 'Show or hide the configuration panel' }),
    h('button', { class: 'btn sm', onclick: () => { prefs.noRight = !prefs.noRight; applyPrefs(); savePrefs(); }, text: 'Telemetry', title: 'Show or hide the telemetry panel' }),
    h('button', { class: 'btn sm', onclick: (e) => { view.mode = view.mode === 'plan' ? 'profile' : 'plan'; e.target.textContent = view.mode === 'plan' ? 'Plan view' : 'Profile view'; view.fit(); view.follow = true; paintLegend(); }, text: 'Plan view', title: 'Switch between plan (east/north) and profile (east/height)' }),
    h('button', { class: 'btn sm', onclick: () => view.fit(), text: 'Fit' }),
    h('button', { class: 'btn sm', onclick: () => { view.follow = true; view.dirty = true; }, text: 'Follow' }));
  const paintLegend = () => { legend.textContent = d.view && d.view.legend ? d.view.legend + (st.refName ? ' · DOTTED GREY = ' + st.refName.toUpperCase() : '') : (view.mode === 'plan' ? 'PLAN VIEW · EAST → · NORTH ↑' : 'PROFILE VIEW · EAST → · HEIGHT ↑') + ' · METRES · ' + (d.frame ? d.frame.frame : '') + (d.view && d.view.ref ? ' · DASHED BLUE = ' + d.view.ref.label.toUpperCase() : '') + (st.refName ? ' · DOTTED GREY = ' + st.refName.toUpperCase() : ''); };
  paintLegend();

  // ---- configuration panel
  const fields = new Map();
  const issuesBox = h('div', { style: { padding: '10px 14px', display: 'grid', gap: '6px' } });
  function buildConfigPanel() {
    clear(left).append(h('div', { class: 'ph' }, 'Configuration', h('span', { class: 'grow', style: { flex: 1 } }), h('button', { class: 'btn sm', onclick: () => { st.config = defaultConfig(d.parameters); st.dirty = true; fillFields(); paintScenarioBar(); }, text: 'Defaults' })), issuesBox);
    fields.clear();
    for (const [gid, gname] of PARAM_GROUPS) {
      const specs = d.parameters.filter((p) => p.group === gid);
      if (!specs.length) continue;
      const body = h('div', { class: 'body' });
      for (const p of specs) body.append(field(p));
      left.append(h('details', { class: 'grp', open: true }, h('summary', { text: gname }), body));
    }
    const tpl = d.templates || [];
    if (tpl.length) left.append(h('details', { class: 'grp' }, h('summary', { text: 'Scenario templates' }), h('div', { class: 'body' }, tpl.map((t) => h('div', {}, h('button', { class: 'btn sm', onclick: () => applyTemplate(t), text: t.name }), h('div', { class: 'fld' }, h('div', { class: 'help', text: t.description })))))));
    left.append(h('details', { class: 'grp' }, h('summary', { text: 'Model basis and limits' }), h('div', { class: 'body note' },
      h('div', {}, h('span', { class: 'pill ' + FID_PILL[d.fidelity], text: FIDELITY_LABEL[d.fidelity] })), h('p', { text: d.fidelityNote }),
      h('b', { text: 'Assumptions' }), h('ul', { style: { margin: 0, paddingLeft: '16px' } }, d.assumptions.map((a) => h('li', { text: a }))),
      h('b', { text: 'Limitations' }), h('ul', { style: { margin: 0, paddingLeft: '16px' } }, d.limitations.map((a) => h('li', { text: a }))),
      h('b', { text: 'Interface support' }), h('ul', { style: { margin: 0, paddingLeft: '16px' } }, (d.supportNotes || []).map((a) => h('li', { text: a }))))));
  }
  function field(p) {
    const err = h('div', { class: 'err', hidden: true });
    let input;
    const commit = (value) => {
      setPath(st.config, p.path, value);
      st.dirty = true;
      const issue = checkValue(p, value);
      err.hidden = !issue; err.textContent = issue ? issue.message.replace(p.label + ': ', '') : '';
      if (input.classList) input.classList.toggle('bad', Boolean(issue));
      paintScenarioBar(); paintControls();
    };
    if (p.type === 'boolean') {
      input = h('input', { type: 'checkbox', id: 'f-' + p.path, onchange: () => commit(input.checked) });
      fields.set(p.path, { input, set: (v) => { input.checked = Boolean(v); } });
      return h('div', { class: 'fld check' }, input, h('label', { for: 'f-' + p.path, style: { margin: 0, fontWeight: 400 } }, p.label));
    }
    if (p.type === 'enum') {
      input = h('select', { class: 'sel', id: 'f-' + p.path, onchange: () => commit(p.options[input.selectedIndex].value) }, p.options.map((o) => h('option', { text: o.label })));
      fields.set(p.path, { input, set: (v) => { input.selectedIndex = Math.max(0, p.options.findIndex((o) => o.value === v)); } });
    } else {
      const numeric = p.type !== 'string';
      input = h('input', { class: 'inp', id: 'f-' + p.path, type: numeric ? 'number' : 'text', min: p.min, max: p.max, step: p.step || (p.type === 'integer' ? 1 : 'any'), inputmode: numeric ? 'decimal' : null,
        oninput: () => commit(numeric ? (input.value === '' ? null : Number(input.value)) : input.value) });
      fields.set(p.path, { input, set: (v) => { input.value = v === null || v === undefined ? '' : v; } });
    }
    const u = p.unit ? unitLabel(p.unit) : '';
    const range = p.min !== undefined && p.max !== undefined ? `${p.min} to ${p.max}` : '';
    return h('div', { class: 'fld' }, h('label', { for: 'f-' + p.path }, p.label, h('span', { text: [u, range].filter(Boolean).join(' · ') })), input, p.help ? h('div', { class: 'help', text: p.help }) : null, err);
  }
  function fillFields() {
    for (const p of d.parameters) fields.get(p.path).set(getPath(st.config, p.path));
    const rate = getPath(st.config, 'rate'); // keep the timeline speed control in step with the configured speed
    if (rate !== undefined && typeof speedSel !== 'undefined' && [...speedSel.options].some((o) => Number(o.value) === rate)) speedSel.value = String(rate);
    for (const f of fields.values()) f.input.dispatchEvent(new Event('hh-fill'));
    left.querySelectorAll('.err').forEach((e) => { e.hidden = true; });
    left.querySelectorAll('.bad').forEach((e) => e.classList.remove('bad'));
  }
  function applyTemplate(t) {
    st.config = defaultConfig(d.parameters);
    for (const [path, value] of Object.entries(t.overrides)) setPath(st.config, path, value);
    st.scenario = null; st.dirty = true; st.templateName = t.name; st.templateDesc = t.description;
    fillFields(); paintScenarioBar(); toast(`Template "${t.name}" loaded. Save it to keep your own copy.`);
  }
  function showIssues(issues) {
    clear(issuesBox);
    for (const i of issues) issuesBox.append(h('div', { class: 'banner ' + (i.level === 'error' ? '' : 'warn'), text: i.message }));
  }

  // ---- telemetry panel
  const valueEls = new Map();
  const evList = h('div', { class: 'evlist' });
  function buildTelemetryPanel() {
    clear(right).append(h('div', { class: 'ph' }, 'Telemetry'));
    valueEls.clear();
    const groups = [['position', 'Position'], ['velocity', 'Speed'], ['attitude', 'Attitude'], ['power', 'Power'], ['propulsion', 'Propulsion'], ['navigation', 'Navigation'], ['mission', 'Mission'], ['environment', 'Environment'], ['system', 'System']];
    for (const [gid, gname] of groups) {
      const chs = d.channels.filter((c) => (c.group || 'system') === gid);
      if (!chs.length) continue;
      const box = h('div', { class: 'tg' }, h('h4', { text: gname }));
      for (const c of chs) {
        const v = h('span', { class: 'v', text: '—' });
        const tr = h('div', { class: 'tr', title: c.source ? `Source: ${c.source}` : null }, h('span', { class: 'k', text: c.label }), v, h('span', { class: 'u', text: unitLabel(c.unit) }),
          h('button', { title: 'Plot this channel', 'aria-label': `Plot ${c.label}`, onclick: () => addChart(c.id), text: '＋' }));
        valueEls.set(c.id, { v, tr, c });
        box.append(tr);
      }
      right.append(box);
    }
    right.append(h('div', { class: 'ph', style: { position: 'static' } }, 'Events'), evList);
  }
  function addChart(id) {
    if (st.chartIds.includes(id)) return;
    if (st.chartIds.length >= 4) return toast('Up to four channels can be plotted together. Remove one first.');
    st.chartIds.push(id); paintChips();
  }
  function paintChips() {
    clear(chips);
    st.chartIds.forEach((id, i) => {
      const c = d.channels.find((x) => x.id === id);
      chips.append(h('span', { class: 'chip' }, h('i', { style: { background: TimeChart.color(i) } }), c.label + (unitLabel(c.unit) ? ` (${unitLabel(c.unit)})` : ''), h('button', { 'aria-label': `Remove ${c.label}`, onclick: () => { st.chartIds.splice(i, 1); paintChips(); }, text: '×' })));
    });
    chart.ids = st.chartIds; chart.dirty = true;
  }
  let evCount = -1;
  function paintEvents() {
    const evs = st.replayRun ? st.replayRun.events : st.events;
    if (evs.length === evCount) return;
    evCount = evs.length;
    clear(evList);
    if (!evs.length) evList.append(h('div', { class: 'note', text: 'No events yet.' }));
    for (const e of evs.slice(-60).reverse()) evList.append(h('div', { class: 'ev ' + e.severity }, h('span', { class: 't', text: e.t >= 3600 ? fmtTime(e.t) : fmtNum(e.t, 1) }), h('span', { class: 'm', text: e.message })));
    paintTicks();
  }

  // ---- timeline
  const clock = h('span', { class: 'clock', text: '00:00.0' });
  const scrub = h('input', { type: 'range', min: 0, max: 1000, value: 0, 'aria-label': 'Timeline position', oninput: () => { if (st.player) { st.player.playing = false; st.player.seek(st.store.tStart + (scrub.value / 1000) * (st.store.tEnd - st.store.tStart)); paintControls(); } } });
  const ticks = h('div', { class: 'ticks' });
  const B = {};
  const mk = (key, ic, label, fn, main_) => (B[key] = h('button', { class: 'btn' + (main_ ? ' main' : ''), onclick: () => act(fn), title: label }, icon(ic), label));
  const speedSel = h('select', { class: 'sel', 'aria-label': 'Speed', onchange: () => setSpeed(Number(speedSel.value)) }, [0.25, 0.5, 1, 2, 4, 8, 16].map((x) => h('option', { value: x, text: x + '×', selected: x === 1 })));
  const recBox = h('input', { type: 'checkbox', checked: true, onchange: () => { if (st.session) st.session.setRecording(recBox.checked); } });
  const info = h('span', { class: 'note', style: { minWidth: '120px' } });
  timeline.append(mk('run', 'play', 'Run', onRun, true), mk('pause', 'pause', 'Pause', onPause), mk('step', 'step', 'Step', onStep), mk('stop', 'stop', 'Stop', onStop), mk('reset', 'reset', 'Reset', onReset),
    clock, h('div', { class: 'track' }, ticks, scrub), h('span', { class: 'note', text: 'Speed' }), speedSel, h('label', { class: 'rec', title: 'When off, live values are shown but not stored' }, recBox, 'Record'), info,
    h('button', { class: 'btn sm', onclick: saveRun, text: 'Save run' }), h('button', { class: 'btn sm', onclick: () => quickExport('csv'), text: 'CSV' }), h('button', { class: 'btn sm', onclick: () => quickExport('report'), text: 'Report' }));
  function paintTicks() {
    clear(ticks);
    const evs = st.replayRun ? st.replayRun.events : st.events;
    const span = st.store.tEnd - st.store.tStart;
    if (span <= 0) return;
    for (const e of evs.filter((x) => x.severity !== 'info').slice(-200)) ticks.append(h('i', { class: e.severity, style: { left: Math.max(0, Math.min(100, ((e.t - st.store.tStart) / span) * 100)) + '%' }, title: e.message }));
  }

  const life = () => (st.session ? st.session.lifecycle : L.CREATED);
  const reviewing = () => Boolean(st.player);
  function paintControls() {
    const s = st.session; const lc = life(); const m = s && s.module;
    const configOK = !d.parameters.some((p) => checkValue(p, getPath(st.config, p.path)));
    const live = lc === L.RUNNING || lc === L.PAUSED;
    B.run.disabled = st.busy || !s || !configOK || (lc === L.RUNNING);
    B.run.lastChild.textContent = lc === L.PAUSED ? 'Resume' : reviewing() && !live ? 'Run again' : 'Run';
    B.pause.disabled = st.busy || lc !== L.RUNNING || !m.supports('pause');
    B.pause.title = s && !m.supports('pause') ? 'This engine has no pause command' : 'Pause';
    speedSel.disabled = !reviewing() && Boolean(s) && typeof m.setSpeed !== 'function';
    speedSel.title = speedSel.disabled ? 'This engine has no speed control; replay speed is available after the run' : 'Speed';
    B.step.disabled = st.busy || !s || !m.supports('step') || !configOK || lc === L.RUNNING;
    B.step.title = s && !m.supports('step') ? 'This engine has no single-step command' : 'Advance one step';
    B.stop.disabled = st.busy || !live || !m.supports('stop');
    B.stop.title = s && !m.supports('stop') ? 'This engine computes a run to the end and cannot be stopped' : 'Stop';
    B.reset.disabled = st.busy || !s || [L.CREATED, L.INITIALIZED].includes(lc);
    for (const f of fields.values()) f.input.disabled = live;
    scrub.disabled = !reviewing();
    const label = st.replayRun ? 'replay' : lc;
    statusPill.className = 'pill ' + (st.engineError ? 'bad' : st.replayRun ? 'info' : LIFE_PILL[lc] || '');
    clear(statusPill).append(h('i'), st.engineError ? 'engine error' : label);
  }
  function paintOverlay() {
    const s = st.session;
    if (st.engineError) { overlay.hidden = false; clear(overlay).append(h('div', {}, h('b', { text: 'The simulation engine could not start' }), h('div', { text: st.engineError }), h('div', { style: { marginTop: '12px' } }, h('a', { class: 'btn', href: '#/health', text: 'Open system health' })))); return; }
    if (!s && !st.replayRun) { overlay.hidden = false; clear(overlay).append(h('div', {}, h('b', { text: 'Loading the simulation engine' }), h('div', { text: st.engineStatus || 'Starting…' }))); return; }
    if (st.store.length === 0 && s && s.lifecycle === L.RUNNING) { const pr = s.progress && Number.isFinite(s.progress.fraction) ? Math.round(s.progress.fraction * 100) + ' % computed. ' : ''; overlay.hidden = false; clear(overlay).append(h('div', {}, h('b', { text: 'Computing the run' }), h('div', { text: pr + (st.engineStatus || 'Telemetry appears as soon as the engine delivers it.') }))); return; }
    if (st.store.length === 0) { overlay.hidden = false; clear(overlay).append(h('div', {}, h('b', { text: st.busy ? 'Preparing the run' : 'Ready' }), h('div', { text: st.busy ? (st.engineStatus || 'Building the scenario…') : 'Set the configuration on the left, then press Run. The trajectory and charts are drawn from the engine output as it arrives.' }))); return; }
    overlay.hidden = true;
  }

  async function act(fn) {
    if (st.busy) return;
    st.busy = true; paintControls(); paintOverlay();
    try { await fn(); } catch (e) {
      if (e.issues) showIssues(e.issues); else toast(e.message, 'bad');
    }
    st.busy = false; paintControls(); paintOverlay();
  }
  function leaveReview() {
    st.player = null; st.replayRun = null; st.saved = false;
    if (st.session) { st.store = st.session.telemetry; st.events = st.session.events; }
    view.store = st.store; chart.store = st.store; chart.cursorT = null; view.cursorT = null; chart.setRange(null); view.follow = true; evCount = -1;
  }
  async function prepare() {
    const s = st.session;
    leaveReview();
    showIssues([]);
    await s.configure(st.config, st.scenario);
    const v = await s.validate();
    showIssues(v.issues);
    if (!v.ok) { const e = new Error('The configuration was rejected.'); e.issues = v.issues; throw e; }
  }
  async function onRun() {
    const s = st.session;
    if (life() === L.PAUSED) return s.resume();
    await prepare();
    await s.start();
  }
  async function onPause() { await st.session.pause(); }
  async function onStep() {
    const s = st.session;
    if (![L.PAUSED, L.READY].includes(life())) await prepare();
    await s.step(1);
  }
  async function onStop() { await st.session.stop(); }
  async function onReset() { await st.session.reset(); leaveReview(); showIssues([]); }
  function setSpeed(x) {
    if (reviewing()) return st.player.setSpeed(x);
    const p = d.parameters.find((q) => q.path === 'rate');
    if (p) { const v = Math.max(p.min, Math.min(p.max, x)); setPath(st.config, 'rate', v); fields.get('rate').set(v); }
    if (st.session && st.session.module.setSpeed && life() !== L.CREATED) st.session.module.setSpeed(x);
  }

  // when a run ends: analyse, store, and switch the timeline to review of the recorded data
  async function onFinished() {
    const s = st.session;
    if (!s || s.telemetry.length === 0) return;
    st.player = new ReplayPlayer(s.telemetry);
    st.player.seek(s.telemetry.tEnd);
    view.follow = false; view.fit();
    s.getState().then((state) => { // final engine state for the HUD
      view.scene = state; view.dirty = true; clear(hud);
      for (const [k, v] of [['Mode', state.mode], ['Phase', state.phase], ['Integrity', state.integrity]]) if (v) hud.append(h('span', { class: 'pill', text: `${k}: ${v}` }));
    }).catch(() => {});
    await saveRun(true);
    paintControls();
  }
  async function saveRun(auto) {
    const s = st.session;
    if (st.replayRun) return toast('This run is already stored.');
    if (!s || s.telemetry.length === 0) return toast('There is no recorded telemetry to save.');
    if (st.saved && auto !== true) return toast('This run is already stored under Results.');
    try {
      const run = await s.buildRun({ label: st.scenario ? null : st.templateName || null });
      await runs.save(run);
      st.saved = true; st.lastRunId = run.id;
      const n = run.analysis.anomalies.length;
      toast(`Run stored (${run.telemetry.stats.samples} samples, ${n} anomal${n === 1 ? 'y' : 'ies'}). Open Results for the report.`);
      fillRefSel();
    } catch (e) { toast('The run could not be stored: ' + e.message, 'bad'); }
  }
  async function quickExport(kind) {
    let run = st.replayRun;
    if (!run) {
      if (!st.session || st.session.telemetry.length === 0) return toast('There is no recorded telemetry to export.');
      if (!st.saved) await saveRun(true);
      run = await runs.get(st.lastRunId);
    }
    if (!run) return;
    if (kind === 'csv') download(`${run.moduleId}-${run.id}.csv`, telemetryToCSV(run.telemetry), 'text/csv');
    else openReport(run.id);
  }

  // ---- scenarios
  async function paintScenarioBar() {
    const list = await scenarios.list(id);
    if (!st.alive) return;
    clear(scnSel).append(h('option', { value: '', text: st.scenario ? '— new configuration —' : (st.templateName ? `Template: ${st.templateName}` : 'Unsaved configuration') + (st.dirty ? ' *' : '') }));
    for (const s of list) scnSel.append(h('option', { value: s.id, text: s.name + (st.scenario && st.scenario.id === s.id && st.dirty ? ' *' : ''), selected: Boolean(st.scenario && st.scenario.id === s.id) }));
  }
  async function loadScenario(sid) {
    if (!sid) { st.scenario = null; st.templateName = null; st.config = defaultConfig(d.parameters); st.dirty = false; fillFields(); return paintScenarioBar(); }
    const s = await scenarios.get(sid);
    if (!s) return;
    st.scenario = s; st.templateName = null; st.config = Object.assign(defaultConfig(d.parameters), JSON.parse(JSON.stringify(s.config))); st.dirty = false;
    fillFields(); paintScenarioBar(); paintControls();
  }
  async function saveScenario(asNew) {
    const bad = d.parameters.map((p) => checkValue(p, getPath(st.config, p.path))).filter(Boolean);
    if (bad.length) return showIssues(bad);
    try {
      if (st.scenario && !asNew) st.scenario = await scenarios.save({ ...st.scenario, config: JSON.parse(JSON.stringify(st.config)) });
      else {
        const name = await promptText('Save scenario', 'Scenario name', st.scenario ? st.scenario.name + ' (2)' : st.templateName || '');
        if (!name) return;
        st.scenario = await scenarios.save(createScenario({ moduleId: id, name, description: st.templateDesc || '', config: st.config, seed: getPath(st.config, 'seed') ?? getPath(st.config, 'params.seed') ?? null }));
      }
      st.dirty = false; st.templateName = null; paintScenarioBar(); toast(`Scenario "${st.scenario.name}" saved (revision ${st.scenario.revision}).`);
    } catch (e) { toast('Saving failed: ' + e.message, 'bad'); }
  }
  async function dupScenario() {
    if (!st.scenario) return toast('Save this configuration first, then duplicate it.');
    st.scenario = await scenarios.duplicate(st.scenario.id); st.dirty = false; paintScenarioBar(); toast(`Duplicated as "${st.scenario.name}".`);
  }
  async function delScenario() {
    if (!st.scenario) return toast('No saved scenario is selected.');
    if (!(await confirmBox('Delete this scenario?', `"${st.scenario.name}" will be removed from this browser. Runs already recorded with it are kept.`, 'Delete'))) return;
    await scenarios.remove(st.scenario.id); st.scenario = null; st.dirty = true; paintScenarioBar();
  }
  async function importScenario() {
    const f = await pickFile('.json,application/json');
    if (!f) return;
    try {
      const obj = JSON.parse(f.text);
      if (obj.schema === SCENARIO_SCHEMA && obj.moduleId !== id) throw new Error(`This scenario belongs to "${obj.moduleId}", not to ${d.name}.`);
      const s = await scenarios.importScenario(obj);
      await loadScenario(s.id); toast(`Imported "${s.name}".`);
    } catch (e) { toast('Import failed: ' + e.message, 'bad'); }
  }
  function exportScenario() {
    const s = st.scenario || createScenario({ moduleId: id, name: st.templateName || 'Unsaved configuration', config: st.config });
    download(`${id}-scenario-${s.name.replace(/[^\w-]+/g, '_')}.json`, JSON.stringify({ ...s, config: st.config }, null, 1), 'application/json');
  }

  // ---- reference overlay (another stored run of this module)
  async function fillRefSel() {
    const list = await runs.list(id);
    if (!st.alive) return;
    const cur = refSel.value;
    clear(refSel).append(h('option', { value: '', text: 'No reference run' }));
    for (const r of list.slice(0, 30)) refSel.append(h('option', { value: r.id, text: (r.label || r.scenarioName || 'Unsaved') + ' · ' + new Date(r.startedAt).toLocaleString(), selected: r.id === cur }));
  }
  async function setReference(rid) {
    st.refStore = null; st.refName = null;
    if (rid) { const run = await runs.get(rid); if (run) { st.refStore = TelemetryStore.fromJSON(run.telemetry); st.refName = 'reference run'; } }
    chart.ref = st.refStore; view.refStore = st.refStore; chart.dirty = true; view.dirty = true; paintLegend();
  }

  // ---- render loop (decoupled from the engine: reads what has been recorded)
  let lastRev = -1; let lastPaint = 0; let lastScene = 0; let raf = 0;
  function frame(now) {
    if (!st.alive) return;
    raf = requestAnimationFrame(frame);
    const s = st.session;
    let cursor = null;
    if (st.player) { cursor = st.player.tick(); if (!scrub.matches(':active')) scrub.value = String(Math.round(st.player.fraction * 1000)); }
    const changed = s && s.revision !== lastRev;
    if (changed) { lastRev = s.revision; chart.dirty = true; view.dirty = true; }
    if (cursor !== null && (cursor !== chart.cursorT)) { chart.cursorT = cursor; view.cursorT = cursor; chart.dirty = true; view.dirty = true; }
    if (chart.dirty) chart.draw();
    if (view.dirty) view.draw();
    if (now - lastPaint > 100) {
      lastPaint = now;
      const sample = cursor !== null ? st.store.sampleAt(cursor) : s && !st.replayRun ? s.latest : st.store.latest();
      const t = sample ? sample.t : 0;
      clock.textContent = fmtTime(t);
      for (const [cid, el] of valueEls) {
        const v = sample ? sample[cid] : null;
        el.v.textContent = fmtNum(v, el.c.digits === undefined ? 2 : el.c.digits);
        const out = Number.isFinite(v) && ((el.c.max !== undefined && v > el.c.max) || (el.c.min !== undefined && v < el.c.min));
        el.tr.classList.toggle('out', out);
      }
      paintEvents();
      const oKey = (st.engineStatus || '') + '|' + life() + '|' + (s && s.progress ? Math.round((s.progress.fraction || 0) * 100) : '');
      if (overlay.hidden === (st.store.length === 0) || oKey !== overlay.dataset.s) { overlay.dataset.s = oKey; paintOverlay(); }
      const rt = s && s.module.rt;
      info.textContent = `${st.store.length} samples` + (st.store.thinned ? ' (thinned)' : '') + (life() === L.RUNNING && Number.isFinite(rt) ? ` · ${rt.toFixed(2)}× real time` : '');
    }
    if (s && life() === L.RUNNING && now - lastScene > 500) {
      lastScene = now;
      s.getState().then((state) => {
        view.scene = state; view.dirty = true;
        clear(hud);
        for (const [k, v] of [['Mode', state.mode], ['Phase', state.phase], ['Integrity', state.integrity]]) if (v) hud.append(h('span', { class: 'pill ' + (k === 'Integrity' && v !== 'RELIABLE' ? 'warn' : '') , text: `${k}: ${v}` }));
      }).catch(() => {});
    }
  }

  // ---- boot
  buildConfigPanel(); buildTelemetryPanel(); fillFields(); paintChips(); paintScenarioBar(); fillRefSel(); paintControls(); paintOverlay();
  raf = requestAnimationFrame(frame);
  const onTheme = () => { chart.dirty = true; view.dirty = true; paintChips(); };
  window.addEventListener('hh-theme', onTheme);

  teardown = () => {
    st.alive = false; cancelAnimationFrame(raf); window.removeEventListener('hh-theme', onTheme);
    if (st.session) st.session.dispose().catch(() => {});
  };

  if (query.run) {
    const run = await runs.get(query.run);
    if (run && run.moduleId === id) {
      st.replayRun = run; st.store = TelemetryStore.fromJSON(run.telemetry); st.config = Object.assign(defaultConfig(d.parameters), run.config); st.saved = true; st.lastRunId = run.id;
      st.templateName = 'Replay of ' + (run.label || (run.scenario ? run.scenario.name : 'run'));
      view.store = st.store; chart.store = st.store; st.player = new ReplayPlayer(st.store); st.player.play(); fillFields(); paintScenarioBar();
      requestAnimationFrame(() => view.fit());
    } else toast('That run was not found in this browser.', 'bad');
  }

  try {
    const session = await manager.createSession(id, { projectsBase: CFG.projectsBase, onStatus: (t) => { st.engineStatus = t; } });
    if (!st.alive) return session.dispose();
    st.session = session;
    window.hhPlatform.session = session;
    if (!st.replayRun) { st.store = session.telemetry; st.events = session.events; view.store = st.store; chart.store = st.store; }
    session.on('lifecycle', (m) => {
      paintControls();
      if ([L.COMPLETED, L.STOPPED, L.FAILED].includes(m.to)) onFinished();
      if (m.to === L.FAILED) toast('The engine stopped with an error: ' + (session.module.error ? session.module.error.message : 'unknown'), 'bad');
    });
    st.engineStatus = '';
  } catch (e) {
    st.engineError = /could not be loaded/.test(e.message) ? 'The engine files could not be loaded. This simulator may not be open in your membership, or you may be offline. (' + e.message + ')' : e.message;
  }
  paintControls(); paintOverlay();
}

// ---- router ----------------------------------------------------------------------------------
function route() {
  if (teardown) { try { teardown(); } catch (e) { /* ignore */ } teardown = null; }
  const [path, qs] = location.hash.replace(/^#\/?/, '').split('?');
  const query = Object.fromEntries(new URLSearchParams(qs || ''));
  const parts = path.split('/').filter(Boolean);
  const go = parts[0] === 'sim' && parts[1] ? workspacePage(parts[1], query) : parts[0] === 'results' ? resultsPage() : parts[0] === 'health' ? healthPage() : overviewPage();
  go.catch((e) => { console.error(e); toast('This page could not be shown: ' + e.message, 'bad'); });
}
window.addEventListener('hashchange', route);
window.addEventListener('unhandledrejection', (e) => { console.error(e.reason); });
route();
