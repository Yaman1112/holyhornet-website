// Adapter: DeepFlight AI (engine `deepflight`, Python on Pyodide, worker at
// /projects/deepflight/engine/worker.js). Protocol: HTTP-shaped req/res mirroring the FastAPI routes,
// plus a "stream" message carrying what the WebSocket would send. Positions are local ENU metres,
// angles radians (converted to degrees for display channels).

import { SimulationModule, SUPPORT, FIDELITY } from '../../core/contract.js';
import { startWorker, RequestClient, DEG } from '../transport.js';

const { NATIVE, EMULATED } = SUPPORT;

const SCENARIOS = [
  ['M1', 'M1 · Milestone flight'],
  ['A', 'A'],
  ['C', 'C'],
  ['D', 'D'],
  ['F', 'F'],
  ['G', 'G'],
  ['H', 'H'],
  ['I', 'I'],
  ['K', 'K'],
  ['L', 'L']
];

export const descriptor = {
  id: 'deepflight',
  name: 'DeepFlight AI',
  domain: 'Navigation · Sensor fusion',
  summary: 'GNSS-denied indoor quadrotor: ESKF with visual-inertial odometry, integrity monitoring, mapping and planning.',
  fidelity: FIDELITY.ENGINEERING,
  fidelityNote:
    'The estimator, integrity monitor and planner are the subject of the model and have unit, contract and golden-digest tests. The vehicle itself is a simplified point mass with first-order attitude lag (no thrust or motor saturation), so flight-dynamics quantities are indicative only.',
  engine: { name: 'deepflight', version: 'published build', runtime: 'Python on Pyodide 0.29 (WebAssembly)' },
  support: {
    initialize: NATIVE,
    configure: NATIVE,
    validate: EMULATED,
    start: NATIVE,
    pause: NATIVE,
    resume: NATIVE,
    stop: EMULATED,
    reset: NATIVE,
    step: NATIVE,
    getState: NATIVE,
    getTelemetry: EMULATED,
    exportResults: NATIVE
  },
  supportNotes: [
    'validate: the engine validates when the session is created (configure); validate() reports that result.',
    'stop: the engine has pause but no stop; the adapter pauses the session and marks the run stopped.',
    'step: one step advances 0.1 s of simulated time (ten 10 ms engine steps).',
    'getTelemetry: served from the most recent 10 Hz frame.'
  ],
  frame: { frame: 'ENU' },
  view: { x: 'x', y: 'y', z: 'z', ref: { x: 'tx', y: 'ty', z: 'tz', label: 'Ground truth' }, charts: ['err', 'sigma_h', 'inliers'] },
  templates: [
    { name: 'Milestone flight, seed 7', description: 'The reference GNSS-denied flight used by the project for its milestone check.', overrides: { scenario: 'M1', seed: 7 } },
    { name: 'Milestone flight, seed 11', description: 'Same flight with a different seed, to see run-to-run spread of position error.', overrides: { scenario: 'M1', seed: 11 } }
  ],
  channels: [
    { id: 'x', label: 'Estimated east', unit: 'm', group: 'position', digits: 2, source: 'estimate' },
    { id: 'y', label: 'Estimated north', unit: 'm', group: 'position', digits: 2, source: 'estimate' },
    { id: 'z', label: 'Estimated height', unit: 'm', group: 'position', digits: 2, source: 'estimate' },
    { id: 'speed', label: 'Estimated speed', unit: 'm/s', group: 'velocity', digits: 2, source: 'estimate' },
    { id: 'vz', label: 'Estimated vertical speed', unit: 'm/s', group: 'velocity', digits: 2, source: 'estimate' },
    { id: 'yaw', label: 'Yaw', unit: 'deg', group: 'attitude', digits: 1, source: 'estimate' },
    { id: 'pitch', label: 'Pitch', unit: 'deg', group: 'attitude', digits: 1, source: 'estimate' },
    { id: 'roll', label: 'Roll', unit: 'deg', group: 'attitude', digits: 1, source: 'estimate' },
    { id: 'err', label: 'Position error (est − truth)', unit: 'm', group: 'navigation', digits: 3, source: 'derived' },
    { id: 'sigma_h', label: 'Horizontal 1σ', unit: 'm', group: 'navigation', digits: 3, source: 'estimate' },
    { id: 'sigma_v', label: 'Vertical 1σ', unit: 'm', group: 'navigation', digits: 3, source: 'estimate' },
    { id: 'sigma_yaw', label: 'Yaw 1σ', unit: 'deg', group: 'navigation', digits: 2, source: 'estimate' },
    { id: 'inliers', label: 'VIO inlier features', unit: 'count', group: 'navigation', digits: 0, source: 'sensor' },
    { id: 'battery', label: 'Battery', unit: '%', group: 'power', digits: 1, min: 15, source: 'state' },
    { id: 'power', label: 'Electrical power', unit: 'W', group: 'power', digits: 0, source: 'state' },
    { id: 'compute', label: 'Estimator compute time', unit: 'ms', group: 'system', digits: 1, source: 'state' },
    { id: 'tx', label: 'True east', unit: 'm', group: 'position', digits: 2, source: 'state' },
    { id: 'ty', label: 'True north', unit: 'm', group: 'position', digits: 2, source: 'state' },
    { id: 'tz', label: 'True height', unit: 'm', group: 'position', digits: 2, source: 'state' }
  ],
  parameters: [
    { path: 'scenario', label: 'Scenario', type: 'enum', options: SCENARIOS.map(([value, label]) => ({ value, label })), default: 'M1', group: 'mission' },
    { path: 'seed', label: 'Random seed', type: 'integer', unit: 'count', min: 0, max: 1000000, default: 7, group: 'simulation' },
    { path: 'rate', label: 'Simulation speed', type: 'number', unit: '1', min: 0.1, max: 16, step: 0.1, default: 1, group: 'simulation', help: 'Requested multiple of real time; WebAssembly may run slower.' }
  ],
  assumptions: [
    'Vehicle truth is a point mass with first-order roll/pitch lag, linear drag and an Ornstein-Uhlenbeck gust; no thrust or motor saturation.',
    'Feature tracking is simulated: track identities are supplied to the visual front end.',
    'Battery power is hover power scaled by (T/g)^1.5 (momentum-theory proxy).',
    '"True" channels are simulation ground truth, shown for validation only; the autopilot closes on the estimate.'
  ],
  limitations: [
    'VIO covariance is 5–10× over-confident and relies on a calibrated drift bound (documented by the project).',
    'Planning is 2.5-D; scenario F has known collisions.',
    'Scenarios B, E and J are defined but not implemented and are not offered here.',
    'Estimator compute time is wall-clock and is not reproducible; all other channels are deterministic for a given seed.',
    'Hardware (PX4) mode needs the desktop install and is not available in the browser.'
  ]
};

