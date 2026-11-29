// Adapter: SkyTherm (engine `skytherm`, Python + FastAPI on Pyodide 0.29, worker at
// /projects/skytherm/engine/worker.js). Protocol: HTTP-shaped req/res through the real ASGI app, plus
// {type:"live", rid, progress?, frames?, done?} while a run executes.
//
// This is a BATCH engine: POST /api/runs starts a run that computes to the end inside the worker and
// cannot be paused, stepped or cancelled. Frames stream out as they are computed (much faster than
// real time), and the platform then replays the recording. Engine frame is NED (n, e, height up),
// angles in degrees.

import { SimulationModule, SUPPORT, FIDELITY } from '../../core/contract.js';
import { startWorker, RequestClient } from '../transport.js';

const { NATIVE, EMULATED, UNSUPPORTED } = SUPPORT;

const SCENARIOS = [
  ['milestone', 'M1 · Thermal discovery and circling', 480],
  ['A_conventional_glide', 'A · Conventional gliding', 900],
  ['B_thermal_discovery', 'B · Thermal discovery', 420],
  ['C_thermal_drift', 'C · Thermal drift', 480],
  ['D_multiple_thermals', 'D · Multiple thermals', 900],
  ['E_weak_turbulent', 'E · Weak and turbulent conditions', 600],
  ['G_powered_recovery', 'G · Powered recovery', 1500],
  ['H_sensor_failure', 'H · Sensor failures', 520],
  ['I_energy_reserve', 'I · Energy reserve and recovery', 1500],
  ['J_windy_hotspots', 'J · Windy hotspots near the geofence', 900],
  ['R_ridge_lift', 'Ridge (terrain) lift', 420]
];

