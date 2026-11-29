// Adapter: Perching UAV (engine `perch_uav`, Python on Pyodide 0.26.4, classic worker at
// /projects/perching-uav/sim-worker.js). Protocol: {cmd: catalog|run|pause|resume|step|speed|stop},
// replies are JSON strings typed world / frame / transition / event / perf / result / end / error.
// The worker boots on its first message. World frame is local x, y, up (metres); body frame is
// forward-left-up, so nose-up pitch is asin(R[2][0]).

import { SimulationModule, SUPPORT, FIDELITY } from '../../core/contract.js';
import { safeParse, DEG } from '../transport.js';

const { NATIVE, EMULATED } = SUPPORT;

const SCENARIOS = [
  ['S1', 'Horizontal steel deck'],
  ['S2', 'Vertical steel wall (tank shell)'],
  ['S3', '20° inclined steel roof panel'],
  ['S4', 'Horizontal steel pipe, claw module'],
  ['S5', 'Only unsuitable surfaces'],
  ['S6', 'Failed attachment and recovery to a second panel'],
  ['S7', 'Long-duration monitoring (12 h) on a deck'],
  ['S8', 'Detachment with a moving obstacle in the corridor'],
  ['S9', 'Motor degradation found before take-off'],
  ['S10', 'Release mechanism fault: stays attached and reports'],
  ['S11', 'Under a steel beam flange (ceiling)'],
  ['S12', '15° glass canopy, electro-adhesive pad']
];