/** Pure mapping from one engine frame to platform channel values. */
export function mapFrame(f) {
  const e = f.est || {};
  const p = e.p || [];
  const v = e.v || [];
  const tp = (f.truth && f.truth.p) || [];
  return {
    x: p[0],
    y: p[1],
    z: p[2],
    speed: v.length === 3 ? Math.hypot(v[0], v[1], v[2]) : null,
    vz: v[2],
    yaw: e.yaw === undefined ? null : e.yaw * DEG,
    pitch: e.pitch === undefined ? null : e.pitch * DEG,
    roll: e.roll === undefined ? null : e.roll * DEG,
    err: f.truth ? f.truth.error_m : null,
    sigma_h: e.sigma_h,
    sigma_v: e.sigma_v,
    sigma_yaw: e.sigma_yaw_deg,
    inliers: f.inlier_count,
    battery: f.battery ? f.battery.pct : null,
    power: f.battery ? f.battery.power_w : null,
    compute: f.compute_ms,
    tx: tp[0],
    ty: tp[1],
    tz: tp[2]
  };
}

export class DeepFlightModule extends SimulationModule {
  constructor(context = {}) {
    super(descriptor);
    this.base = (context.projectsBase || '/projects') + '/deepflight/';
    this.onStatus = context.onStatus || null;
    this.WorkerCtor = context.WorkerCtor;
    this.client = null;
    this.sid = null;
    this.frame = null;
    this.integrity = null;
    this.mode = null;
    this.lastT = -1;
    this.createError = null;
  }

  async _initialize() {
    const { worker, ready } = startWorker(this.base + 'engine/worker.js', { onStatus: this.onStatus, WorkerCtor: this.WorkerCtor });
    this.worker = worker;
    const info = (await ready).info || {};
    descriptor.engine.version = info.version || descriptor.engine.version;
    this.client = new RequestClient(worker);
    this.client.onStream = (m) => this._onStream(m);
    this.client.onError = (e) => this._fail(e).catch(() => {});
  }

  _fresh() {
    this.frame = null;
    this.integrity = null;
    this.mode = null;
    this.lastT = -1;
  }

  async _configure(c) {
    this._fresh();
    this.createError = null;
    try {
      const s = await this.client.request('POST', '/api/sessions', { scenario: c.scenario, seed: c.seed, overrides: {} });
      this.sid = s.id;
      this.info = s.info || null;
      this.worker.postMessage({ type: 'subscribe', sid: this.sid });
      if (c.rate !== 1) await this._control('speed', c.rate);
    } catch (e) {
      if (e.status === 400) this.createError = e.message; // a rejected configuration, not an engine failure
      else throw e;
    }
  }

