// Adapter: HolyHornet Flapper (engine `hhflapper`, Python + FastAPI on Pyodide 0.29, worker at
// /projects/flapper/engine/worker.js). The live digital-twin link is the engine's WebSocket endpoint
// /api/live, carried over postMessage as ws_open / ws_send / ws_close and {type:"ws"} events.
// Engine frame is NED (north, east, alt up reported directly), angles in degrees, 100 Hz rows.

import { SimulationModule, SUPPORT, FIDELITY } from '../../core/contract.js';
import { startWorker, safeParse } from '../transport.js';

const { NATIVE, EMULATED, UNSUPPORTED } = SUPPORT;

export const descriptor = {
  id: 'flapper',
  name: 'Flapper',
  domain: 'Flight dynamics · Aeroelasticity',
  summary: 'A bird-inspired flapping-wing drone: mechanism, aeroelastic wings, 6-DOF flight, drive train and control.',
  fidelity: FIDELITY.ENGINEERING,
  fidelityNote:
    'Rigid body with stroke, bending and twist modes and Wagner unsteady-lift states per strip, integrated with RK4 at 2 ms under a 100 Hz controller. The project publishes 58 of 58 validation checks, including Wagner lift against Theodorsen-Garrick; those are analytical checks. There are no hardware or flight data, and the model is experimental in post-stall and fault regimes.',
  engine: { name: 'hhflapper', version: 'published build', runtime: 'Python on Pyodide 0.29 (WebAssembly)' },
  support: {
    initialize: NATIVE,
    configure: EMULATED,
    validate: EMULATED,
    start: NATIVE,
    pause: NATIVE,
    resume: NATIVE,
    stop: NATIVE,
    reset: EMULATED,
    step: UNSUPPORTED,
    getState: EMULATED,
    getTelemetry: EMULATED,
    exportResults: EMULATED
  },
  supportNotes: [
    'configure/validate: the engine validates the request when a run starts (pydantic); the platform enforces ranges first and an engine rejection is reported as a failed start with the engine message.',
    'start: the engine trims the aircraft before flying. The baseline condition uses a precomputed trim; other initial conditions are trimmed live, which can take a minute or more in the browser.',
    'step: the live link has no step message (Simulation.step exists in Python only).',
    'reset: the engine has no reset; the adapter stops the run and starts a new one with the same request.',
    'End of run: the live link flies for up to 600 s; the adapter stops it at the configured duration, or earlier if the engine terminates the flight.',
    'getState/getTelemetry: served from the most recent 100 Hz row.',
    'exportResults: trim summary from the start message and the engine assessment when the engine terminates the flight.'
  ],
  frame: { frame: 'NED origin, shown as east-north-up' },
  view: { x: 'east', y: 'north', z: 'alt', charts: ['alt', 'airspeed', 'p_elec'] },
  templates: [
    { name: 'Baseline cruise', description: 'Trimmed level flight at 40 m and 12 m/s in still air, using the precomputed trim.', overrides: {} },
    { name: 'Cruise in turbulence', description: 'Same flight with 1.5 m/s Gauss-Markov turbulence, to see altitude and power excursions.', overrides: { turbulence: 1.5 } },
    { name: 'Climb to 60 m', description: 'Altitude hold commanded 20 m above the start height.', overrides: { altitude_cmd: 60, duration: 40 } }
  ],
  channels: [
    { id: 'east', label: 'East', unit: 'm', group: 'position', digits: 1, source: 'state' },
    { id: 'north', label: 'North', unit: 'm', group: 'position', digits: 1, source: 'state' },
    { id: 'alt', label: 'Altitude', unit: 'm', group: 'position', digits: 2, min: 2, source: 'state' },
    { id: 'alt_cmd', label: 'Commanded altitude', unit: 'm', group: 'position', digits: 1, source: 'state' },
    { id: 'airspeed', label: 'Airspeed', unit: 'm/s', group: 'velocity', digits: 2, source: 'state' },
    { id: 'vs', label: 'Vertical speed', unit: 'm/s', group: 'velocity', digits: 2, source: 'state' },
    { id: 'heading', label: 'Heading', unit: 'deg', group: 'attitude', digits: 0, source: 'state' },
    { id: 'roll', label: 'Roll', unit: 'deg', group: 'attitude', digits: 1, source: 'state' },
    { id: 'pitch', label: 'Pitch', unit: 'deg', group: 'attitude', digits: 1, source: 'state' },
    { id: 'alpha', label: 'Angle of attack', unit: 'deg', group: 'attitude', digits: 1, source: 'state' },
    { id: 'freq', label: 'Flapping frequency', unit: 'Hz', group: 'propulsion', digits: 2, source: 'state' },
    { id: 'stroke', label: 'Left wing stroke angle', unit: 'deg', group: 'propulsion', digits: 1, source: 'state' },
    { id: 'lift', label: 'Lift', unit: 'N', group: 'propulsion', digits: 2, source: 'state' },
    { id: 'thrust', label: 'Thrust', unit: 'N', group: 'propulsion', digits: 2, source: 'state' },
    { id: 'stall', label: 'Stalled wing fraction', unit: '%', group: 'propulsion', digits: 1, max: 50, source: 'state' },
    { id: 'rpm', label: 'Motor speed', unit: 'rpm', group: 'propulsion', digits: 0, source: 'state' },
    { id: 'p_mech', label: 'Mechanical power', unit: 'W', group: 'power', digits: 1, source: 'state' },
    { id: 'p_elec', label: 'Electrical power', unit: 'W', group: 'power', digits: 1, source: 'state' },
    { id: 'voltage', label: 'Battery voltage', unit: 'V', group: 'power', digits: 2, source: 'state' },
    { id: 'current', label: 'Battery current', unit: 'A', group: 'power', digits: 2, source: 'state' },
    { id: 'soc', label: 'Battery state of charge', unit: '%', group: 'power', digits: 2, min: 15, source: 'state' },
    { id: 'energy', label: 'Energy used', unit: 'Wh', group: 'power', digits: 3, source: 'state' }
  ],
  parameters: [
    { path: 'initial_altitude', label: 'Initial altitude', type: 'number', unit: 'm', min: 5, max: 500, step: 5, default: 40, group: 'flight' },
    { path: 'initial_airspeed', label: 'Initial airspeed', type: 'number', unit: 'm/s', min: 8, max: 20, step: 0.5, default: 12, group: 'flight', help: 'Anything other than 12 m/s is trimmed live before the flight starts.' },
    { path: 'initial_heading', label: 'Initial heading', type: 'number', unit: 'deg', min: 0, max: 360, step: 5, default: 0, group: 'flight' },
    { path: 'altitude_cmd', label: 'Commanded altitude', type: 'number', unit: 'm', min: 5, max: 500, step: 5, default: 40, group: 'mission' },
    { path: 'heading_cmd', label: 'Commanded heading', type: 'number', unit: 'deg', min: 0, max: 360, step: 5, default: 0, group: 'mission' },
    { path: 'estimator', label: 'State estimator used by the controller', type: 'enum', options: [{ value: 'truth', label: 'Simulation truth' }, { value: 'complementary', label: 'Complementary filter on modelled sensors' }], default: 'truth', group: 'sensors' },
    { path: 'wind_north', label: 'Wind towards north', type: 'number', unit: 'm/s', min: -15, max: 15, step: 0.5, default: 0, group: 'environment' },
    { path: 'wind_east', label: 'Wind towards east', type: 'number', unit: 'm/s', min: -15, max: 15, step: 0.5, default: 0, group: 'environment' },
    { path: 'turbulence', label: 'Turbulence 1σ', type: 'number', unit: 'm/s', min: 0, max: 5, step: 0.1, default: 0, group: 'environment' },
    { path: 'duration', label: 'Run duration', type: 'number', unit: 's', min: 5, max: 600, step: 5, default: 30, group: 'simulation' },
    { path: 'seed', label: 'Random seed', type: 'integer', unit: 'count', min: 0, max: 1000000, default: 1, group: 'simulation' },
    { path: 'rate', label: 'Simulation speed', type: 'number', unit: '1', min: 0.05, max: 4, step: 0.05, default: 1, group: 'simulation', help: 'Requested multiple of real time; the browser engine reaches about 0.7×.' }
  ],
  assumptions: [
    'The aircraft is the project\'s HF1-BASELINE configuration; design changes are made in the Flapper interface.',
    'Wings are strip-theory aeroelastic surfaces with two structural modes each and Wagner unsteady lift.',
    'The controller holds altitude, airspeed and heading; gains were tuned in simulation only.',
    'With the "truth" estimator the controller reads simulation truth, not modelled sensors.'
  ],
  limitations: [
    'No leading-edge vortex or dynamic stall; post-stall and fault behaviour is experimental.',
    'No hardware or flight data behind any parameter.',
    'Wing inertial reaction on the body omits the crank-acceleration term in the motor-crank drive (audit finding, small effect).',
    'Fault injection, waypoints and manual control of the live link are not exposed by this adapter.',
    'The browser engine runs slower than real time, and non-baseline conditions add a live trim before the flight.'
  ]
};

