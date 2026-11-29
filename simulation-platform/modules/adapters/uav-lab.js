// Adapter: Autonomous UAV Lab (engine `uav_lab`, Python on Pyodide 314, MODULE worker at
// /projects/uav-lab/sim-worker.mjs). Protocol: RPC {id, op: init|create|command|call, args} ->
// {id, result|error}, plus pushed {type:"frame", frame:<JSON string>} at 10 Hz of simulated time and
// {type:"status", text, progress}. World frame is local x, y, up (metres); quaternions are
// scalar-first; the body frame is forward-left-up, so the engine's +pitch is nose-down.

import { SimulationModule, SUPPORT, FIDELITY } from '../../core/contract.js';
import { safeParse, eulerFromQuat, DEG } from '../transport.js';

const { NATIVE, EMULATED } = SUPPORT;

const SCENARIOS = [
  ['known_landmarks', '1. Known landmarks only'],
  ['unknown_landmarks', '2. Unknown landmarks only'],
  ['mixed_landmarks', '3. Mixed known and unknown landmarks'],
  ['unknown_environment', '4. Completely unknown environment'],
  ['noisy_imu', '5. Noisy IMU'],
  ['noisy_lidar', '6. Noisy LiDAR'],
  ['camera_feature_loss', '7. Camera feature loss'],
  ['gnss_unavailable', '8. GNSS unavailable'],
  ['landmark_occlusion', '9. Landmark occlusion'],
  ['loop_closure', '10. Loop closure'],
  ['dynamic_obstacles', '11. Dynamic obstacles'],
  ['exploration', '12. Autonomous exploration'],
  ['flatness_tracking', '13. Differential-flatness trajectory tracking'],
  ['lqr_disturbance', '14. LQR tracking under disturbances'],
  ['sensor_recovery', '15. Localisation recovery after sensor degradation']
];

const STEP_S = 0.1; // one engine telemetry frame