export const descriptor = {
  id: 'perching-uav',
  name: 'Perching UAV',
  domain: 'Flight dynamics · Autonomy',
  summary: 'A quadrotor that finds a surface, attaches with magnets, electro-adhesion or a claw, powers down and works as a sensor station.',
  fidelity: FIDELITY.ENGINEERING,
  fidelityNote:
    '6-DOF rigid body with semi-implicit Euler at 2 ms and contact sub-stepping; ESC, motor, propeller and equivalent-circuit battery models; attachment modelled as a breakable spring. 85 project tests cover dynamics, mechanism, numerics and Pyodide equivalence. Every parameter is assumed rather than measured, and there is no comparison with flight or bench data.',
  engine: { name: 'perch_uav', version: 'published build', runtime: 'Python on Pyodide 0.26.4 (WebAssembly)' },
  support: {
    initialize: NATIVE,
    configure: EMULATED,
    validate: EMULATED,
    start: NATIVE,
    pause: NATIVE,
    resume: NATIVE,
    stop: NATIVE,
    reset: EMULATED,
    step: NATIVE,
    getState: EMULATED,
    getTelemetry: EMULATED,
    exportResults: NATIVE
  },
  supportNotes: [
    'configure/validate: the engine checks a request only when a run is created; the platform enforces the same ranges first, and an engine rejection at start is reported as a failed run with the engine message.',
    'step: one step advances 0.5 s of simulated time (the engine worker\'s fixed step size).',
    'reset: the engine has no reset; the adapter stops the run and builds a new one with the same request on the next start.',
    'getState/getTelemetry: served from the most recent 20 Hz frame.',
    'exportResults: the engine result message, available once a run has ended or been stopped.'
  ],
  frame: { frame: 'local x-y-up' },
  view: { x: 'x', y: 'y', z: 'z', charts: ['z', 'power', 'util'] },
  templates: [
    { name: 'Deck perch, calm', description: 'Perch on a horizontal steel deck with the switchable magnet pad. Baseline.', overrides: { scenario: 'S1' } },
    { name: 'Wall perch in 8 m/s wind', description: 'Perch on a vertical tank shell with an 8 m/s wind and 1.5 m/s turbulence, to see holding-force utilisation rise.', overrides: { scenario: 'S2', override_env: true, wind_speed: 8, turbulence: 1.5 } },
    { name: 'Hidden corrosion, recover', description: 'First attachment fails its verification; the aircraft recovers to a second panel.', overrides: { scenario: 'S6' } },
    { name: 'Pipe perch with the claw', description: 'Grip a horizontal steel pipe with the bar claw instead of the magnet pad.', overrides: { scenario: 'S4' } }
  ],
  channels: [
    { id: 'x', label: 'Position x', unit: 'm', group: 'position', digits: 2, source: 'state' },
    { id: 'y', label: 'Position y', unit: 'm', group: 'position', digits: 2, source: 'state' },
    { id: 'z', label: 'Height', unit: 'm', group: 'position', digits: 2, source: 'state' },
    { id: 'speed', label: 'Speed', unit: 'm/s', group: 'velocity', digits: 2, source: 'state' },
    { id: 'vz', label: 'Vertical speed', unit: 'm/s', group: 'velocity', digits: 2, source: 'state' },
    { id: 'roll', label: 'Roll', unit: 'deg', group: 'attitude', digits: 1, source: 'state' },
    { id: 'pitch', label: 'Pitch', unit: 'deg', group: 'attitude', digits: 1, source: 'state' },
    { id: 'yaw', label: 'Yaw (from +x, anticlockwise)', unit: 'deg', group: 'attitude', digits: 1, source: 'state' },
    { id: 'soc', label: 'Battery state of charge', unit: '%', group: 'power', digits: 2, min: 15, source: 'state' },
    { id: 'voltage', label: 'Battery voltage', unit: 'V', group: 'power', digits: 2, source: 'state' },
    { id: 'current', label: 'Battery current', unit: 'A', group: 'power', digits: 2, source: 'state' },
    { id: 'power', label: 'Electrical power', unit: 'W', group: 'power', digits: 1, source: 'state' },
    { id: 'energy', label: 'Energy used', unit: 'Wh', group: 'power', digits: 3, source: 'state' },
    { id: 'batt_temp', label: 'Battery temperature', unit: 'degC', group: 'power', digits: 1, max: 60, source: 'state' },
    { id: 'thrust', label: 'Total thrust', unit: 'N', group: 'propulsion', digits: 2, source: 'state' },
    { id: 'rpm', label: 'Mean rotor speed', unit: 'rpm', group: 'propulsion', digits: 0, source: 'state' },
    { id: 'motor_temp', label: 'Hottest motor winding', unit: 'degC', group: 'propulsion', digits: 1, source: 'state' },
    { id: 'nav_err', label: 'Navigation error (est − truth)', unit: 'm', group: 'navigation', digits: 3, source: 'derived' },
    { id: 'util', label: 'Attachment utilisation', unit: '1', group: 'mission', digits: 3, max: 1, source: 'state' },
    { id: 'pad_load', label: 'Pad load', unit: 'N', group: 'mission', digits: 1, source: 'sensor' },
    { id: 'wind', label: 'Wind speed', unit: 'm/s', group: 'environment', digits: 1, source: 'state' }
  ],
  parameters: [
    { path: 'scenario', label: 'Scenario', type: 'enum', options: SCENARIOS.map(([value, label]) => ({ value, label: `${value} · ${label}` })), default: 'S1', group: 'mission' },
    { path: 'module', label: 'Attachment module', type: 'enum', options: [{ value: 'default', label: 'As the scenario defines' }, { value: 'epm', label: 'Switchable magnet pad' }, { value: 'ea', label: 'Electro-adhesive pad' }, { value: 'claw', label: 'Bar claw' }], default: 'default', group: 'components' },
    { path: 'position_source', label: 'Position source', type: 'enum', options: [{ value: 'default', label: 'As the scenario defines' }, { value: 'rtk', label: 'RTK GNSS' }, { value: 'gnss', label: 'Standard GNSS' }, { value: 'vio', label: 'Visual-inertial odometry' }], default: 'default', group: 'sensors' },
    { path: 'override_env', label: 'Override the scenario\'s wind and lighting', type: 'boolean', default: false, group: 'environment' },
    { path: 'wind_speed', label: 'Wind speed', type: 'number', unit: 'm/s', min: 0, max: 20, step: 0.5, default: 3, group: 'environment', help: 'Used only when the override is on.' },
    { path: 'wind_dir_deg', label: 'Wind direction (from +x, anticlockwise)', type: 'number', unit: 'deg', min: 0, max: 360, step: 5, default: 0, group: 'environment' },
    { path: 'turbulence', label: 'Turbulence 1σ', type: 'number', unit: 'm/s', min: 0, max: 4, step: 0.1, default: 0.5, group: 'environment' },
    { path: 'illumination', label: 'Illumination', type: 'number', unit: '1', min: 0, max: 1, step: 0.05, default: 1, group: 'environment' },
    { path: 'seed', label: 'Random seed', type: 'integer', unit: 'count', min: 0, max: 1000000, default: 0, group: 'simulation' },
    { path: 'physics_dt', label: 'Physics time step', type: 'enum', options: [{ value: 0.002, label: '2 ms' }, { value: 0.001, label: '1 ms' }, { value: 0.0005, label: '0.5 ms' }], default: 0.002, group: 'simulation' },
    { path: 'rate', label: 'Simulation speed', type: 'number', unit: '1', min: 0.25, max: 16, step: 0.25, default: 1, group: 'simulation', help: 'Requested multiple of real time; WebAssembly runs at about 1× for this engine.' }
  ],
  assumptions: [
    'Rigid quadrotor; penalty contacts with stick-slip; the attachment is a spring that breaks when utilisation stays above 1 for 20 ms.',
    'Ground effect after Cheeseman-Bennett; the ceiling effect is an assumed analogue.',
    'During long perches the engine switches to a 1 s quasi-static mode.',
    'Position and attitude channels are simulation truth; the navigation error channel compares them with the on-board estimate.'
  ],
  limitations: [
    'All vehicle, mechanism and surface parameters are assumed, not measured.',
    'The holding safety factor varies by about 9 % with the physics time step (documented by the project).',
    'Surface material labels in perception come from ground-truth point ids, not from a modelled classifier (audit finding).',
    'Mechanism switch energy is drawn as a one-step power pulse (audit finding, small effect).',
    'The browser engine runs at about 1× real time, so high speed requests are not met.',
    'The world has no geographic reference: x and y are local axes, not east and north.',
    'Scenarios S11 and S12 and the electro-adhesive pad need engine 0.3.0; the adapter checks the published build and refuses them when it is older.'
  ]
};

