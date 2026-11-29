// Adapter: AOM-DIS digital twin (engine `aomdis`, FastAPI + pandas on Pyodide 0.29, worker at
// /projects/aom-dis/engine/worker.js). Protocol: HTTP-shaped req/res with ArrayBuffer bodies through
// the real ASGI app (authentication, RBAC and validation all apply).
//
// This is a BATCH engine and not a flight simulation: POST /api/v1/twin/run replays one historical
// day of Schiphol runway demand through a discrete queue model (5-minute bins) with user-entered
// interventions, and returns the whole result (about 0.15 s). Simulation time here is clock time of
// the operational day in seconds (0 = 00:00 local; the model runs 30 hours to clear late queues).

import { SimulationModule, SUPPORT, FIDELITY } from '../../core/contract.js';
import { startWorker, BinaryRequestClient } from '../transport.js';

const { NATIVE, EMULATED, UNSUPPORTED } = SUPPORT;
const API = '/api/v1/twin';

// The browser edition runs entirely in the tab on a shipped demo database. Its demo accounts and
// their password are shown openly on the simulator's own sign-in page and protect nothing; the
// adapter signs in as the Capacity Planner demo role, which holds the "view:twin" permission.
const DEMO_ACCOUNT = { username: 'demo.capacity_planner', password: 'eham-demo-2022' };

const PRESETS = [
  ['none', 'No intervention (replay the day)'],
  ['runway_closure', 'Runway outage in the morning wave'],
  ['weather_restriction', 'Low-visibility restriction, 60 % capacity'],
  ['demand_surge', 'Demand +20 % in the evening wave'],
  ['delayed_wave', 'Long-haul arrival wave 60 min late'],
  ['closure_with_recovery', 'Morning runway outage with recovery actions']
];

const QUEUE_DT = 900; // the engine reports queues every 15 minutes