export const descriptor = {
  id: 'skytherm',
  name: 'SkyTherm',
  domain: 'Flight dynamics · Soaring autonomy',
  summary: 'An autonomous glider that finds thermals and climbs on rising air instead of its battery.',
  fidelity: FIDELITY.ENGINEERING,
  fidelityNote:
    'Rigid-body 6-DOF with 13 states integrated by RK4 at 20 ms; handbook aerodynamics (Helmbold lift slope, parabolic polar, flat-plate post-stall blend); an atmosphere with drifting thermals, shear and gusts. The project publishes 17 of 17 validation checks, all against analytical results or its own synthetic truth. No measured aircraft or flight data.',
  engine: { name: 'skytherm', version: 'published build', runtime: 'Python on Pyodide 0.29 (WebAssembly)' },
  support: {
    initialize: NATIVE,
    configure: EMULATED,
    validate: EMULATED,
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
    'configure/validate: the engine validates the scenario overrides when the run is created; the platform enforces ranges first and an engine rejection is reported as a failed start with the engine message.',
    'pause/resume/stop/step: the engine computes a run to the end in one call and cannot be interrupted. Use the timeline to replay the recording after it finishes.',
    'reset: while a run is computing, reset abandons its results; the engine still finishes that computation before it will start the next run.',
    'Speed: runs compute as fast as the browser allows, so there is no speed control during the run.',
    'Recording: the browser engine streams only every second frame while it computes, so the platform records the run from the engine\'s complete result when it finishes. Charts fill in at that moment; progress is shown meanwhile.',
    'getState/getTelemetry: served from the most recent frame received.',
    'exportResults: the engine\'s own run summary and metadata.'
  ],
  frame: { frame: 'NED origin, shown as east-north-up' },
  view: { x: 'east', y: 'north', z: 'alt', charts: ['alt', 'netto', 'updraft'] },
  templates: [
    { name: 'Thermal discovery and circling', description: 'The project\'s milestone flight: find a drifting thermal, centre it and climb without the motor.', overrides: {} },
    { name: 'Conventional glide', description: 'No thermalling, for comparison of altitude and energy against the milestone flight.', overrides: { scenario: 'A_conventional_glide', duration: 480 } },
    { name: 'Thermal drift in 5 m/s wind', description: 'The thermal drifts with a 5 m/s wind; watch the climb and the estimated wind.', overrides: { scenario: 'C_thermal_drift', override_env: true, wind_speed: 5 } }
  ],
  channels: [
    { id: 'east', label: 'East', unit: 'm', group: 'position', digits: 1, source: 'state' },
    { id: 'north', label: 'North', unit: 'm', group: 'position', digits: 1, source: 'state' },
    { id: 'alt', label: 'Height', unit: 'm', group: 'position', digits: 1, min: 20, source: 'state' },
    { id: 'airspeed', label: 'Airspeed', unit: 'm/s', group: 'velocity', digits: 2, source: 'state' },
    { id: 'gs', label: 'Ground speed', unit: 'm/s', group: 'velocity', digits: 2, source: 'state' },
    { id: 'vs', label: 'Vertical speed', unit: 'm/s', group: 'velocity', digits: 2, source: 'state' },
    { id: 'heading', label: 'Heading', unit: 'deg', group: 'attitude', digits: 0, source: 'state' },
    { id: 'roll', label: 'Roll', unit: 'deg', group: 'attitude', digits: 1, source: 'state' },
    { id: 'pitch', label: 'Pitch', unit: 'deg', group: 'attitude', digits: 1, source: 'state' },
    { id: 'alpha', label: 'Angle of attack', unit: 'deg', group: 'attitude', digits: 1, source: 'state' },
    { id: 'throttle', label: 'Throttle', unit: '%', group: 'propulsion', digits: 0, source: 'state' },
    { id: 'p_elec', label: 'Electrical power', unit: 'W', group: 'power', digits: 1, source: 'state' },
    { id: 'voltage', label: 'Battery voltage', unit: 'V', group: 'power', digits: 2, source: 'state' },
    { id: 'current', label: 'Battery current', unit: 'A', group: 'power', digits: 2, source: 'state' },
    { id: 'soc', label: 'Battery state of charge', unit: '%', group: 'power', digits: 2, min: 15, source: 'state' },
    { id: 'energy', label: 'Battery energy used', unit: 'Wh', group: 'power', digits: 3, source: 'state' },
    { id: 'netto', label: 'Estimated air-mass climb (netto)', unit: 'm/s', group: 'navigation', digits: 2, source: 'estimate' },
    { id: 'updraft', label: 'True updraft at the aircraft', unit: 'm/s', group: 'environment', digits: 2, source: 'state' },
    { id: 'wind_est', label: 'Estimated wind speed', unit: 'm/s', group: 'navigation', digits: 2, source: 'estimate' },
    { id: 'wind_true', label: 'True wind speed', unit: 'm/s', group: 'environment', digits: 2, source: 'state' },
    { id: 'e_spec', label: 'Specific total energy', unit: 'J/kg', group: 'mission', digits: 0, source: 'state' },
    { id: 'gs_over_sink', label: 'Ground speed ÷ sink rate (engine field "ld")', unit: '1', group: 'mission', digits: 1, source: 'derived' }
  ],
  parameters: [
    { path: 'scenario', label: 'Scenario', type: 'enum', options: SCENARIOS.map(([value, label]) => ({ value, label })), default: 'milestone', group: 'mission' },
    { path: 'duration', label: 'Run duration', type: 'number', unit: 's', min: 20, max: 1500, step: 10, default: 480, group: 'simulation', help: 'The scenarios were designed for 420 to 1500 s; the templates set a suitable value.' },
    { path: 'log_rate', label: 'Telemetry rate', type: 'number', unit: 'Hz', min: 1, max: 10, step: 1, default: 5, group: 'simulation' },
    { path: 'seed', label: 'Random seed', type: 'integer', unit: 'count', min: 0, max: 1000000, default: 1, group: 'simulation' },
    { path: 'compare_baselines', label: 'Also compute the engine\'s comparison baselines (slower)', type: 'boolean', default: false, group: 'simulation' },
    { path: 'override_env', label: 'Override the scenario\'s wind and turbulence', type: 'boolean', default: false, group: 'environment' },
    { path: 'wind_speed', label: 'Wind speed', type: 'number', unit: 'm/s', min: 0, max: 12, step: 0.5, default: 3, group: 'environment', help: 'Used only when the override is on.' },
    { path: 'wind_from', label: 'Wind from', type: 'number', unit: 'deg', min: 0, max: 360, step: 10, default: 270, group: 'environment' },
    { path: 'turbulence', label: 'Turbulence 1σ', type: 'number', unit: 'm/s', min: 0, max: 3, step: 0.1, default: 0.3, group: 'environment' }
  ],
  assumptions: [
    'Aircraft, thermals, sensors and autonomy settings come from the engine\'s scenario preset; only duration, seed, telemetry rate and (optionally) wind and turbulence are overridden.',
    'Position, attitude and "true" channels are simulation truth; netto and estimated wind come from the on-board estimators.',
    'Wind is held constant over each 20 ms integration step.'
  ],
  limitations: [
    'Batch engine: a run cannot be paused, stepped or cancelled once started.',
    'The engine field called "ld" is ground speed divided by sink rate (wind-affected and capped at 99), not lift-to-drag ratio (audit finding); it is labelled accordingly here.',
    'Handbook aerodynamics with no low-Reynolds-number effects; thermal centring succeeds in about 83 % of the project\'s own trials.',
    'The dynamic-soaring scenario (F) is an optimiser, not a flight, and is not offered here.',
    'A hard geofence breach ends the mission in the engine, so motor energy is not comparable between runs that breach and runs that do not.'
  ]
};

