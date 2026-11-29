// Adapter: Falcon Intelligence (engine `fi`, FastAPI on Pyodide 0.29, worker at
// /projects/falcon-intelligence/engine/worker.js). Protocol: HTTP-shaped req/res with ArrayBuffer
// bodies through the real ASGI app (authentication and roles apply).
//
// The engine's simulator streams a scripted synthetic flight of one bird through its normal tracker
// ingest path IN REAL TIME, about one position report per second, for a few minutes. It cannot be
// paused, sped up, stepped or seeded. The adapter starts a scenario (POST /api/simulator/run) and
// polls the tracking overview several times a second, recording each new position report: these are the
// reported fixes a tracker would deliver (with the engine's noise and drop-outs), not truth.
// Simulation time is seconds since the first report. Positions arrive as latitude/longitude and are
// converted to local east-north metres about the first report.

import { SimulationModule, SUPPORT, FIDELITY } from '../../core/contract.js';
import { geodeticToEnu } from '../../core/frames.js';
import { startWorker, BinaryRequestClient } from '../transport.js';

const { NATIVE, EMULATED, UNSUPPORTED } = SUPPORT;

const SCENARIOS = [
  ['normal_flight', 'Normal flight session'],
  ['long_distance', 'Long-distance flight'],
  ['high_altitude', 'High-altitude telemetry record'],
  ['unusual_movement', 'Unusual movement pattern'],
  ['signal_loss', 'Sudden loss of tracking signal'],
  ['low_battery', 'Low device battery'],
  ['missing_falcon', 'Missing falcon recovery case']
];

const POLL_MS = 350; // the engine reports about once a second; polling faster than that misses fewer reports
const SILENCE_S = 25; // no new report for this long ends the recording
const MAX_S = 600;