export const descriptor = {
  id: 'aom-dis',
  name: 'AOM-DIS',
  domain: 'Airport operations',
  summary: 'Schiphol airport operations from season plan to post-ops review, on historical data.',
  fidelity: FIDELITY.ENGINEERING,
  fidelityNote:
    'A discrete runway-queue model: 5-minute bins, first-come-first-served over arrivals and departures, capacity from a configured profile. The project validated it against one week of history (hourly correlation 0.983, WAPE 10.1 %). Capacity figures are assumptions, and there are no weather, runway-in-use or stand data. Historical data cover January to April 2022; nothing is live.',
  engine: { name: 'aomdis', version: 'published build', runtime: 'Python on Pyodide 0.29 (WebAssembly)' },
  support: {
    initialize: NATIVE,
    configure: NATIVE,
    validate: NATIVE,
    start: NATIVE,
    pause: UNSUPPORTED,
    resume: UNSUPPORTED,
    stop: UNSUPPORTED,
    reset: EMULATED,
    step: UNSUPPORTED,
    getState: EMULATED,
    getTelemetry: EMULATED,
    exportResults: NATIVE
  },
  supportNotes: [
    'initialize: starts the engine (a large download on first use: pandas, scikit-learn and the 2022 data warehouse) and signs in with the simulator\'s published Capacity Planner demo account.',
    'configure/validate: asks the engine for the chosen day (GET /twin/day), so a day without data is refused before the run.',
    'pause/resume/stop/step: the engine computes a whole day in one call (about 0.15 s).',
    'reset: clears the recorded result.',
    'getState/getTelemetry: served from the recorded result.',
    'exportResults: the engine\'s scenario and baseline totals, the difference between them, and its reproducibility record.'
  ],
  frame: { frame: 'none (queue model)' },
  view: { x: 'hour', y: 'queue', z: 'queue', unit: '', legend: 'QUEUE VIEW · HOUR OF THE OPERATIONAL DAY → · AIRCRAFT WAITING FOR A RUNWAY ↑', charts: ['queue', 'mean_delay', 'served'] },
  templates: [
    { name: 'Replay 15 March 2022', description: 'The day as flown, no intervention. Baseline for the other templates.', overrides: {} },
    { name: 'Morning runway outage', description: 'At most two runways from 07:00 to 10:00, to see the queue build and how long recovery takes.', overrides: { preset: 'runway_closure' } },
    { name: 'Outage with recovery actions', description: 'Same outage, with 10 % of arrivals cancelled in the window and 10 % extra capacity afterwards.', overrides: { preset: 'closure_with_recovery' } }
  ],
  channels: [
    { id: 'hour', label: 'Hour of the operational day', unit: 'h', group: 'mission', digits: 2, source: 'state' },
    { id: 'queue', label: 'Aircraft waiting (arrivals + departures)', unit: 'count', group: 'mission', digits: 0, source: 'state' },
    { id: 'queue_arr', label: 'Arrivals waiting', unit: 'count', group: 'mission', digits: 0, source: 'state' },
    { id: 'queue_dep', label: 'Departures waiting', unit: 'count', group: 'mission', digits: 0, source: 'state' },
    { id: 'demand', label: 'Demand this hour', unit: 'count', group: 'mission', digits: 0, source: 'state' },
    { id: 'served', label: 'Movements served this hour', unit: 'count', group: 'mission', digits: 0, source: 'state' },
    { id: 'capacity', label: 'Capacity this hour', unit: 'count', group: 'environment', digits: 0, source: 'state' },
    { id: 'mean_delay', label: 'Mean delay this hour', unit: 'min', group: 'mission', digits: 1, max: 15, source: 'state' },
    { id: 'base_served', label: 'Baseline: served this hour', unit: 'count', group: 'system', digits: 0, source: 'state' },
    { id: 'base_delay', label: 'Baseline: mean delay this hour', unit: 'min', group: 'system', digits: 1, source: 'state' }
  ],
  parameters: [
    { path: 'day', label: 'Operational day (YYYY-MM-DD)', type: 'string', default: '2022-03-15', group: 'mission', help: 'A day in the shipped 2022 data. The engine refuses days it has no complete data for.' },
    { path: 'basis', label: 'Demand basis', type: 'enum', options: [{ value: 'observed', label: 'Observed (actual times)' }, { value: 'planned', label: 'Planned (scheduled times)' }], default: 'observed', group: 'mission' },
    { path: 'preset', label: 'Intervention', type: 'enum', options: PRESETS.map(([value, label]) => ({ value, label })), default: 'none', group: 'environment' },
    { path: 'seed', label: 'Random seed', type: 'integer', unit: 'count', min: 0, max: 1000000, default: 42, group: 'simulation' }
  ],
  assumptions: [
    'Flights are served first come, first served within 5-minute bins; reported delay is quantised to the start of a bin.',
    'Interventions are the engine\'s own presets, fetched from it at start-up and sent back unchanged.',
    'Hourly values (demand, served, capacity, mean delay) are held constant across the four 15-minute samples of their hour.',
    '"Baseline" is the same day without the intervention, computed by the engine in the same call.'
  ],
  limitations: [
    'Not a flight simulation: there is no aircraft state, only runway demand, capacity and queues.',
    'No weather data: a weather restriction can only be entered as a simulated capacity factor.',
    'Capacity figures are configured assumptions, not measured runway capacity.',
    'About 90 days of history (January to April 2022); nothing is live.',
    'Custom interventions, Monte Carlo runs and saved scenarios need the AOM-DIS interface.',
    'The engine\'s Monte Carlo output is labelled "timing uncertainty only" although other sampling is re-drawn too (audit finding); the platform runs single scenarios only.'
  ]
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Pure conversion of one engine twin result into samples and events. */
export function mapResult(r) {
  const queue = r.queue || [];
  const hourly = r.hourly || [];
  const base = r.baseline_hourly || [];
  const samples = queue.map((q, i) => {
    const h = hourly[Math.floor(i / 4)] || {};
    const b = base[Math.floor(i / 4)] || {};
    return {
      t: i * QUEUE_DT,
      values: { hour: (i * QUEUE_DT) / 3600, queue: (q.arr || 0) + (q.dep || 0), queue_arr: q.arr, queue_dep: q.dep, demand: h.demand, served: h.served, capacity: h.capacity, mean_delay: h.mean_delay, base_served: b.served, base_delay: b.mean_delay }
    };
  });
  const sec = (hhmm) => {
    const m = /^(\d{2}):(\d{2})(\+1)?$/.exec(hhmm || '');
    return m ? (Number(m[1]) + (m[3] ? 24 : 0)) * 3600 + Number(m[2]) * 60 : null;
  };
  const events = [];
  for (const iv of (r.spec && r.spec.interventions) || []) {
    const what = iv.type === 'runway_limit' ? `at most ${iv.max_runways} runways` : iv.type === 'capacity' ? `capacity × ${iv.factor}` : iv.type === 'demand_surge' ? `demand × ${iv.factor}` : iv.type === 'delay_wave' ? `${Math.round((iv.share || 1) * 100)} % of ${iv.flow || 'all'} flights ${iv.shift_min} min late` : iv.type === 'cancel' ? `${Math.round((iv.share || 0) * 100)} % of ${iv.flow || 'all'} flights cancelled` : iv.type;
    const t0 = sec(iv.start);
    const t1 = sec(iv.end);
    if (t0 !== null) events.push({ t: t0, severity: 'warn', code: 'INTERVENTION', message: `Intervention starts: ${what} (${iv.start}–${iv.end})` });
    if (t1 !== null) events.push({ t: t1, severity: 'info', code: 'INTERVENTION_END', message: `Intervention ends: ${what}` });
  }
  const s = r.scenario || {};
  const end = samples.length ? samples[samples.length - 1].t : 0;
  const tq = sec(s.max_queue_at);
  if (s.max_queue > 0 && tq !== null) events.push({ t: tq, severity: 'warn', code: 'MAX_QUEUE', message: `Largest queue: ${s.max_queue} aircraft at ${s.max_queue_at}` });
  if (s.unserved > 0) events.push({ t: end, severity: 'critical', code: 'UNSERVED', message: `${s.unserved} flights were not served within the 30-hour horizon` });
  const d = r.delta_vs_baseline || {};
  events.push({ t: end, severity: 'info', code: 'RESULT', message: `${s.served} of ${s.flights} flights served; total delay ${Math.round(s.total_delay_min)} min, mean ${Number(s.mean_delay_min).toFixed(2)} min, ${s.delayed_15} flights delayed 15 min or more` + (Number.isFinite(d.total_delay_min) ? `; ${Math.round(d.total_delay_min)} min more total delay than the baseline` : '') });
  events.sort((a, b) => a.t - b.t);
  return { samples, events };
}

export class AomDisModule extends SimulationModule {
  constructor(context = {}) {
    super(descriptor);
    this.base = (context.projectsBase || '/projects') + '/aom-dis/engine/';
    this.origin = context.origin || (globalThis.location ? globalThis.location.origin : '');
    this.onStatus = context.onStatus || null;
    this.WorkerCtor = context.WorkerCtor;
    this.client = null;
    this.presets = {};
    this.result = null;
    this.dayInfo = null;
    this.configError = null;
  }

  async _initialize() {
    const base = this.origin + this.base;
    const secret = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');
    const { worker, ready } = startWorker(this.base + 'worker.js', { onStatus: this.onStatus, WorkerCtor: this.WorkerCtor, initMessage: { type: 'init', base, secret }, timeoutMs: 600000 });
    this.worker = worker;
    const info = (await ready).info || {};
    this.datasetVersion = info.dataset_version || null;
    this.client = new BinaryRequestClient(worker);
    this.client.headers['x-aomdis-csrf'] = '1';
    const login = await this.client.request('POST', '/api/v1/auth/login', DEMO_ACCOUNT);
    const cookie = login.header('set-cookie').find((v) => v.startsWith('aomdis_session='));
    const token = cookie && /aomdis_session=([^;]+)/.exec(cookie);
    if (!token) throw new Error('The engine did not issue a session for the demo account');
    this.client.headers.authorization = 'Bearer ' + token[1]; // kept in memory only; a worker has no cookie jar
    this.presets = (await this.client.request('GET', API + '/presets')).data || {};
    if (this.onStatus) this.onStatus('');
  }

  async _configure(c) {
    this.result = null;
    this.dayInfo = null;
    this.configError = null;
    if (!DAY.test(c.day) || Number.isNaN(Date.parse(c.day))) {
      this.configError = 'The day must be a calendar date written as YYYY-MM-DD.';
      return;
    }
    try {
      this.dayInfo = (await this.client.request('GET', `${API}/day?day=${c.day}&basis=${c.basis}`)).data;
    } catch (e) {
      this.configError = e.message;
    }
  }

  async _validate(c) {
    if (this.configError) return [{ level: 'error', path: 'day', message: 'Operational day: ' + this.configError }];
    const issues = [];
    if (c.preset !== 'none' && !this.presets[c.preset]) issues.push({ level: 'error', path: 'preset', message: `Intervention "${c.preset}" is not offered by the published engine build.` });
    if (c.preset === 'weather_restriction') issues.push({ level: 'warning', path: 'preset', message: 'The engine has no weather data: this restriction is a user-entered capacity factor, not a forecast or an observation.' });
    return issues;
  }

  spec() {
    const c = this.config;
    return { name: 'Simulation platform', day: c.day, basis: c.basis, interventions: c.preset === 'none' ? [] : this.presets[c.preset].interventions, import_events: false, seed: c.seed };
  }

  async _start() {
    const key = JSON.stringify(this.config);
    this.pendingRun = this.client.request('POST', API + '/run', this.spec()).then(
      (res) => {
        if (JSON.stringify(this.config) !== key || this.lifecycle !== 'running') return;
        this.result = res.data;
        const rep = res.data.reproducibility;
        if (rep && rep.algorithm_version) descriptor.engine.version = String(rep.algorithm_version);
        const { samples, events } = mapResult(res.data);
        for (const s of samples) this.emitSample(s.t, s.values);
        for (const e of events) this.emitEvent(e.t, e.severity, e.code, e.message);
        this.complete();
      },
      (e) => {
        if (this.lifecycle === 'running') this._fail(e).catch(() => {});
      }
    );
  }

  async _reset() {
    this.result = null;
  }

  async _getState() {
    const d = this.dayInfo;
    const r = this.result;
    if (!d && !r) return {};
    return { mode: d ? `${d.weekday} ${d.day}` : null, phase: r ? `${r.scenario.served} of ${r.scenario.flights} flights served` : d ? `${d.flights} flights, ${d.basis_kind} times` : null };
  }

  async _getTelemetry() {
    if (!this.result) return null;
    const { samples } = mapResult(this.result);
    const s = samples[samples.length - 1];
    return s ? { t: s.t, ...s.values } : null;
  }

  async _exportResults() {
    const r = this.result;
    if (!r) return null;
    return { kind: r.kind, fingerprint: r.fingerprint, spec: r.spec, inputs: r.inputs ? { day: r.inputs.day, basis_kind: r.inputs.basis_kind, flights: r.inputs.flights, profile: r.inputs.profile, capacity_status: r.inputs.capacity_status, weather: r.inputs.weather } : null, scenario: r.scenario, baseline: r.baseline, delta_vs_baseline: r.delta_vs_baseline, delay_histogram: r.delay_histogram, reproducibility: r.reproducibility };
  }

  async _dispose() {
    if (this.worker) this.worker.terminate();
    this.worker = null;
  }
}