/** Pure mapping from one engine row (LIVE_KEYS) to platform channel values. */
export function mapRow(r) {
  const pct = (v) => (v === null || v === undefined ? null : v * 100);
  const f = [r.freq_left, r.freq_right].filter((x) => Number.isFinite(x));
  return {
    east: r.east,
    north: r.north,
    alt: r.alt,
    alt_cmd: r.cmd_alt,
    airspeed: r.airspeed,
    vs: r.vd === null || r.vd === undefined ? null : -r.vd, // engine reports velocity down
    heading: Number.isFinite(r.yaw_deg) ? ((r.yaw_deg % 360) + 360) % 360 : null,
    roll: r.roll_deg,
    pitch: r.pitch_deg,
    alpha: r.alpha_deg,
    freq: f.length ? f.reduce((a, b) => a + b, 0) / f.length : null,
    stroke: r.phi_left_deg,
    lift: r.lift,
    thrust: r.thrust,
    stall: pct(r.stall_frac),
    rpm: r.motor_rpm,
    p_mech: r.p_mech,
    p_elec: r.p_elec,
    voltage: r.battery_v,
    current: r.battery_i,
    soc: pct(r.soc),
    energy: r.energy_wh
  };
}

/** The live-link start message for a platform config. */
export function buildStart(c) {
  return {
    type: 'start',
    ref: {},
    simulation: {
      initial_altitude: c.initial_altitude,
      initial_airspeed: c.initial_airspeed,
      initial_heading_deg: c.initial_heading,
      seed: c.seed,
      controller: { altitude_cmd: c.altitude_cmd, heading_cmd_deg: c.heading_cmd, estimator: c.estimator },
      environment: { wind_north: c.wind_north, wind_east: c.wind_east, turbulence_sigma: c.turbulence, seed: c.seed }
    }
  };
}

