// Adapter: AICN digital twin (engine `aicn`, FastAPI on Pyodide 0.29, worker at
// /projects/aicn/engine/worker.js). Protocol: HTTP-shaped req/res with ArrayBuffer bodies through the
// real ASGI app (authentication and roles apply).
//
// The twin is an agent-based model of livestock herds and marine animals on one virtual clock. It
// only moves when it is stepped (POST /api/v1/sim/step, in minutes), so the engine's step is the
// native verb here: the adapter runs a scenario by stepping in a loop and reading, after every
// step, the simulator ground truth, the organisation dashboard and the alert list. Simulation time
// is seconds since the twin's clock at the start of the run. There is no vehicle physics.

import { SimulationModule, SUPPORT, FIDELITY } from '../../core/contract.js';
import { geodeticToEnu } from '../../core/frames.js';
import { startWorker, BinaryRequestClient } from '../transport.js';

const { NATIVE, EMULATED } = SUPPORT;
const API = '/api/v1';

// The browser edition runs entirely in the tab on a demonstration deployment. Its demo accounts and
// their password are shown on the simulator's own sign-in page and exist only in that in-memory
// database; the adapter signs in as the organisation administrator demo role, which may control the
// twin and read its ground truth.
const DEMO_ACCOUNT = { email: 'admin@aicn.demo', password: 'aicn-demo-2026' };

const EVENTS = [
  ['none', 'No injected event'],
  ['stray', 'An animal wanders away from its herd'],
  ['illness', 'An animal becomes ill'],
  ['collar_failure', 'A collar stops working'],
  ['collar_dropped', 'A collar falls off and lies still'],
  ['battery_drain', 'A collar battery drains fast'],
  ['gateway_outage', 'LoRaWAN gateway offline'],
  ['fence_breach', 'A herd leaves the farm boundary'],
  ['night_disturbance', 'A herd runs (predator or theft disturbance)'],
  ['drought', 'Pasture dries and water is not refilled'],
  ['pump_failure', 'Borehole pump fails'],
  ['marine_heatwave', 'Sea temperature anomaly'],
  ['entanglement', 'A turtle gets entangled']
];