  async _validate() {
    return this.createError ? [{ level: 'error', path: 'scenario', message: 'The engine rejected this configuration: ' + this.createError }] : [];
  }

  _control(action, value) {
    return this.client.request('POST', `/api/sessions/${this.sid}/control`, value === undefined ? { action } : { action, value });
  }

  async _start() {
    await this._control('start');
  }
  async _pause() {
    await this._control('pause');
  }
  async _resume() {
    await this._control('start');
  }
  async _stop() {
    await this._control('pause');
  }
  async _reset() {
    this._fresh();
    await this._control('reset');
  }
  async _step(n) {
    const s = await this._control('step', n * 0.1);
    // The engine answers before its stream delivers the new frames; step() must not resolve until
    // the telemetry for the stepped interval has actually arrived.
    const target = Math.round(s.t * 10) / 10 - 0.05;
    const t0 = Date.now();
    while (this.lastT < target && !s.finished) {
      if (Date.now() - t0 > 5000) throw new Error('The engine did not deliver the frames for the stepped interval');
      await new Promise((r) => setTimeout(r, 20));
    }
    return Boolean(s.finished);
  }
  setSpeed(x) {
    if (this.sid) this._control('speed', x).catch(() => {});
  }

  _onStream(m) {
    if (m.type !== 'stream') return;
    for (const msg of m.msgs) {
      const frames = msg.type === 'frames' || msg.type === 'history' ? msg.frames : null;
      if (frames) for (const f of frames) this._frame(f);
      if (msg.status && msg.status.id === this.sid && msg.status.finished) this.complete();
    }
  }

  _frame(f) {
    if (!(f.t > this.lastT)) return;
    this.lastT = f.t;
    this.frame = f;
    this.emitSample(f.t, mapFrame(f));
    const st = f.integrity && f.integrity.state;
    if (st && st !== this.integrity) {
      if (this.integrity !== null) {
        const sev = st === 'RELIABLE' ? 'info' : st === 'DEGRADED' || st === 'RECOVERING' || st === 'UNCERTAIN' ? 'warn' : 'critical';
        this.emitEvent(f.t, sev, 'INTEGRITY', `Navigation integrity ${this.integrity} → ${st}` + (f.integrity.reasons && f.integrity.reasons.length ? ` (${f.integrity.reasons.join('; ')})` : ''));
      }
      this.integrity = st;
    }
    if (f.mode !== this.mode) {
      if (this.mode !== null) this.emitEvent(f.t, 'info', 'MODE', `Flight mode ${this.mode} → ${f.mode}`);
      this.mode = f.mode;
    }
    for (const e of f.events || []) {
      const lvl = String(e.level || e.severity || 'info').toLowerCase();
      const sev = /crit|error|fail/.test(lvl) ? 'critical' : /warn|caution/.test(lvl) ? 'warn' : 'info';
      this.emitEvent(Number.isFinite(e.t) ? e.t : f.t, sev, String(e.kind || e.type || e.code || 'EVENT').toUpperCase(), String(e.message || e.text || e.detail || JSON.stringify(e)));
    }
  }

  async _getState() {
    if (!this.sid) return {};
    const s = await this.client.request('GET', `/api/sessions/${this.sid}`);
    const f = this.frame;
    return {
      engineStatus: { running: s.running, finished: s.finished, speed: s.speed, t: s.t, frames: s.frames },
      pose: f ? { frame: 'ENU', position: f.est.p, velocity: f.est.v, attitude: { roll: f.est.roll, pitch: f.est.pitch, yaw: f.est.yaw } } : null,
      mode: f ? f.mode : null,
      phase: f ? f.behaviour : null,
      integrity: f ? f.integrity.state : null,
      path: f ? f.path : null,
      goal: f ? f.goal : null
    };
  }

  async _getTelemetry() {
    return this.frame ? { t: this.frame.t, ...mapFrame(this.frame) } : null;
  }

  async _exportResults(format) {
    if (!this.sid) return null;
    if (format === 'csv') return this.client.request('GET', `/api/sessions/${this.sid}/export/trajectory.csv`);
    const j = await this.client.request('GET', `/api/sessions/${this.sid}/export/session.json`);
    return { metrics: j.metrics, replans: j.replans, place_events: j.place_events, note: j.ground_truth_note };
  }

  async _dispose() {
    if (this.worker) this.worker.terminate();
    this.worker = null;
  }
}