let sidCounter = 0;

export class FlapperModule extends SimulationModule {
  constructor(context = {}) {
    super(descriptor);
    this.base = (context.projectsBase || '/projects') + '/flapper/';
    this.onStatus = context.onStatus || null;
    this.WorkerCtor = context.WorkerCtor;
    this.worker = null;
    this.sid = null;
    this.waiters = [];
    this._clear();
  }

  _clear() {
    this.active = false;
    this.row = null;
    this.lastT = -1;
    this.started = null;
    this.assessment = null;
    this.rt = undefined;
  }

  _wait(type, ms) {
    return new Promise((resolve, reject) => {
      const w = { type, resolve, reject };
      w.timer = setTimeout(() => {
        this.waiters = this.waiters.filter((x) => x !== w);
        reject(new Error(`The simulation engine did not answer (${type}) within ${ms / 1000} s`));
      }, ms);
      this.waiters.push(w);
    });
  }

  _settle(type, value, error) {
    const hit = this.waiters.filter((w) => error || w.type === type);
    this.waiters = this.waiters.filter((w) => !hit.includes(w));
    for (const w of hit) {
      clearTimeout(w.timer);
      if (error) w.reject(error);
      else w.resolve(value);
    }
  }

  _send(msg) {
    this.worker.postMessage({ type: 'ws_send', sid: this.sid, data: JSON.stringify(msg) });
  }

  async _initialize() {
    const { worker, ready } = startWorker(this.base + 'engine/worker.js', { onStatus: this.onStatus, WorkerCtor: this.WorkerCtor });
    this.worker = worker;
    const info = (await ready).info || {};
    if (info.model_version) descriptor.engine.version = String(info.model_version);
    worker.addEventListener('message', (ev) => this._onMessage(ev.data));
    this.sid = 'hh-platform-' + ++sidCounter;
    const open = this._wait('open', 30000);
    worker.postMessage({ type: 'ws_open', sid: this.sid, path: '/api/live' });
    await open;
  }

  /** Stop the engine run, if any, and wait for its acknowledgement so no late rows reach the next run. */
  async _halt() {
    if (this.active) {
      const stopped = this._wait('stopped', 15000);
      this._send({ type: 'stop' });
      await stopped;
    }
    this._clear();
  }

  async _configure() {
    await this._halt();
  }

  async _validate(c) {
    const issues = [];
    if (c.initial_airspeed !== 12 || c.initial_altitude !== 40) issues.push({ level: 'warning', path: 'initial_airspeed', message: 'This is not the precomputed baseline condition, so the engine trims the aircraft live before flying. Expect a wait of a minute or more.' });
    if (Math.hypot(c.wind_north, c.wind_east) >= c.initial_airspeed) issues.push({ level: 'warning', path: 'wind_north', message: 'Wind speed is at or above the airspeed, so the aircraft may not make headway over the ground.' });
    if (Math.abs(c.altitude_cmd - c.initial_altitude) > 100) issues.push({ level: 'warning', path: 'altitude_cmd', message: 'The commanded altitude is more than 100 m from the start height; the climb may not finish within the run.' });
    return issues;
  }