export const descriptor = {
  id: 'aicn',
  name: 'AICN',
  domain: 'Conservation · Agent-based twin',
  summary: 'Animal intelligence for farms and coasts: livestock collars, marine monitoring, UAV and ROV missions on a digital twin.',
  fidelity: FIDELITY.EDUCATIONAL,
  fidelityNote:
    'A behavioural twin, not a physics model: herds follow a daily schedule with random offsets, collars sample every 15 minutes and uplink hourly, and collar temperature and signal strength are heuristics. The project reports its anomaly engine detecting 39 of 40 injected events over five seeds. It is useful for exercising the detection and alerting pipeline, not for predicting animal behaviour.',
  engine: { name: 'aicn', version: 'published build', runtime: 'Python on Pyodide 0.29 (WebAssembly)' },
  support: {
    initialize: NATIVE,
    configure: EMULATED,
    validate: EMULATED,
    start: EMULATED,
    pause: EMULATED,
    resume: EMULATED,
    stop: EMULATED,
    reset: EMULATED,
    step: NATIVE,
    getState: NATIVE,
    getTelemetry: EMULATED,
    exportResults: NATIVE
  },
  supportNotes: [
    'initialize: starts the engine and signs in with the simulator\'s published organisation-administrator demo account (in-tab demonstration data only).',
    'step: native. One step advances the twin by the configured step length (POST /sim/step).',
    'start/pause/resume/stop: the twin only moves when stepped, so the adapter runs it by stepping in a loop and pauses or stops between steps. Nothing in the engine is interrupted.',
    'configure/reset: the twin has no reset and its seed is fixed, so the adapter restarts the engine (a fresh in-memory deployment) whenever a run has moved the clock. That takes several seconds and is what makes runs repeatable.',
    'validate: the platform checks ranges; the engine validates each step and event when it is sent.',
    'getTelemetry: the values read after the most recent step.',
    'exportResults: the engine dashboard, twin status and open alerts at the end of the run.'
  ],
  frame: { frame: 'ENU about the followed animal\'s first position' },
  view: { x: 'east', y: 'north', z: 'moved', charts: ['moved', 'alerts', 'collar_battery'] },
  templates: [
    { name: 'Quiet day', description: 'Twelve hours with no injected event. The alert count should stay at zero; anything else is a false alarm.', overrides: {} },
    { name: 'Stray animal', description: 'An animal wanders from its herd after one hour; watch its distance grow and when the missing-animal alert is raised.', overrides: { event: 'stray' } },
    { name: 'Gateway outage', description: 'The LoRaWAN gateway goes offline after one hour and collars store their readings.', overrides: { event: 'gateway_outage', duration: 6 } }
  ],
  channels: [
    { id: 'east', label: 'Followed animal, east of its start', unit: 'm', group: 'position', digits: 0, source: 'state' },
    { id: 'north', label: 'Followed animal, north of its start', unit: 'm', group: 'position', digits: 0, source: 'state' },
    { id: 'moved', label: 'Followed animal, distance from its start', unit: 'm', group: 'position', digits: 0, source: 'derived' },
    { id: 'straying', label: 'Animals straying (truth)', unit: 'count', group: 'mission', digits: 0, source: 'state' },
    { id: 'ill', label: 'Animals ill (truth)', unit: 'count', group: 'mission', digits: 0, source: 'state' },
    { id: 'missing', label: 'Animals reported missing', unit: 'count', group: 'mission', digits: 0, source: 'estimate' },
    { id: 'alerts', label: 'Alerts in the list', unit: 'count', group: 'mission', digits: 0, source: 'estimate' },
    { id: 'collars_failed', label: 'Collars failed or dropped (truth)', unit: 'count', group: 'system', digits: 0, source: 'state' },
    { id: 'collar_battery', label: 'Mean collar battery', unit: '%', group: 'system', digits: 1, source: 'state' },
    { id: 'buffered', label: 'Readings buffered in collars', unit: 'count', group: 'system', digits: 0, source: 'state' },
    { id: 'observations', label: 'Livestock observations in the last 24 h', unit: 'count', group: 'system', digits: 0, source: 'estimate' },
    { id: 'wind', label: 'Wind speed', unit: 'm/s', group: 'environment', digits: 1, source: 'state' },
    { id: 'rain', label: 'Rain rate (mm/h)', unit: '1', group: 'environment', digits: 1, source: 'state' },
    { id: 'visibility', label: 'Visibility', unit: 'km', group: 'environment', digits: 1, source: 'state' }
  ],
  parameters: [
    { path: 'event', label: 'Injected event', type: 'enum', options: EVENTS.map(([value, label]) => ({ value, label })), default: 'none', group: 'mission' },
    { path: 'event_at', label: 'Inject after', type: 'number', unit: 'h', min: 0, max: 48, step: 0.25, default: 1, group: 'mission', help: 'Used only when an event is chosen; applied at the first step at or after this time.' },
    { path: 'duration', label: 'Run duration', type: 'number', unit: 'h', min: 1, max: 72, step: 1, default: 12, group: 'simulation' },
    { path: 'step_min', label: 'Step length', type: 'integer', unit: 'min', min: 15, max: 120, step: 15, default: 15, group: 'simulation', help: 'The twin samples collars every 15 minutes.' }
  ],
  assumptions: [
    'The deployment (farms, herds, collars, gateways, marine area) is the engine\'s demonstration dataset.',
    '"Truth" channels come from the simulator\'s ground-truth endpoint, which the engine keeps apart from observations; "reported" channels are what the platform\'s users would see.',
    'The followed animal is the one the injected event affects when the engine names it, otherwise the first animal in the list.',
    'Injected events use the engine\'s default target and parameters.'
  ],
  limitations: [
    'Behavioural model only: no animal physiology or movement physics; collar temperature and signal strength are heuristics.',
    'Herd position jitter is added per tick regardless of step length, so herds spread about 30 times faster during the 30 s steps the twin uses while a mission is running (audit finding).',
    'No trained species model: the engine\'s vision slot reports "unavailable".',
    'The twin\'s seed is fixed in the engine and cannot be chosen.',
    'UAV and ROV missions, marine surveys and reports need the AICN interface.',
    'Each run restarts the engine, so anything done in an AICN tab is unaffected and nothing from the platform appears there.'
  ]
};