export const descriptor = {
  id: 'uav-lab',
  name: 'Autonomous UAV Lab',
  domain: 'SLAM · Planning · Control',
  summary: 'A single quadrotor with ESKF-SLAM, voxel mapping, A*/RRT* planning, minimum-snap trajectories and LQR control.',
  fidelity: FIDELITY.EXPERIMENTAL,
  fidelityNote:
    'The vehicle is a rigid body integrated with RK4 at 400 Hz with first-order motor lag and no rotor-speed or ESC model. The SLAM and autonomy stack is a research implementation: the project reports 12 of 15 scenarios passing on a single seed, and lists known estimator-consistency debt. 52 project tests; no comparison with flight data.',
  engine: { name: 'uav_lab', version: 'published build', runtime: 'Python on Pyodide 314 (WebAssembly, module worker)' },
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
    getState: EMULATED,
    getTelemetry: EMULATED,
    exportResults: NATIVE
  },
  supportNotes: [
    'validate: the engine validates when the session is created (configure); validate() reports that result.',
    'stop: the engine has pause but no stop; the adapter pauses the session and marks the run stopped.',
    'step: one step advances 0.1 s of simulated time (one telemetry frame, 40 physics steps).',
    'getState/getTelemetry: served from the most recent 10 Hz frame.',
    'Non-finite values: the engine serialises frames without a NaN guard, so a frame holding NaN is not valid JSON. The adapter counts such frames, raises a critical event and records a gap instead of failing.'
  ],
  frame: { frame: 'local x-y-up' },
  view: { x: 'x', y: 'y', z: 'z', ref: { x: 'est_x', y: 'est_y', z: 'est_z', label: 'On-board estimate' }, charts: ['pos_err', 'landmarks', 'track_err'] },
  templates: [
    { name: 'Known landmarks', description: 'Database landmarks only; the filter recognises them and corrects its pose. Baseline for estimation error.', overrides: { scenario: 'known_landmarks' } },
    { name: 'Unknown environment', description: 'Dense obstacles, no database, no GNSS: map, landmarks and path are built online.', overrides: { scenario: 'unknown_environment' } },
    { name: 'Noisy IMU', description: 'IMU white noise ×5 with the filter left untuned, to compare position error against the baseline.', overrides: { scenario: 'noisy_imu' } }
  ],
  channels: [
    { id: 'x', label: 'Position x', unit: 'm', group: 'position', digits: 2, source: 'state' },
    { id: 'y', label: 'Position y', unit: 'm', group: 'position', digits: 2, source: 'state' },
    { id: 'z', label: 'Height', unit: 'm', group: 'position', digits: 2, source: 'state' },
    { id: 'est_x', label: 'Estimated x', unit: 'm', group: 'position', digits: 2, source: 'estimate' },
    { id: 'est_y', label: 'Estimated y', unit: 'm', group: 'position', digits: 2, source: 'estimate' },
    { id: 'est_z', label: 'Estimated height', unit: 'm', group: 'position', digits: 2, source: 'estimate' },
    { id: 'speed', label: 'Speed', unit: 'm/s', group: 'velocity', digits: 2, source: 'state' },
    { id: 'vz', label: 'Vertical speed', unit: 'm/s', group: 'velocity', digits: 2, source: 'state' },
    { id: 'roll', label: 'Roll', unit: 'deg', group: 'attitude', digits: 1, source: 'state' },
    { id: 'pitch', label: 'Pitch', unit: 'deg', group: 'attitude', digits: 1, source: 'state' },
    { id: 'yaw', label: 'Yaw (from +x, anticlockwise)', unit: 'deg', group: 'attitude', digits: 1, source: 'state' },
    { id: 'soc', label: 'Battery state of charge', unit: '%', group: 'power', digits: 2, min: 15, source: 'state' },
    { id: 'thrust', label: 'Total thrust', unit: 'N', group: 'propulsion', digits: 2, source: 'state' },
    { id: 'pos_err', label: 'Position error (est − truth)', unit: 'm', group: 'navigation', digits: 3, source: 'derived' },
    { id: 'att_sigma', label: 'Attitude 1σ (largest axis)', unit: 'deg', group: 'navigation', digits: 2, source: 'estimate' },
    { id: 'landmarks', label: 'Landmarks in the map', unit: 'count', group: 'navigation', digits: 0, source: 'estimate' },
    { id: 'matched', label: 'Features matched this frame', unit: 'count', group: 'navigation', digits: 0, source: 'sensor' },
    { id: 'track_err', label: 'Trajectory tracking error (ref − truth)', unit: 'm', group: 'mission', digits: 3, source: 'derived' },
    { id: 'wind', label: 'Wind speed', unit: 'm/s', group: 'environment', digits: 1, source: 'state' }
  ],
  parameters: [
    { path: 'scenario', label: 'Scenario', type: 'enum', options: SCENARIOS.map(([value, label]) => ({ value, label })), default: 'known_landmarks', group: 'mission' },
    { path: 'seed', label: 'Random seed', type: 'integer', unit: 'count', min: 0, max: 1000000, default: 1, group: 'simulation' },
    { path: 'rate', label: 'Simulation speed', type: 'number', unit: '1', min: 0.1, max: 20, step: 0.1, default: 1, group: 'simulation', help: 'Requested multiple of real time; WebAssembly may run slower.' }
  ],
  assumptions: [
    'Rigid quadrotor with first-order motor lag, linear plus quadratic drag and Ornstein-Uhlenbeck gusts; the ground is a kinematic clamp.',
    'The visual front end is synthetic (features come with identities) and sensors are perfectly calibrated.',
    'Position and attitude channels are simulation truth; "estimated" channels are the on-board ESKF.',
    'The LQR controller is linearised about hover.'
  ],
  limitations: [
    'Experimental: 12 of 15 scenarios pass the project\'s own criteria, on one seed.',
    'The controller\'s thrust limit reads true battery state (a truth side channel the project lists as debt).',
    'Filter consistency statistics are known to be unreliable (the project\'s own finding), so the 1σ channel is not evidence of accuracy.',
    'Frames are serialised without a NaN guard in the engine (audit finding); the adapter turns such frames into gaps and events.',
    'Sensor, vehicle, planner and controller settings are fixed by the scenario here; use the UAV Lab interface to change them.',
    'The world has no geographic reference: x and y are local axes.'
  ]
};