  async _start() {
    const started = this._wait('started', 300000);
    this.active = true;
    this._send(buildStart(this.config));
    try {
      this.started = await started;
    } catch (e) {
      this.active = false;
      throw e;
    }
    if (this.started.model_version) descriptor.engine.version = String(this.started.model_version);
    if (this.config.rate !== 1) this._send({ type: 'scale', value: this.config.rate });
  }

  async _pause() {
    this._send({ type: 'pause' });
  }
  async _resume() {
    this._send({ type: 'resume' });
  }
  async _stop() {
    const stopped = this._wait('stopped', 15000);
    this._send({ type: 'stop' });
    await stopped;
    this.active = false;
  }
  async _reset() {
    await this._halt();
  }
  setSpeed(x) {
    if (this.active) this._send({ type: 'scale', value: Math.max(0.05, Math.min(4, x)) });
  }

  _onMessage(m) {
    if (!m) return;
    if (m.type === 'status' && this.onStatus) return void this.onStatus(m.text || '');
    if (m.type === 'error' && m.id === undefined) return void this._engineError(new Error(m.text));
    if (m.type !== 'ws' || m.sid !== this.sid) return;
    if (m.event === 'open') return void this._settle('open', true);
    if (m.event === 'close') return void this._engineError(new Error('The engine closed the live link'));
    const d = safeParse(m.data);
    if (!d) return;
    switch (d.type) {
      case 'status':
        if (this.onStatus) this.onStatus(d.msg || '');
        break;
      case 'started':
        if (this.onStatus) this.onStatus('');
        this._settle('started', d);
        break;
      case 'stopped':
        this._settle('stopped', d);
        break;
      case 'error':
        this._engineError(new Error(typeof d.msg === 'string' ? d.msg : JSON.stringify(d.msg)));
        break;
      case 'frames':
        this._frames(d);
        break;
      default:
    }
  }

  _engineError(err) {
    const waiting = this.waiters.length > 0;
    this._settle(null, null, err);
    if (!waiting && this.active) {
      this.active = false;
      this._fail(err).catch(() => {});
    }
  }

  _frames(d) {
    if (!this.active || this.started === null) return;
    if (Number.isFinite(d.realtime_capacity)) this.rt = Math.min(d.realtime_capacity, this.config.rate);
    const end = this.config.duration;
    for (const r of d.rows || []) {
      if (!(r.t > this.lastT) || r.t > end + 1e-9) continue;
      this.lastT = r.t;
      this.row = r;
      this.emitSample(r.t, mapRow(r));
    }
    const text = (x) => (typeof x === 'string' ? x : x.msg || x.message || x.text || x.kind || JSON.stringify(x));
    const at = (x) => (x && Number.isFinite(x.t) ? x.t : Number.isFinite(x && x.time) ? x.time : this.lastT);
    for (const w of d.warnings || []) this.emitEvent(at(w), 'warn', 'WARNING', text(w));
    for (const e of d.events || []) this.emitEvent(at(e), /fail|crash|ground|terminat|loss/i.test(text(e)) ? 'critical' : 'info', String((e && e.kind) || 'EVENT').toUpperCase(), text(e));
    if (d.terminated) {
      this.assessment = d.assessment || null;
      this.emitEvent(this.lastT, 'critical', 'TERMINATED', 'The engine terminated the flight: ' + (typeof d.terminated === 'string' ? d.terminated : 'see the engine assessment'));
      this.active = false;
      this.complete();
    } else if (this.lastT >= end - 1e-9) {
      this.active = false;
      this._send({ type: 'stop' }); // the acknowledgement is ignored: nothing waits for it
      this.complete();
    }
  }

  async _getState() {
    const r = this.row;
    if (!r) return {};
    return {
      pose: { frame: 'ENU', position: [r.east, r.north, r.alt], attitude_deg: { roll: r.roll_deg, pitch: r.pitch_deg, heading: r.yaw_deg }, quaternion: [r.qw, r.qx, r.qy, r.qz] },
      mode: r.mode,
      phase: Number.isFinite(r.freq_left) ? `flapping ${r.freq_left.toFixed(1)} Hz` : null,
      realTimeFactor: this.rt === undefined ? null : this.rt
    };
  }

  async _getTelemetry() {
    return this.row ? { t: this.row.t, ...mapRow(this.row) } : null;
  }

  async _exportResults() {
    if (!this.started) return null;
    return { source: 'live link start message' + (this.assessment ? ' and engine assessment' : ''), model_version: this.started.model_version, mass_kg: this.started.mass, trim: this.started.trim, assessment: this.assessment };
  }

  async _dispose() {
    if (this.worker) {
      if (this.sid) this.worker.postMessage({ type: 'ws_close', sid: this.sid });
      this.worker.terminate();
    }
    this.worker = null;
    this._settle(null, null, new Error('The session was closed'));
  }
}