/** Pure reduction of one engine snapshot (ground truth, dashboard, alerts, weather) to channel values. */
export function mapSnapshot(snap, follow) {
  const ls = (snap.truth && snap.truth.livestock) || [];
  const a = follow ? ls.find((x) => x.tag === follow.tag) : null;
  const enu = a && follow ? geodeticToEnu(a.lat, a.lon, 0, { lat: follow.lat, lon: follow.lon, h: 0 }) : null;
  const w = snap.weather || {};
  const d = snap.dashboard || {};
  const batt = ls.map((x) => x.collar && x.collar.battery).filter((v) => Number.isFinite(v));
  return {
    east: enu ? enu[0] : null,
    north: enu ? enu[1] : null,
    moved: enu ? Math.hypot(enu[0], enu[1]) : null,
    straying: ls.filter((x) => x.straying).length,
    ill: ls.filter((x) => x.illness > 0).length,
    missing: d.animals ? d.animals.missing : null,
    alerts: Array.isArray(snap.alerts) ? snap.alerts.length : null,
    collars_failed: ls.filter((x) => x.collar && (x.collar.failed || x.collar.dropped)).length,
    collar_battery: batt.length ? batt.reduce((s, v) => s + v, 0) / batt.length : null,
    buffered: ls.reduce((s, x) => s + ((x.collar && x.collar.buffered) || 0), 0),
    observations: d.livestock_observations_24h === undefined ? null : d.livestock_observations_24h,
    wind: w.wind_mps,
    rain: w.rain_mm_h,
    visibility: w.visibility_km
  };
}

export class AicnModule extends SimulationModule {
  constructor(context = {}) {
    super(descriptor);
    this.base = (context.projectsBase || '/projects') + '/aicn/engine/';
    this.onStatus = context.onStatus || null;
    this.WorkerCtor = context.WorkerCtor;
    this.yield = context.yieldMs === undefined ? 0 : context.yieldMs;
    this.client = null;
    this.dirty = false; // the engine clock has moved since it was started
    this._clear();
  }

  _clear() {
    this.t = 0;
    this.clock0 = null;
    this.follow = null;
    this.last = null;
    this.injected = false;
    this.seenAlerts = new Set();
    this.looping = false;
    this.wantRun = false;
    this.finished = false;
  }

  async _boot() {
    if (this.worker) this.worker.terminate();
    const { worker, ready } = startWorker(this.base + 'worker.js', { onStatus: this.onStatus, WorkerCtor: this.WorkerCtor });
    this.worker = worker;
    await ready;
    this.client = new BinaryRequestClient(worker);
    const login = (await this.client.request('POST', API + '/auth/login', DEMO_ACCOUNT)).data;
    this.client.headers.authorization = 'Bearer ' + login.access_token; // kept in memory only
    this.dirty = false;
    if (this.onStatus) this.onStatus('');
  }

  async _initialize() {
    await this._boot();
  }

  async _fresh() {
    this.wantRun = false;
    while (this.looping) await new Promise((r) => setTimeout(r, 5)); // let a step in flight finish
    if (this.dirty) await this._boot();
    this._clear();
    const status = (await this.client.request('GET', API + '/sim/status')).data;
    this.status = status;
    this.clock0 = Date.parse(status.clock);
    const truth = (await this.client.request('GET', API + '/sim/ground-truth')).data;
    const first = (truth.livestock || [])[0];
    this.follow = first ? { tag: first.tag, lat: first.lat, lon: first.lon } : null;
  }

  async _configure() {
    await this._fresh();
  }

  async _validate(c) {
    const issues = [];
    if (!this.status || !this.status.enabled) issues.push({ level: 'error', path: 'event', message: 'The digital twin is not running in this engine build.' });
    if (c.event !== 'none' && this.status && this.status.scenarios && !this.status.scenarios[c.event]) issues.push({ level: 'error', path: 'event', message: `Event "${c.event}" is not offered by the published engine build.` });
    if (c.event !== 'none' && c.event_at >= c.duration) issues.push({ level: 'warning', path: 'event_at', message: 'The event is injected after the run ends, so it will not happen.' });
    if (/marine|entangle/.test(c.event) && this.status && !this.status.has_marine) issues.push({ level: 'warning', path: 'event', message: 'This deployment has no marine area for the event to act on.' });
    return issues;
  }