/** Pure mapping from one engine frame to platform channel values. */
export function mapFrame(f) {
  const pct = (v) => (v === null || v === undefined ? null : v * 100);
  const mag = (w) => (Array.isArray(w) ? Math.hypot(w[0], w[1]) : null);
  return {
    east: f.e,
    north: f.n,
    alt: f.h,
    airspeed: f.va,
    gs: f.vg,
    vs: f.vz,
    heading: f.yaw,
    roll: f.roll,
    pitch: f.pitch,
    alpha: f.alpha,
    throttle: pct(f.thr),
    p_elec: f.p_elec,
    voltage: f.v_batt,
    current: f.i_batt,
    soc: pct(f.soc),
    energy: f.e_batt_wh,
    netto: f.netto_est,
    updraft: f.updraft_true,
    wind_est: mag(f.wind_est),
    wind_true: mag(f.wind_true),
    e_spec: f.es_true,
    gs_over_sink: f.ld
  };
}

/** The POST /api/runs body for a platform config. */
export function buildRun(c) {
  const overrides = { duration_s: c.duration, seed: c.seed, log_rate_hz: c.log_rate };
  // the engine field is a list of baseline names: an empty list switches them off, and leaving it
  // out keeps whatever the scenario preset defines
  if (!c.compare_baselines) overrides.compare_baselines = [];
  if (c.override_env) overrides.atmosphere = { wind_speed_ms: c.wind_speed, wind_from_deg: c.wind_from, turbulence_sigma_ms: c.turbulence };
  return { scenario_id: c.scenario, overrides, label: 'Simulation platform' };
}

export class SkyThermModule extends SimulationModule {
  constructor(context = {}) {
    super(descriptor);
    this.base = (context.projectsBase || '/projects') + '/skytherm/';
    this.onStatus = context.onStatus || null;
    this.WorkerCtor = context.WorkerCtor;
    this.client = null;
    this._clear();
  }

  _clear() {
    this.rid = null; // the run whose frames are being recorded; null abandons a computing run
    this.frame = null;
    this.lastT = -1;
    this.mode = null;
    this.result = null;
  }

  async _initialize() {
    const { worker, ready } = startWorker(this.base + 'engine/worker.js', { onStatus: this.onStatus, WorkerCtor: this.WorkerCtor });
    this.worker = worker;
    await ready;
    this.client = new RequestClient(worker);
    this.client.onStream = (m) => this._onLive(m);
    this.client.onError = (e) => {
      if (this.rid) {
        this.rid = null;
        this._fail(e).catch(() => {});
      }
    };
  }