/** Pure mapping from one engine frame to platform channel values. */
export function mapFrame(f) {
  const tr = f.truth;
  const R = tr.R;
  const sum = (a) => a.reduce((s, v) => s + v, 0);
  const m = f.motors || {};
  const b = f.battery || {};
  const w = f.wind && f.wind.truth;
  const est = f.est && f.est.p;
  return {
    x: tr.p[0],
    y: tr.p[1],
    z: tr.p[2],
    speed: Math.hypot(tr.v[0], tr.v[1], tr.v[2]),
    vz: tr.v[2],
    roll: Math.atan2(R[2][1], R[2][2]) * DEG,
    pitch: Math.asin(Math.max(-1, Math.min(1, R[2][0]))) * DEG,
    yaw: Math.atan2(R[1][0], R[0][0]) * DEG,
    soc: b.soc === undefined || b.soc === null ? null : b.soc * 100,
    voltage: b.voltage,
    current: b.current,
    power: b.power,
    energy: b.energy_wh,
    batt_temp: b.temp_c,
    thrust: m.thrust ? sum(m.thrust) : null,
    rpm: m.rpm && m.rpm.length ? sum(m.rpm) / m.rpm.length : null,
    motor_temp: m.temp_c && m.temp_c.length ? Math.max(...m.temp_c) : null,
    nav_err: est ? Math.hypot(est[0] - tr.p[0], est[1] - tr.p[1], est[2] - tr.p[2]) : null,
    util: f.mechanism ? f.mechanism.utilisation : null,
    pad_load: f.pad ? f.pad.load_n : null,
    wind: w ? Math.hypot(w[0], w[1], w[2] || 0) : null
  };
}