  /** One engine step plus the read-back of truth, dashboard and alerts. Returns true when the run is over. */
  async _one() {
    const c = this.config;
    this.dirty = true;
    if (c.event !== 'none' && !this.injected && this.t >= c.event_at * 3600 - 1e-6) {
      this.injected = true;
      const r = (await this.client.request('POST', API + '/sim/scenario', { kind: c.event, params: {} })).data;
      const msg = (r && r.message) || c.event;
      this.emitEvent(this.t, 'warn', 'EVENT_INJECTED', `Injected: ${msg}`);
      const tag = /\b([A-Z]{2}-[A-Z]\d{3})\b/.exec(msg);
      if (tag) {
        const truth = (await this.client.request('GET', API + '/sim/ground-truth')).data;
        const a = (truth.livestock || []).find((x) => x.tag === tag[1]);
        if (a) this.follow = { tag: a.tag, lat: a.lat, lon: a.lon };
      }
    }
    const step = (await this.client.request('POST', API + '/sim/step', { minutes: c.step_min })).data;
    const [truth, dashboard, alerts] = await Promise.all([
      this.client.request('GET', API + '/sim/ground-truth'),
      this.client.request('GET', API + '/dashboard'),
      this.client.request('GET', API + '/alerts')
    ]);
    const t = (Date.parse(step.to) - this.clock0) / 1000;
    this.t = Number.isFinite(t) ? t : this.t + c.step_min * 60;
    const snap = { truth: truth.data, dashboard: dashboard.data, alerts: alerts.data, weather: truth.data.weather };
    this.snap = snap;
    this.last = mapSnapshot(snap, this.follow);
    this.emitSample(this.t, this.last);
    for (const al of Array.isArray(alerts.data) ? alerts.data : []) {
      const id = al.id === undefined ? JSON.stringify(al) : al.id;
      if (this.seenAlerts.has(id)) continue;
      this.seenAlerts.add(id);
      const sev = String(al.severity || al.level || '').toLowerCase();
      this.emitEvent(this.t, /crit|high|urgent/.test(sev) ? 'critical' : 'warn', 'ALERT', `Alert raised: ${al.title || al.kind || al.type || 'alert'}` + (al.message || al.summary ? ` — ${al.message || al.summary}` : ''));
    }
    return this.t >= c.duration * 3600 - 1e-6;
  }

  async _loop() {
    if (this.looping) return;
    this.looping = true;
    try {
      while (this.wantRun && !this.finished) {
        this.finished = await this._one();
        if (this.yield >= 0) await new Promise((r) => setTimeout(r, this.yield)); // let pause, stop and the UI in
      }
    } catch (e) {
      this.looping = false;
      this.wantRun = false;
      if (this.lifecycle === 'running') this._fail(e).catch(() => {});
      return;
    }
    this.looping = false;
    if (this.finished && this.wantRun) {
      this.wantRun = false;
      this.complete();
    }
  }

  async _start() {
    this.wantRun = true;
    this._loop();
  }
  async _pause() {
    this.wantRun = false;
    while (this.looping) await new Promise((r) => setTimeout(r, 5));
  }
  async _resume() {
    this.wantRun = true;
    this._loop();
  }
  async _stop() {
    await this._pause();
  }
  async _reset() {
    await this._fresh();
  }
  async _step(n) {
    for (let i = 0; i < n; i += 1) {
      this.finished = await this._one();
      if (this.finished) return true;
    }
    return false;
  }

  async _getState() {
    const s = (await this.client.request('GET', API + '/sim/status')).data;
    const ls = (this.snap && this.snap.truth && this.snap.truth.livestock) || [];
    const f = this.follow;
    return {
      mode: s.local_time_eat ? `${s.local_time_eat} EAT` : s.clock,
      phase: f ? `following ${f.tag}` : null,
      engineStatus: { clock: s.clock, active_runs: Object.keys(s.active_runs || {}).length, worlds: s.worlds },
      vehicles: f ? [{ id: f.tag, kind: 'animal', position: [0, 0, 0] }, ...ls.filter((x) => x.tag !== f.tag).map((x) => { const e = geodeticToEnu(x.lat, x.lon, 0, { lat: f.lat, lon: f.lon, h: 0 }); return { id: x.tag, kind: 'animal', position: [e[0], e[1], 0] }; })] : []
    };
  }

  async _getTelemetry() {
    return this.last ? { t: this.t, ...this.last } : null;
  }

  async _exportResults() {
    if (!this.snap) return null;
    const d = this.snap.dashboard || {};
    const al = Array.isArray(this.snap.alerts) ? this.snap.alerts : [];
    return { twin_clock_start: this.status ? this.status.clock : null, followed_animal: this.follow ? this.follow.tag : null, dashboard: { now: d.now, animals: d.animals, livestock_observations_24h: d.livestock_observations_24h, devices: d.devices }, alerts: al.slice(0, 50).map((a) => ({ id: a.id, title: a.title || a.kind || a.type, severity: a.severity || a.level, status: a.status })), alert_count: al.length };
  }

  async _dispose() {
    this.wantRun = false;
    if (this.worker) this.worker.terminate();
    this.worker = null;
  }
}