/** Pure mapping from one engine frame to platform channel values. */
export function mapFrame(f) {
  const tr = f.truth || {};
  const es = f.est || {};
  const p = tr.p || [];
  const v = tr.v || [];
  const e = tr.q ? eulerFromQuat(tr.q) : null;
  const d3 = (a, b) => (a && b && a.length === 3 && b.length === 3 ? Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) : null);
  const ep = es.p || [];
  return {
    x: p[0],
    y: p[1],
    z: p[2],
    est_x: ep[0],
    est_y: ep[1],
    est_z: ep[2],
    speed: v.length === 3 ? Math.hypot(v[0], v[1], v[2]) : null,
    vz: v[2],
    roll: e ? e.roll * DEG : null,
    pitch: e ? -e.pitch * DEG : null, // forward-left-up body: engine +pitch is nose-down
    yaw: e ? e.yaw * DEG : null,
    soc: typeof f.battery === 'number' ? f.battery * 100 : null,
    thrust: Array.isArray(f.motors) ? f.motors.reduce((s, x) => s + x, 0) : null,
    pos_err: d3(es.p, tr.p),
    att_sigma: Array.isArray(es.sigma_att_deg) ? Math.max(...es.sigma_att_deg) : null,
    landmarks: f.ekf ? f.ekf.n_landmarks : null,
    matched: f.ekf ? f.ekf.matched : null,
    track_err: f.ref ? d3(f.ref.p, tr.p) : null,
    wind: Array.isArray(f.wind) ? Math.hypot(f.wind[0], f.wind[1], f.wind[2] || 0) : null
  };
}

export class UavLabModule extends SimulationModule {
  constructor(context = {}) {
    super(descriptor);
    this.base = (context.projectsBase || '/projects') + '/uav-lab/';
    this.onStatus = context.onStatus || null;
    this.WorkerCtor = context.WorkerCtor || globalThis.Worker;
    this.worker = null;
    this.pending = new Map();
    this.nextId = 1;
    this.created = false;
    this._clear();
  }

  _clear() {
    this.frame = null;
    this.lastT = -1;
    this.lastState = null;
    this.listening = false;
    this.badFrames = 0;
    this.createError = null;
    this.crashed = false;
  }