  async _configure() {
    this._clear();
  }

  async _validate(c) {
    const issues = [];
    const preset = SCENARIOS.find((s) => s[0] === c.scenario);
    if (preset && c.duration < preset[2]) issues.push({ level: 'warning', path: 'duration', message: `This scenario was designed for ${preset[2]} s; a shorter run may end before its events happen.` });
    if (c.compare_baselines) issues.push({ level: 'warning', path: 'compare_baselines', message: 'Comparison baselines are extra flights computed by the engine after the main one; the run takes several times longer and they are not shown in the workspace.' });
    return issues;
  }

  async _start() {
    const r = await this.client.request('POST', '/api/runs', buildRun(this.config));
    this.rid = r.id;
    this.configHash = r.config_hash;
  }

  async _reset() {
    this._clear();
  }

  _onLive(m) {
    if (m.type !== 'live' || !this.rid || m.rid !== this.rid) return;
    // The browser engine streams only every second frame while it computes. Those frames drive the
    // progress display; the recording itself is taken from the engine's full result in _finish.
    const frames = m.frames || [];
    if (frames.length) this.frame = frames[frames.length - 1];
    if (Number.isFinite(m.progress)) this._emit({ type: 'progress', fraction: m.progress });
    if (m.done) this._finish(this.rid);
  }

  async _finish(rid) {
    try {
      const run = await this.client.request('GET', `/api/runs/${rid}`);
      if (this.rid !== rid) return; // abandoned by reset
      if (run && run.status === 'failed') throw new Error('The engine reports the run failed' + (run.error ? ': ' + run.error : ''));
      const res = await this.client.request('GET', `/api/runs/${rid}/result`);
      if (this.rid !== rid) return;
      this.result = { summary: res.summary || null, meta: res.meta || null };
      for (const f of Array.isArray(res.frames) ? res.frames : []) {
        if (!(f.t > this.lastT)) continue;
        this.lastT = f.t;
        this.frame = f;
        this.emitSample(f.t, mapFrame(f));
        if (f.mode !== this.mode) {
          if (this.mode !== null) this.emitEvent(f.t, /RECOVERY|FAILSAFE|EMERG/i.test(f.mode) ? 'warn' : 'info', 'MODE', `Flight mode ${this.mode} → ${f.mode}`);
          this.mode = f.mode;
        }
      }
      const text = (e) => e.msg || e.message || e.text || e.detail || e.kind || e.type || JSON.stringify(e);
      for (const [list, sev] of [[res.envelope_events, 'warn'], [res.health_events, 'warn'], [res.events, 'info']]) {
        for (const e of (Array.isArray(list) ? list : []).slice(0, 200)) {
          if (!e || !Number.isFinite(e.t)) continue;
          this.emitEvent(e.t, /crash|breach|fail|terminat/i.test(text(e)) ? 'critical' : sev, String(e.kind || e.type || 'EVENT').toUpperCase(), text(e));
        }
      }
      if (res.meta && res.meta.model_versions && res.meta.model_versions.skytherm) descriptor.engine.version = res.meta.model_versions.skytherm;
      this.rid = null;
      this.complete();
    } catch (e) {
      if (this.rid === rid) {
        this.rid = null;
        this._fail(e).catch(() => {});
      }
    }
  }

  async _getState() {
    const f = this.frame;
    if (!f) return {};
    return {
      pose: { frame: 'ENU', position: [f.e, f.n, f.h], attitude_deg: { roll: f.roll, pitch: f.pitch, heading: f.yaw }, quaternion: f.q },
      mode: f.mode,
      phase: this.rid ? 'computing' : 'finished',
      commanded: f.cmd || null
    };
  }

  async _getTelemetry() {
    return this.frame ? { t: this.frame.t, ...mapFrame(this.frame) } : null;
  }

  async _exportResults() {
    return this.result ? { config_hash: this.configHash, ...this.result } : null;
  }

  async _dispose() {
    if (this.worker) this.worker.terminate();
    this.worker = null;
  }
}