export const descriptor = {
  id: 'falcon-intelligence',
  name: 'Falcon Intelligence',
  domain: 'Telemetry records',
  summary: 'One record for every falcon: tracking, flight analytics, care and training.',
  fidelity: FIDELITY.EDUCATIONAL,
  fidelityNote:
    'The simulator is a synthetic data generator: scripted flight segments (duration, target speed, turn rate, climb) with a first-order speed lag and a flat-earth conversion, plus modelled GNSS noise, outliers, battery drain and signal strength. There is no flight dynamics. It exists to exercise the tracker ingest, quality-flag and alerting pipeline, and says so itself. 31 project tests.',
  engine: { name: 'fi', version: 'published build', runtime: 'Python on Pyodide 0.29 (WebAssembly)' },
  support: {
    initialize: NATIVE,
    configure: EMULATED,
    validate: EMULATED,
    start: NATIVE,
    pause: UNSUPPORTED,
    resume: UNSUPPORTED,
    stop: EMULATED,
    reset: EMULATED,
    step: UNSUPPORTED,
    getState: NATIVE,
    getTelemetry: EMULATED,
    exportResults: NATIVE
  },
  supportNotes: [
    'initialize: starts the engine and signs in through its passwordless demo sign-in as the facility administrator demo role (the engine offers this itself for its synthetic demo workspace).',
    'configure/validate: checks the chosen bird and scenario against what the engine offers.',
    'start: starts the engine scenario and records each position report as the engine delivers it, in real time.',
    'pause/resume/step: the engine streams the flight on its own clock and has no pause, step or speed control.',
    'stop: the adapter stops recording. The engine has no stop and finishes streaming the scripted flight by itself.',
    'reset: clears the recording. A new run can start once the previous flight has finished streaming.',
    'exportResults: the engine\'s own comparison of reported fixes with its simulated truth (delivery ratio and position error).'
  ],
  frame: { frame: 'ENU about the first reported position' },
  view: { x: 'east', y: 'north', z: 'alt', charts: ['alt', 'speed', 'accuracy'] },
  templates: [
    { name: 'Normal flight', description: 'A scripted training flight delivered through the tracker ingest path. Takes a few minutes in real time.', overrides: {} },
    { name: 'Loss of signal', description: 'Reports stop about 35 s into a pursuit flight; the recording ends after a period of silence.', overrides: { scenario: 'signal_loss' } },
    { name: 'High altitude', description: 'A steeper climb profile, to see the altitude record.', overrides: { scenario: 'high_altitude' } }
  ],
  channels: [
    { id: 'east', label: 'East of first report', unit: 'm', group: 'position', digits: 0, source: 'sensor' },
    { id: 'north', label: 'North of first report', unit: 'm', group: 'position', digits: 0, source: 'sensor' },
    { id: 'alt', label: 'Altitude (barometric, as reported)', unit: 'm', group: 'position', digits: 1, source: 'sensor' },
    { id: 'speed', label: 'Reported speed', unit: 'm/s', group: 'velocity', digits: 1, source: 'sensor' },
    { id: 'heading', label: 'Reported heading', unit: 'deg', group: 'attitude', digits: 0, source: 'sensor' },
    { id: 'accuracy', label: 'Reported position accuracy', unit: 'm', group: 'navigation', digits: 1, source: 'sensor' },
    { id: 'hdop', label: 'HDOP', unit: '1', group: 'navigation', digits: 2, source: 'sensor' },
    { id: 'quality', label: 'Fix quality flag', unit: 'count', group: 'navigation', digits: 0, source: 'sensor' },
    { id: 'battery', label: 'Tracker battery', unit: '%', group: 'power', digits: 0, min: 20, source: 'sensor' },
    { id: 'rssi', label: 'Signal strength', unit: 'dBm', group: 'system', digits: 0, source: 'sensor' },
    { id: 'age', label: 'Age of the latest report', unit: 's', group: 'system', digits: 0, max: 10, source: 'state' }
  ],
  parameters: [
    { path: 'scenario', label: 'Scenario', type: 'enum', options: SCENARIOS.map(([value, label]) => ({ value, label })), default: 'normal_flight', group: 'mission' },
    { path: 'bird', label: 'Bird (position in the tracked list)', type: 'integer', unit: 'count', min: 1, max: 12, default: 1, group: 'aircraft', help: 'The demo workspace tracks a handful of birds; 1 is the first in its list.' }
  ],
  assumptions: [
    'Every bird, record and telemetry point is synthetic, from the engine\'s demo workspace.',
    'Channels are the reports a tracker would deliver, after the engine\'s modelled noise, outliers and drop-outs. The engine keeps the simulated truth and reports the error against it at the end.',
    'East and north are computed on the WGS-84 ellipsoid about the first reported position.'
  ],
  limitations: [
    'Real time only: a scenario takes a few minutes of wall-clock time and cannot be paused, stepped or sped up.',
    'Not reproducible: the engine starts live runs without a seed and stamps them with the wall clock (audit finding), so two runs of the same scenario differ.',
    'The simulated acceleration is an ad hoc sum yet feeds metrics the engine labels "measured" (audit finding); acceleration is not exposed here.',
    'Reports are read by polling the engine\'s latest-position view, which shows only the newest report. A report replaced before the next poll would be missed, and reports made on the ground before and after the flight are recorded too, so the recorded count can differ from the in-flight count the engine reports; every run states both. Each recorded point keeps the engine\'s own timestamp.',
    'While a flight is streaming in the engine, another run for the same bird cannot be started cleanly.',
    'Care, training, breeding and vision workflows need the Falcon Intelligence interface.'
  ]
};

/** Pure mapping from one tracking-overview entry (+ origin) to channel values. */
export function mapEntry(me, origin) {
  const p = me.position || {};
  const d = me.device || {};
  const enu = origin && Number.isFinite(p.lat) && Number.isFinite(p.lon) ? geodeticToEnu(p.lat, p.lon, 0, origin) : null;
  return {
    east: enu ? enu[0] : null,
    north: enu ? enu[1] : null,
    alt: p.alt_m,
    speed: p.speed_mps,
    heading: p.heading_deg,
    accuracy: p.accuracy_m,
    hdop: p.hdop,
    quality: p.quality,
    battery: d.battery_pct,
    rssi: d.rssi,
    age: me.age_s
  };
}