/** The request the engine expects, from a platform config. */
export function buildRequest(c) {
  const req = { scenario: c.scenario, seed: c.seed, physics_dt: c.physics_dt, speed: c.rate };
  if (c.module !== 'default') req.module = c.module;
  if (c.position_source !== 'default') req.position_source = c.position_source;
  if (c.override_env) Object.assign(req, { wind_speed: c.wind_speed, wind_dir_deg: c.wind_dir_deg, turbulence: c.turbulence, illumination: c.illumination });
  return req;
}

export class PerchingModule extends SimulationModule {
  constructor(context = {}) {
    super(descriptor);
    this.base = (context.projectsBase || '/projects') + '/perching-uav';
    this.onStatus = context.onStatus || null;
    this.WorkerCtor = context.WorkerCtor || globalThis.Worker;
    this.worker = null;
    this.waiters = [];
    this._clear();
  }

  _clear() {
    this.active = false;
    this.frame = null;
    this.world = null;
    this.result = null;
    this.lastT = -1;
    this.rt = undefined;
  }

  /** Resolve when a message of `type` arrives; reject on an engine error or timeout. */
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

  async _initialize() {
    if (!this.WorkerCtor) throw new Error('Web Workers are not available in this environment');
    this.worker = new this.WorkerCtor(this.base + '/sim-worker.js');
    this.worker.addEventListener('message', (ev) => this._onMessage(ev.data));
    this.worker.addEventListener('error', (e) => this._settle(null, null, new Error('The simulation engine could not be loaded: ' + (e.message || 'sim-worker.js'))));
    const ready = this._wait('catalog', 180000);
    this.worker.postMessage({ cmd: 'catalog', base: this.base }); // the worker boots Pyodide on its first message
    this.catalog = await ready;
  }

  /** Stop the engine run, if any, and wait for its "end" so no late message can reach the next run. */
  async _halt() {
    if (this.active) {
      const ended = this._wait('end', 10000);
      this.worker.postMessage({ cmd: 'stop' });
      await ended;
    }
    this._clear();
  }

  async _configure() {
    await this._halt();
  }

  async _validate(c) {
    const issues = [];
    // the published engine build decides which scenarios exist (S11 and S12 arrived in engine 0.3.0)
    const known = Array.isArray(this.catalog) ? this.catalog.map((s) => s.id) : null;
    if (known && !known.includes(c.scenario)) issues.push({ level: 'error', path: 'scenario', message: `Scenario ${c.scenario} is not in the published engine build (it offers ${known.join(', ')}).` });
    if (known && c.module === 'ea' && !known.includes('S12')) issues.push({ level: 'error', path: 'module', message: 'The electro-adhesive pad is not in the published engine build.' });
    if (c.scenario === 'S7') issues.push({ level: 'warning', path: 'scenario', message: 'S7 monitors for 12 simulated hours; the engine covers the perch in quasi-static 1 s steps, but the run is still long.' });
    if (c.physics_dt !== 0.002) issues.push({ level: 'warning', path: 'physics_dt', message: 'Smaller time steps run proportionally slower in the browser.' });
    if (!c.override_env && (c.wind_speed !== 3 || c.turbulence !== 0.5 || c.illumination !== 1 || c.wind_dir_deg !== 0)) issues.push({ level: 'warning', path: 'override_env', message: 'Wind and lighting values are ignored until the override is switched on.' });
    return issues;
  }

  _run(startPaused) {
    this.active = true;
    this.worker.postMessage({ cmd: 'run', base: this.base, req: { ...buildRequest(this.config), start_paused: startPaused } });
  }

  async _start() {
    this._run(false);
  }
  async _pause() {
    this.worker.postMessage({ cmd: 'pause' });
  }
  async _resume() {
    this.worker.postMessage({ cmd: 'resume' });
  }
  async _stop() {
    const ended = this._wait('end', 10000);
    this.worker.postMessage({ cmd: 'stop' });
    await ended;
  }
  async _reset() {
    await this._halt();
  }
  async _step(n) {
    if (!this.active) {
      const built = this._wait('perf', 30000);
      this._run(true);
      await built;
    }
    for (let i = 0; i < n; i += 1) {
      if (!this.active) return true;
      const done = this._wait('perf', 60000); // the worker posts perf after the frames of each step
      this.worker.postMessage({ cmd: 'step' });
      await done;
    }
    return !this.active;
  }
  setSpeed(x) {
    if (this.worker && this.active) this.worker.postMessage({ cmd: 'speed', value: x });
  }

