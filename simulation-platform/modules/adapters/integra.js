// Adapter: INTEGRA SYSTEMS PRO (engine `integra` + `integra_testkit`, FastAPI on Pyodide 0.29, worker
// at /projects/integra/engine/worker.js). Protocol: HTTP-shaped req/res with ArrayBuffer bodies through
// the real ASGI app, so the engine's own authentication and permissions apply.
//
// This is a BATCH engine: POST /api/v1/scenarios/{id}/run computes a fault-injection SIL scenario to
// the end in one call (about 0.1 s) and returns the whole result. The adapter records the vehicle
// track from that result and turns the state machine, diagnostics, faults and expectations into
// events. The engine tests timing and validity handling of a supervisor; it is not a physics model.

import { SimulationModule, SUPPORT, FIDELITY } from '../../core/contract.js';
import { startWorker, BinaryRequestClient } from '../transport.js';

const { NATIVE, EMULATED, UNSUPPORTED } = SUPPORT;
const API = '/api/v1';

// The browser edition runs entirely in the tab on fictional demo data. Its demo accounts are listed
// openly on the simulator's own sign-in page and exist only in that in-memory demo database; the
// adapter signs in as the Systems Engineer demo role, which holds the "simulation.run" permission.
const DEMO_ACCOUNT = { username: 'systems', password: 'Systems#2026!' };

// Demo scenarios of the first demo project (ids are stable in the shipped demo database).
const SCENARIOS = [
  [1, 'Lidar unavailable for 4 s'],
  [2, 'Radar data missing'],
  [3, 'Lidar timestamps jittered / non-monotonic'],
  [4, 'Vehicle CAN link interrupted'],
  [5, 'Camera pipeline latency +250 ms'],
  [6, 'Radar sends NaN ranges'],
  [7, 'GNSS degraded (multipath)'],
  [8, 'Supervisor process restart'],
  [9, 'CPU saturation 98 %'],
  [10, 'Replay bench bag with IMU dropout']
];

const EGO_DT = 0.5; // the engine reports the ego track every 0.5 s

export const descriptor = {
  id: 'integra',
  name: 'INTEGRA SYSTEMS PRO',
  domain: 'Systems integration · SIL',
  summary: 'A software and hardware integration workbench with fault-injection scenarios for autonomous systems.',
  fidelity: FIDELITY.EXPERIMENTAL,
  fidelityNote:
    'A deterministic discrete-time software-in-the-loop harness at 50 Hz: seven sensor message generators with latency and jitter, nine fault types, and a reference supervisor as the system under test. It checks how a supervisor reacts to missing, late or invalid messages. The vehicle is a kinematic point on a polyline and the sensor payloads are not physical. 135 project tests; no validation report.',
  engine: { name: 'integra', version: 'published build', runtime: 'Python on Pyodide 0.29 (WebAssembly)' },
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
    'initialize: starts the engine and signs in with the simulator\'s published Systems Engineer demo account (in-tab demo data only).',
    'configure/validate: reads the scenario definition from the engine and reports whether it exists and what it will test.',
    'pause/resume/stop/step: the engine computes a scenario to the end in one call (about 0.1 s).',
    'reset: clears the recorded result; the engine keeps its own run history for the scenario.',
    'getState/getTelemetry: served from the recorded result.',
    'exportResults: the engine\'s expectations, summary and status for the run.'
  ],
  frame: { frame: 'local x-y (scenario world)' },
  view: { x: 'x', y: 'y', z: 'speed', ref: { x: 'gnss_x', y: 'gnss_y', z: 'speed', label: 'GNSS messages' }, charts: ['degraded', 'faults', 'gnss_err'] },
  templates: [
    { name: 'Lidar dropout', description: 'Lidar unavailable for 4 s; the supervisor should detect it within 500 ms, enter minimal risk and recover.', overrides: { scenario: 1 } },
    { name: 'GNSS multipath', description: 'Degraded GNSS; compare the GNSS track with the true ego track.', overrides: { scenario: 7 } },
    { name: 'Supervisor restart', description: 'The supervisor process restarts mid-run.', overrides: { scenario: 8 } }
  ],
  channels: [
    { id: 'x', label: 'Ego x', unit: 'm', group: 'position', digits: 1, source: 'state' },
    { id: 'y', label: 'Ego y', unit: 'm', group: 'position', digits: 1, source: 'state' },
    { id: 'speed', label: 'Ego speed (from the track)', unit: 'm/s', group: 'velocity', digits: 2, source: 'derived' },
    { id: 'gnss_x', label: 'GNSS x', unit: 'm', group: 'navigation', digits: 2, source: 'sensor' },
    { id: 'gnss_y', label: 'GNSS y', unit: 'm', group: 'navigation', digits: 2, source: 'sensor' },
    { id: 'gnss_err', label: 'GNSS error against the ego track', unit: 'm', group: 'navigation', digits: 2, source: 'derived' },
    { id: 'faults', label: 'Injected faults active', unit: 'count', group: 'system', digits: 0, source: 'state' },
    { id: 'degraded', label: 'Supervisor outside NOMINAL', unit: 'count', group: 'system', digits: 0, source: 'state' },
    { id: 'diagnostics', label: 'Diagnostics raised so far', unit: 'count', group: 'system', digits: 0, source: 'state' }
  ],
  parameters: [
    { path: 'scenario', label: 'Scenario', type: 'enum', options: SCENARIOS.map(([value, label]) => ({ value, label: `SC-${String(value).padStart(3, '0')} · ${label}` })), default: 1, group: 'mission' }
  ],
  assumptions: [
    'The vehicle follows a polyline at up to cruise speed with 2 m/s² acceleration; it is a kinematic point.',
    'The system under test is INTEGRA\'s reference supervisor, a demo, not production software.',
    'Ego speed and GNSS error are computed by the adapter from the recorded tracks (GNSS error pairs each ego sample with the nearest GNSS message within 0.3 s).',
    'The scenario runs exactly as the demo database defines it, including its duration, seed, faults and expectations.'
  ],
  limitations: [
    'Not a physics model: IMU payloads are noise around gravity regardless of motion, heading jumps at corners, and the camera payload is constant.',
    'A scenario with no expectations reports "passed" (audit finding).',
    'An untargeted communication-interruption fault drops nothing in generated scenarios (audit finding).',
    'A NaN-injection fault on GNSS produces a result the engine cannot return as JSON (audit finding); the shipped NaN scenario targets radar and is not affected.',
    'Scenarios cannot be edited from the platform; use the INTEGRA interface.',
    'The engine\'s data are in memory in this tab and are separate from an INTEGRA tab you may have open.'
  ]
};