  rpc(op, args) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, op, args });
    });
  }

  /** An engine command; the engine reports refusals as {ok:false,error}. */
  async command(cmd) {
    const r = await this.rpc('command', cmd);
    if (r && r.ok === false) throw new Error(r.error || 'The engine refused the command');
    return r;
  }

  async _initialize() {
    if (!this.WorkerCtor) throw new Error('Web Workers are not available in this environment');
    this.worker = new this.WorkerCtor(this.base + 'sim-worker.mjs', { type: 'module' }); // Pyodide 314 needs a module worker
    this.worker.addEventListener('message', (ev) => this._onMessage(ev.data));
    this.worker.addEventListener('error', (e) => {
      const err = new Error('The simulation engine could not be loaded: ' + (e.message || 'sim-worker.mjs'));
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
    });
    await this.rpc('init', { base: this.base });
    if (this.onStatus) this.onStatus('');
  }

  async _configure(c) {
    this._clear();
    this.created = false;
    try {
      const r = await this.rpc('create', { scenario: c.scenario, config: { sim: { seed: c.seed } } });
      this.scene = r.scene || null;
      this.created = true;
      if (c.rate !== 1) await this.command({ cmd: 'speed', value: c.rate });
    } catch (e) {
      this.createError = e.message;
    }
  }

  async _validate() {
    return this.createError ? [{ level: 'error', path: 'scenario', message: 'The engine rejected this configuration: ' + this.createError }] : [];
  }

  async _start() {
    this.listening = true;
    await this.command({ cmd: 'start' });
  }
  async _pause() {
    await this.command({ cmd: 'pause' });
  }
  async _resume() {
    await this.command({ cmd: 'start' });
  }
  async _stop() {
    await this.command({ cmd: 'pause' });
    this.listening = false;
  }
  async _reset() {
    const was = this.created;
    this._clear();
    if (was) await this.command({ cmd: 'reset' });
  }
  async _step(n) {
    this.listening = true;
    for (let i = 0; i < n; i += 1) {
      await this.command({ cmd: 'step', seconds: STEP_S }); // the worker posts the new frame before it answers
      if (this.frame && this.frame.finished) return true;
    }
    return false;
  }
  setSpeed(x) {
    if (this.created) this.command({ cmd: 'speed', value: x }).catch(() => {});
  }

  _onMessage(m) {
    if (!m) return;
    if (m.id !== undefined) {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.error !== undefined) p.reject(new Error(m.error));
      else p.resolve(m.result);
    } else if (m.type === 'status') {
      if (this.onStatus) this.onStatus(m.text === 'Ready' ? '' : m.text || '');
    } else if (m.type === 'frame' && this.listening) {
      const f = safeParse(m.frame);
      if (!f) {
        // not valid JSON: the engine wrote NaN or Infinity into the frame
        this.badFrames += 1;
        if (this.badFrames === 1) this.emitEvent(this.simTime, 'critical', 'INVALID_FRAME', 'The engine sent a frame that is not valid JSON (it contains a non-finite number). Such frames are recorded as gaps; the count is in the run summary.');
        return;
      }
      this._frame(f);
    }
  }

  _frame(f) {
    this.frame = f;
    if (f.t > this.lastT) {
      this.lastT = f.t;
      this.emitSample(f.t, mapFrame(f));
    }
    if (f.state !== this.lastState) {
      if (this.lastState !== null) this.emitEvent(f.t, /FAIL|EMERG|LOST|ABORT/i.test(f.state) ? 'warn' : 'info', 'STATE', `${this.lastState} → ${f.state}`);
      this.lastState = f.state;
    }
    for (const e of Array.isArray(f.events) ? f.events : []) {
      const text = typeof e === 'string' ? e : e.msg || e.message || e.text || e.kind || JSON.stringify(e);
      this.emitEvent(Number.isFinite(e && e.t) ? e.t : f.t, /crash|fail|lost|diverg/i.test(text) ? 'critical' : /replan|degrad|reject|recover|warn/i.test(text) ? 'warn' : 'info', String((e && e.kind) || 'EVENT').toUpperCase(), text);
    }
    if (f.crashed && !this.crashed) {
      this.crashed = true;
      this.emitEvent(f.t, 'critical', 'CRASH', 'The engine reports a crash.');
    }
    if (f.finished && this.listening) {
      this.listening = false;
      this.complete();
    }
  }

  async _getState() {
    const f = this.frame;
    if (!f) return {};
    return {
      pose: { frame: 'local x-y-up', position: f.truth.p, velocity: f.truth.v, quaternion: f.truth.q },
      mode: f.state,
      phase: f.planner ? `${f.planner.algorithm}, ${f.planner.waypoints} waypoints` : null,
      goal: Array.isArray(f.goal) ? f.goal : null,
      engineStatus: { running: f.running, finished: f.finished, crashed: f.crashed, speed: f.speed, seq: f.seq }
    };
  }

  async _getTelemetry() {
    return this.frame ? { t: this.frame.t, ...mapFrame(this.frame) } : null;
  }

  async _exportResults() {
    if (!this.created) return null;
    const s = await this.rpc('call', { name: 'summary' });
    if (!s) return null;
    const out = { invalid_frames: this.badFrames };
    for (const [k, v] of Object.entries(s)) if (!['landmarks_detail', 'events', 'landmarks'].includes(k) && JSON.stringify(v === undefined ? null : v).length < 3000) out[k] = v;
    return out;
  }

  async _dispose() {
    if (this.worker) this.worker.terminate();
    this.worker = null;
    for (const p of this.pending.values()) p.reject(new Error('The session was closed'));
    this.pending.clear();
  }
}