  _onMessage(raw) {
    const m = typeof raw === 'string' ? safeParse(raw) : raw;
    if (!m) return;
    switch (m.type) {
      case 'status':
        if (this.onStatus) this.onStatus(m.text === 'ready' ? '' : m.text || '');
        break;
      case 'catalog':
        this._settle('catalog', m.data);
        break;
      case 'world':
        this.world = m;
        if (m.manifest) descriptor.engine.version = m.manifest.engine_version || descriptor.engine.version;
        break;
      case 'frame':
        if (!this.active || !(m.t > this.lastT)) break;
        this.lastT = m.t;
        this.frame = m;
        this.emitSample(m.t, mapFrame(m));
        if (m.crashed && !this.crashed) {
          this.crashed = true;
          this.emitEvent(m.t, 'critical', 'CRASH', 'The engine reports a crash.');
        }
        break;
      case 'transition':
        if (this.active) this.emitEvent(m.t, /FAIL|ABORT|EMERG|RECOVER/i.test(m.dst) ? 'warn' : 'info', 'STATE', `${m.src} → ${m.dst}` + (m.why ? ` (${m.why})` : ''));
        break;
      case 'event':
        if (this.active) this.emitEvent(m.t, /fail|fault|crash|lost|abort/i.test(m.kind + ' ' + m.msg) ? 'critical' : /warn|veto|block|degrad|retry|satur|overtemp/i.test(m.kind + ' ' + m.msg) ? 'warn' : 'info', String(m.kind || 'EVENT').toUpperCase(), String(m.msg || m.kind));
        break;
      case 'perf':
        if (Number.isFinite(m.rtf)) this.rt = m.rtf;
        this._settle('perf', m);
        break;
      case 'result':
        this.result = m.result;
        break;
      case 'error':
        this.engineError = m.error;
        break;
      case 'end': {
        const wasActive = this.active;
        this.active = false;
        if (m.status === 'error') {
          const err = new Error(this.engineError || 'The engine stopped with an error');
          this._settle(null, null, err);
          if (wasActive) this._fail(err).catch(() => {});
        } else {
          this._settle('end', m);
          this._settle('perf', { ended: true });
          if (m.status === 'done' && wasActive) this.complete();
        }
        break;
      }
      default:
    }
  }

  async _getState() {
    const f = this.frame;
    if (!f) return {};
    return {
      pose: { frame: 'local x-y-up', position: f.truth.p, velocity: f.truth.v, rotation: f.truth.R },
      mode: f.state,
      phase: f.mechanism ? `${f.mechanism.module} ${f.mechanism.state}` : null,
      realTimeFactor: this.rt === undefined ? null : this.rt,
      path: this.world && this.world.mission ? [this.world.mission.home, ...this.world.mission.search] : null,
      goal: f.target ? f.target.point : null
    };
  }

  async _getTelemetry() {
    return this.frame ? { t: this.frame.t, ...mapFrame(this.frame) } : null;
  }

  async _exportResults() {
    if (!this.result) return null;
    const { manifest, stop_status: stopStatus, ...rest } = this.result;
    // keep the summary compact: scalars and small objects only, never per-step series
    const compact = {};
    for (const [k, v] of Object.entries(rest)) if (JSON.stringify(v === undefined ? null : v).length < 2000) compact[k] = v;
    return { run_id: manifest ? manifest.run_id : null, engine_version: manifest ? manifest.engine_version : null, stop_status: stopStatus, ...compact };
  }

  async _dispose() {
    if (this.worker) this.worker.terminate();
    this.worker = null;
    this._settle(null, null, new Error('The session was closed'));
  }
}