const hhmm = (t) => `${t.toFixed(2)} s`;

/** Pure conversion of one engine run result into samples and events. */
export function mapResult(r) {
  const ego = (r.trajectory && r.trajectory.ego) || [];
  const gnss = (r.trajectory && r.trajectory.gnss) || [];
  const tl = r.timeline || {};
  const states = tl.states || [];
  const diags = tl.diagnostics || [];
  const faults = tl.faults || [];
  const samples = [];
  let g = 0;
  for (let i = 0; i < ego.length; i += 1) {
    const t = i * EGO_DT;
    while (g + 1 < gnss.length && Math.abs(gnss[g + 1][0] - t) <= Math.abs(gnss[g][0] - t)) g += 1;
    const near = gnss.length && Math.abs(gnss[g][0] - t) <= 0.3 ? gnss[g] : null;
    let state = null;
    for (const s of states) if (s[0] <= t) state = s[1];
    samples.push({
      t,
      values: {
        x: ego[i][0],
        y: ego[i][1],
        speed: i > 0 ? Math.hypot(ego[i][0] - ego[i - 1][0], ego[i][1] - ego[i - 1][1]) / EGO_DT : 0,
        gnss_x: near ? near[1] : null,
        gnss_y: near ? near[2] : null,
        gnss_err: near && Number.isFinite(near[1]) && Number.isFinite(near[2]) ? Math.hypot(near[1] - ego[i][0], near[2] - ego[i][1]) : null,
        faults: faults.filter((f) => f.start_s <= t && t < f.end_s).length,
        degraded: state === null || state === 'NOMINAL' || state === 'INIT' ? 0 : 1,
        diagnostics: diags.filter((d) => d.t <= t && d.level !== 'OK').length
      }
    });
  }
  const events = [];
  for (const f of faults) {
    events.push({ t: f.start_s, severity: 'warn', code: 'FAULT_INJECTED', message: `Fault injected: ${f.type}${f.target ? ' on ' + f.target : ''} until ${hhmm(f.end_s)}` });
    events.push({ t: f.end_s, severity: 'info', code: 'FAULT_CLEARED', message: `Fault removed: ${f.type}${f.target ? ' on ' + f.target : ''}` });
  }
  for (let i = 1; i < states.length; i += 1) events.push({ t: states[i][0], severity: states[i][1] === 'NOMINAL' ? 'info' : 'warn', code: 'STATE', message: `Supervisor ${states[i - 1][1]} → ${states[i][1]}` });
  for (const d of diags) events.push({ t: d.t, severity: d.level === 'ERROR' ? 'critical' : d.level === 'WARN' || d.level === 'WARNING' ? 'warn' : 'info', code: 'DIAGNOSTIC', message: d.message });
  const end = samples.length ? samples[samples.length - 1].t : 0;
  for (const e of r.expectations || []) events.push({ t: end, severity: e.passed ? 'info' : 'critical', code: e.passed ? 'EXPECTATION_MET' : 'EXPECTATION_FAILED', message: `${e.type}: ${e.detail || (e.passed ? 'met' : 'not met')}` });
  events.push({ t: end, severity: r.status === 'passed' ? 'info' : 'critical', code: 'RESULT', message: `Scenario ${r.status}` + (r.error ? `: ${r.error}` : '') });
  events.sort((a, b) => a.t - b.t);
  return { samples, events };
}