export class FalconModule extends SimulationModule {
  constructor(context = {}) {
    super(descriptor);
    this.base = (context.projectsBase || '/projects') + '/falcon-intelligence/engine/';
    this.loc = context.location || globalThis.location || { host: 'localhost', protocol: 'http:' };
    this.onStatus = context.onStatus || null;
    this.WorkerCtor = context.WorkerCtor;
    this.pollMs = context.pollMs === undefined ? POLL_MS : context.pollMs;
    this.silenceS = context.silenceS === undefined ? SILENCE_S : context.silenceS;
    this.now = context.now || (() => Date.now());
    this.client = null;
    this.timer = null;
    this._clear();
  }

  _clear() {
    clearTimeout(this.timer);
    this.timer = null;
    this.recording = false;
    this.runId = null;
    this.origin = null;
    this.t0 = null;
    this.lastTs = null;
    this.lastNew = 0;
    this.started = 0;
    this.entry = null;
    this.lastState = null;
    this.summary = null;
    this.recorded = 0;
  }

  async _initialize() {
    const root = this.base.replace(/\/engine\/$/, '');
    const { worker, ready } = startWorker(this.base + 'worker.js', { onStatus: this.onStatus, WorkerCtor: this.WorkerCtor, initMessage: { type: 'init', host: this.loc.host, scheme: String(this.loc.protocol || 'https:').replace(':', ''), root } });
    this.worker = worker;
    await ready;
    this.client = new BinaryRequestClient(worker);
    const demo = (await this.client.request('GET', '/api/auth/demo-accounts')).data || {};
    const acct = demo.demo && (demo.accounts || []).find((a) => a.role === 'admin');
    if (!acct) throw new Error('The engine did not offer its demo sign-in, so the platform cannot use its simulator');
    const login = (await this.client.request('POST', '/api/auth/demo-login', { user_id: acct.id })).data;
    this.client.headers.authorization = 'Bearer ' + login.token; // kept in memory only
    if (this.onStatus) this.onStatus('');
  }

  async _overview() {
    return ((await this.client.request('GET', '/api/tracking/overview')).data || {}).falcons || [];
  }

  async _configure(c) {
    this._clear();
    this.configError = null;
    try {
      const [sim, birds] = await Promise.all([this.client.request('GET', '/api/simulator'), this._overview()]);
      this.sim = sim.data;
      this.birds = birds;
      this.bird = birds[c.bird - 1] || null;
    } catch (e) {
      this.configError = e.message;
    }
  }

  async _validate(c) {
    if (this.configError) return [{ level: 'error', path: 'scenario', message: 'The engine could not be queried: ' + this.configError }];
    const issues = [];
    if (!this.sim || !this.sim.enabled) issues.push({ level: 'error', path: 'scenario', message: 'The simulator is switched off in this engine build.' });
    else if (!(this.sim.live || []).some((x) => x.key === c.scenario)) issues.push({ level: 'error', path: 'scenario', message: `Scenario "${c.scenario}" is not offered by the published engine build.` });
    if (!this.bird) issues.push({ level: 'error', path: 'bird', message: `Bird: the engine tracks ${this.birds ? this.birds.length : 0} birds, so choose 1 to ${this.birds ? this.birds.length : 0}.` });
    else if (this.bird.live_sim || this.bird.in_flight) issues.push({ level: 'error', path: 'bird', message: `${this.bird.name} still has a simulated flight streaming in the engine. Wait for it to finish, or choose another bird.` });
    issues.push({ level: 'warning', path: 'scenario', message: 'This scenario plays in real time and takes a few minutes; it cannot be paused or sped up.' });
    return issues;
  }

  async _start() {
    const r = (await this.client.request('POST', '/api/simulator/run', { scenario: this.config.scenario, falcon_id: this.bird.falcon_id })).data;
    this.runId = r.run_id;
    this.recording = true;
    this.started = this.now();
    this.lastNew = this.now();
    this._poll();
  }

  _poll() {
    this.timer = setTimeout(() => this._tick().catch((e) => {
      if (this.recording) {
        this.recording = false;
        this._fail(e).catch(() => {});
      }
    }), this.pollMs);
  }