export class IntegraModule extends SimulationModule {
  constructor(context = {}) {
    super(descriptor);
    this.base = (context.projectsBase || '/projects') + '/integra/engine/';
    this.origin = context.origin || (globalThis.location ? globalThis.location.origin : '');
    this.onStatus = context.onStatus || null;
    this.WorkerCtor = context.WorkerCtor;
    this.client = null;
    this.result = null;
    this.scenario = null;
    this.configError = null;
  }

  async _initialize() {
    const base = this.origin + this.base; // the worker fetches its bundle from an absolute base
    const secret = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');
    const { worker, ready } = startWorker(this.base + 'worker.js', { onStatus: this.onStatus, WorkerCtor: this.WorkerCtor, initMessage: { type: 'init', base, secret } });
    this.worker = worker;
    const info = (await ready).info || {};
    if (info.version) descriptor.engine.version = String(info.version);
    this.client = new BinaryRequestClient(worker);
    const login = await this.client.request('POST', API + '/auth/login', DEMO_ACCOUNT);
    this.client.headers.authorization = 'Bearer ' + login.data.token; // kept in memory only
    if (this.onStatus) this.onStatus('');
  }

  async _configure(c) {
    this.result = null;
    this.scenario = null;
    this.configError = null;
    try {
      this.scenario = (await this.client.request('GET', `${API}/scenarios/${c.scenario}`)).data;
    } catch (e) {
      this.configError = e.message;
    }
  }

  async _validate() {
    if (this.configError) return [{ level: 'error', path: 'scenario', message: 'The engine could not load this scenario: ' + this.configError }];
    const s = this.scenario;
    const issues = [];
    if (!s.expectations || s.expectations.length === 0) issues.push({ level: 'warning', path: 'scenario', message: 'This scenario defines no expectations, so the engine will report "passed" whatever happens.' });
    if ((s.faults || []).some((f) => f.type === 'invalid_messages' && f.mode === 'nan' && /gnss/i.test(f.sensor || ''))) issues.push({ level: 'warning', path: 'scenario', message: 'This scenario injects NaN into GNSS; the engine is known to fail to return such a result.' });
    return issues;
  }

  async _start() {
    const id = this.config.scenario;
    // deferred so start() returns with the lifecycle "running" before the result arrives
    this.pendingRun = this.client.request('POST', `${API}/scenarios/${id}/run`, {}).then(
      (res) => {
        if (this.config.scenario !== id || this.lifecycle !== 'running') return;
        this.result = res.data;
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
    const r = this.result;
    if (!r) return this.scenario ? { phase: this.scenario.name } : {};
    const tl = r.timeline || {};
    const last = (tl.states || []).slice(-1)[0];
    return {
      mode: last ? last[1] : null,
      phase: `scenario ${r.status}`,
      path: ((r.trajectory && r.trajectory.route) || []).map((p) => [p[0], p[1], 0]),
      vehicles: [{ id: 'ego', kind: 'vehicle', position: [0, 0, 0] }, ...((r.trajectory && r.trajectory.objects) || []).map((o) => ({ id: 'object ' + o.id, kind: 'object', position: [o.x, o.y, 0] }))]
    };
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
    return { run_id: r.id, scenario: r.scenario_snapshot ? { ref: r.scenario_snapshot.ref, name: r.scenario_snapshot.name, seed: r.scenario_snapshot.seed, duration_s: r.scenario_snapshot.duration_s } : null, adapter: r.adapter, system_under_test: r.sut, status: r.status, expectations: r.expectations, summary: r.summary, wall_time_s: r.wall_time_s };
  }

  async _dispose() {
    if (this.worker) this.worker.terminate();
    this.worker = null;
  }
}