  async _tick() {
    if (!this.recording) return;
    const id = this.bird.falcon_id;
    const me = (await this._overview()).find((f) => f.falcon_id === id);
    if (!this.recording) return;
    const p = me && me.position;
    if (me && p && p.ts && p.ts !== this.lastTs && Date.parse(p.ts) >= this.started - 2000) {
      const ts = Date.parse(p.ts);
      if (this.t0 === null) {
        this.t0 = ts;
        this.origin = { lat: p.lat, lon: p.lon, h: 0 };
      }
      this.lastTs = p.ts;
      this.lastNew = this.now();
      this.entry = me;
      this.emitSample((ts - this.t0) / 1000, mapEntry(me, this.origin));
      this.recorded += 1;
      if (me.state !== this.lastState) {
        if (this.lastState !== null) this.emitEvent((ts - this.t0) / 1000, me.state === 'live' ? 'info' : 'warn', 'TRACKING_STATE', `Tracking state ${this.lastState} → ${me.state}` + (me.explain ? `: ${me.explain}` : ''));
        this.lastState = me.state;
      }
      if (p.quality !== undefined && p.quality !== 1 && p.flags) this.emitEvent((ts - this.t0) / 1000, 'warn', 'LOW_QUALITY_FIX', `Fix flagged by the engine: ${Array.isArray(p.flags) ? p.flags.join(', ') : p.flags}`);
    }
    const silent = (this.now() - this.lastNew) / 1000;
    const over = (this.now() - this.started) / 1000 > MAX_S;
    const ended = this.t0 !== null && me && !me.live_sim && !me.in_flight;
    if (ended || silent > this.silenceS || over) {
      this.recording = false;
      const t = this.simTime;
      if (!ended) this.emitEvent(t, 'warn', over ? 'TIME_LIMIT' : 'NO_REPORTS', over ? `Recording ended at the ${MAX_S} s limit` : `No new position report for ${this.silenceS} s; recording ended`);
      await this._summary();
      const s = this.summary;
      if (s) this.emitEvent(t, 'info', 'RESULT', `Engine comparison with its simulated truth: ${s.reported_points} of ${s.truth_points} points delivered in flight; the platform recorded ${this.recorded} reports in all (ground reports included)` + (s.horizontal_error_m && Number.isFinite(s.horizontal_error_m.median) ? `, horizontal error median ${s.horizontal_error_m.median} m, 95th percentile ${s.horizontal_error_m.p95} m` : ''));
      this.complete();
      return;
    }
    this._poll();
  }

  async _summary() {
    try {
      this.summary = (await this.client.request('GET', '/api/simulator/runs/' + this.runId)).data;
    } catch (e) {
      this.summary = null;
    }
  }

  async _stop() {
    this.recording = false;
    clearTimeout(this.timer);
    if (this.runId !== null) await this._summary();
  }

  async _reset() {
    this._clear();
  }

  async _getState() {
    if (!this.bird) return {};
    const me = this.entry || this.bird;
    return { mode: `${me.name} (${me.code || 'bird ' + this.config.bird})`, phase: me.label || me.state || null, tracker: me.device ? { serial: me.device.serial, model: me.device.model, link: me.device.link, tx_interval_s: me.device.tx_interval_s } : null, flight: me.live_flight ? { duration_s: me.live_flight.duration_s, distance_m: me.live_flight.distance_m } : null };
  }

  async _getTelemetry() {
    return this.entry && this.origin ? { t: this.simTime, ...mapEntry(this.entry, this.origin) } : null;
  }

  async _exportResults() {
    if (this.runId === null) return null;
    const s = this.summary || {};
    return { run_id: this.runId, recorded_points: this.recorded, bird: this.bird ? this.bird.name : null, scenario: s.scenario || this.config.scenario, status: s.status, truth_points: s.truth_points, reported_points: s.reported_points, delivery_ratio: s.delivery_ratio, horizontal_error_m: s.horizontal_error_m, vertical_error_m: s.vertical_error_m, low_quality_fixes: s.low_quality_fixes, note: s.note };
  }

  async _dispose() {
    this.recording = false;
    clearTimeout(this.timer);
    if (this.worker) this.worker.terminate();
    this.worker = null;
  }
}
