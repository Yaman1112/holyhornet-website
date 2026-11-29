// Adapter: Moving Ecosystem UAV (engine `mpuav`, Python on Pyodide, worker at
// /projects/moving-ecosystem/engine/worker.js). Protocol: init / start{scenario,params} / cmd / stop,
// frames at 20 Hz. Telemetry follows the first UAV of the scenario; positions are local ENU metres.

import { SimulationModule, SUPPORT, FIDELITY } from '../../core/contract.js';
import { startWorker, safeParse, eulerFromQuat, DEG } from '../transport.js';

const { NATIVE, EMULATED, UNSUPPORTED } = SUPPORT;

const SCENARIOS = [
  [1, 'Stationary launch'],
  [2, 'Moving launch'],
  [3, 'Moving vehicle recovery'],
  [4, 'Marine recovery'],
  [5, 'Speed-change recovery'],
  [6, 'Turn recovery'],
  [7, 'Rotational-motion recovery'],
  [8, 'GNSS denied'],
  [9, 'Communication interruption'],
  [10, 'Multi-drone, one platform'],
  [11, 'Multi-drone, multi-platform'],
  [12, 'Emergency platform loss']
];

export const descriptor = {
  id: 'moving-ecosystem',
  name: 'Moving Ecosystem UAV',
  domain: 'Flight dynamics · Autonomy',
  summary: 'Quadrotor launch, mission and recovery on moving trucks, vessels and robots.',
  fidelity: FIDELITY.ENGINEERING,
  fidelityNote:
    '6-DOF quaternion rigid body integrated with RK4 at 10 ms, momentum-theory power with Glauert inflow, EKF/UKF platform trackers. Dynamics are covered by the project unit tests; no parameter is identified from a real aircraft and there is no comparison with flight data.',
  engine: { name: 'mpuav', version: 'published build', runtime: 'Python on Pyodide 0.29 (WebAssembly)' },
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
    'configure/validate: the engine only rejects unknown keys; ranges are enforced by the platform before the engine is called.',
    'reset: the engine has no reset; the adapter stops the run and rebuilds the scenario with the same seed on the next start.',
    'step: the worker exposes no single-step command.',
    'getState/getTelemetry: served from the most recent 20 Hz frame.',
    'exportResults: the worker does not expose the engine summary; the adapter returns the metrics carried by the last frame.',
    'End of run: the live engine never ends on its own; the adapter completes the run at the configured duration or when every UAV is secured, landed or crashed.'
  ],
  frame: { frame: 'ENU' },
  view: { x: 'east', y: 'north', z: 'alt', charts: ['alt', 'pad_dist', 'power'] },
  templates: [
    { name: 'Truck recovery, light wind', description: 'Recover onto a truck at 12 m/s with the default wind. Baseline for comparisons.', overrides: { scenario: 3 } },
    { name: 'Truck recovery, strong crosswind', description: 'Same recovery with a 9 m/s crosswind and 2 m/s gusts, to compare landing accuracy and energy against the baseline.', overrides: { scenario: 3, wind_e: 0, wind_n: -9, 'params.gust': 2 } },
    { name: 'Marine recovery, sea state 5', description: 'Recover onto a vessel in sea state 5 using deck-motion prediction and a timed touchdown.', overrides: { scenario: 4, 'params.sea_state': 5, 'params.speed': 8 } },
    { name: 'GNSS-denied recovery', description: 'Recovery with GNSS denied; relative navigation relies on camera and UWB.', overrides: { scenario: 8 } }
  ],
  channels: [
    { id: 'east', label: 'East', unit: 'm', group: 'position', digits: 1, source: 'state' },
    { id: 'north', label: 'North', unit: 'm', group: 'position', digits: 1, source: 'state' },
    { id: 'alt', label: 'Altitude', unit: 'm', group: 'position', digits: 1, source: 'state' },
    { id: 'gs', label: 'Ground speed', unit: 'm/s', group: 'velocity', digits: 2, source: 'state' },
    { id: 'vs', label: 'Vertical speed', unit: 'm/s', group: 'velocity', digits: 2, source: 'state' },
    { id: 'heading', label: 'Heading', unit: 'deg', group: 'attitude', digits: 0, source: 'state' },
    { id: 'roll', label: 'Roll', unit: 'deg', group: 'attitude', digits: 1, source: 'state' },
    { id: 'pitch', label: 'Pitch', unit: 'deg', group: 'attitude', digits: 1, source: 'state' },
    { id: 'soc', label: 'Battery state of charge', unit: '%', group: 'power', digits: 1, min: 15, source: 'state' },
    { id: 'power', label: 'Electrical power', unit: 'W', group: 'power', digits: 0, source: 'state' },
    { id: 'energy', label: 'Energy used', unit: 'Wh', group: 'power', digits: 2, source: 'state' },
    { id: 'nav_err', label: 'Navigation error (est − truth)', unit: 'm', group: 'navigation', digits: 2, source: 'derived' },
    { id: 'pad_dist', label: 'Horizontal distance to pad', unit: 'm', group: 'mission', digits: 2, source: 'state' },
    { id: 'pad_std', label: 'Relative position 1σ', unit: 'm', group: 'navigation', digits: 3, source: 'estimate' },
    { id: 'link_age', label: 'Link age', unit: 's', group: 'system', digits: 2, max: 2, source: 'state' },
    { id: 'plat_speed', label: 'Platform speed', unit: 'm/s', group: 'mission', digits: 2, source: 'state' },
    { id: 'wind', label: 'Mean wind speed', unit: 'm/s', group: 'environment', digits: 1, source: 'state' }
  ],
  parameters: [
    { path: 'scenario', label: 'Scenario', type: 'enum', options: SCENARIOS.map(([value, label]) => ({ value, label: `${value}. ${label}` })), default: 3, group: 'mission' },
    { path: 'params.speed', label: 'Platform cruise speed', type: 'number', unit: 'm/s', min: 0, max: 25, step: 0.5, default: 12, group: 'mission' },
    { path: 'params.accel_change', label: 'Speed change (scenario 5)', type: 'number', unit: 'm/s', min: -10, max: 10, step: 0.5, default: 4, group: 'mission' },
    { path: 'params.turn_rate', label: 'Platform yaw rate (scenario 6)', type: 'number', unit: 'rad/s', min: -0.3, max: 0.3, step: 0.01, default: 0.06, group: 'mission' },
    { path: 'params.t_end', label: 'Run duration', type: 'number', unit: 's', min: 10, max: 1800, step: 10, default: 240, group: 'simulation' },
    { path: 'params.seed', label: 'Random seed', type: 'integer', unit: 'count', min: 0, max: 1000000, default: 0, group: 'simulation' },
    { path: 'rate', label: 'Simulation speed', type: 'number', unit: '1', min: 0.1, max: 20, step: 0.1, default: 1, group: 'simulation', help: 'Requested multiple of real time; WebAssembly may run slower.' },
    { path: 'wind_e', label: 'Mean wind, east', type: 'number', unit: 'm/s', min: -20, max: 20, step: 0.5, default: 3, group: 'environment' },
    { path: 'wind_n', label: 'Mean wind, north', type: 'number', unit: 'm/s', min: -20, max: 20, step: 0.5, default: -2, group: 'environment' },
    { path: 'params.gust', label: 'Gust 1σ', type: 'number', unit: 'm/s', min: 0, max: 6, step: 0.1, default: 1, group: 'environment' },
    { path: 'params.sea_state', label: 'Sea state', type: 'integer', unit: 'count', min: 0, max: 6, default: 3, group: 'environment' },
    { path: 'params.road_roughness', label: 'Road roughness (RMS body angle at rest)', type: 'number', unit: 'rad', min: 0, max: 0.05, step: 0.001, default: 0.005, group: 'environment' },
    { path: 'params.lighting', label: 'Lighting', type: 'number', unit: '1', min: 0.05, max: 1, step: 0.05, default: 1, group: 'environment' },
    { path: 'params.controller', label: 'Flight controller', type: 'enum', options: [{ value: 'pid', label: 'Cascaded PID' }, { value: 'lqr', label: 'LQR' }, { value: 'mpc', label: 'MPC' }], default: 'pid', group: 'aircraft', help: 'LQR and MPC load SciPy once (about 13 MB).' },
    { path: 'params.deck_timing', label: 'Deck-motion feed-forward and timed touchdown', type: 'boolean', default: true, group: 'aircraft' },
    { path: 'params.deck_gate', label: 'Touchdown gate', type: 'enum', options: [{ value: 'adaptive', label: 'Adaptive' }, { value: 'none', label: 'None (feed-forward only)' }], default: 'adaptive', group: 'aircraft' },
    { path: 'params.gnss', label: 'GNSS receiver', type: 'enum', options: [{ value: 'standard', label: 'Standard' }, { value: 'rtk', label: 'RTK' }], default: 'standard', group: 'sensors' },
    { path: 'params.camera_noise_scale', label: 'Camera noise scale', type: 'number', unit: '1', min: 0.1, max: 10, step: 0.1, default: 1, group: 'sensors' },
    { path: 'params.latency', label: 'Data-link latency', type: 'number', unit: 's', min: 0, max: 1, step: 0.01, default: 0.08, group: 'components' },
    { path: 'params.loss', label: 'Data-link packet loss', type: 'number', unit: '1', min: 0, max: 0.5, step: 0.01, default: 0.02, group: 'components' }
  ],
  assumptions: [
    'Rigid quadrotor with exact zero-order-hold motor lag and linear drag.',
    'Rotor power from momentum theory with Glauert inflow; descent power is clamped.',
    'Platform motion is prescribed (road roughness and sea-state spectra), not coupled to the UAV.',
    'Telemetry shows the first UAV of the scenario; multi-drone scenarios fly more aircraft than are plotted.'
  ],
  limitations: [
    'Simulation only: no parameter comes from a measured aircraft, and nothing here is flight-validated.',
    'No visual odometry or LiDAR; relative navigation uses modelled camera and UWB measurements.',
    'The engine collision counter only tests the first step inside 3 m, so it under-reports contacts (audit finding); UAV-to-UAV contact has no physical effect.',
    'Operator commands sent during a run are not recorded, so only runs without live commands are reproducible from seed.',
    'In the browser the engine may run slower than the requested speed.'
  ]
};

const DONE_MODES = new Set(['SECURED', 'CRASHED', 'LANDED_SITE', 'HARD_LANDING']);

/** Pure mapping from one engine frame to platform channel values (tested against recorded frames). */
export function mapFrame(fr) {
  const u = fr.uavs && fr.uavs[0];
  if (!u) return null;
  const e = eulerFromQuat(u.q);
  const gs = Math.hypot(u.v[0], u.v[1]);
  let heading = gs > 0.2 ? Math.atan2(u.v[0], u.v[1]) * DEG : 90 - e.yaw * DEG; // ENU yaw is counter-clockwise from east
  heading = ((heading % 360) + 360) % 360;
  const plat = fr.platforms && fr.platforms.find((p) => u.target && p.id === u.target[0]);
  const out = {
    east: u.p[0],
    north: u.p[1],
    alt: u.p[2],
    gs,
    vs: u.v[2],
    heading,
    roll: e.roll * DEG,
    pitch: -e.pitch * DEG, // engine body frame is forward-left-up: its +pitch is nose-down; the platform convention is nose-up positive
    soc: u.soc * 100,
    power: u.power_w,
    energy: u.energy_wh,
    nav_err: u.nav_p ? Math.hypot(u.nav_p[0] - u.p[0], u.nav_p[1] - u.p[1], u.nav_p[2] - u.p[2]) : null,
    pad_dist: u.rel_true ? Math.hypot(u.rel_true[0], u.rel_true[1]) : null,
    pad_std: u.rel_std,
    link_age: u.link_age,
    plat_speed: plat ? plat.speed : null,
    wind: fr.wind ? Math.hypot(fr.wind[0], fr.wind[1]) : null
  };
  return out;
}

export function allDone(fr) {
  return fr.t > 5 && fr.uavs.length > 0 && fr.uavs.every((u) => DONE_MODES.has(u.mode));
}

export class MovingEcosystemModule extends SimulationModule {
  constructor(context = {}) {
    super(descriptor);
    this.base = (context.projectsBase || '/projects') + '/moving-ecosystem/';
    this.onStatus = context.onStatus || null;
    this.WorkerCtor = context.WorkerCtor;
    this.worker = null;
    this.frame = null;
    this.seen = new Set();
    this.lastState = null;
    this.lastT = -1;
    this.active = false;
  }

  async _initialize() {
    const { worker, ready } = startWorker(this.base + 'engine/worker.js', { onStatus: this.onStatus, WorkerCtor: this.WorkerCtor });
    this.worker = worker;
    const info = await ready;
    this.catalog = info.scenarios;
    worker.addEventListener('message', (ev) => this._onMessage(ev.data));
  }

  _engineParams() {
    const c = this.config;
    return { ...c.params, wind: [c.wind_e, c.wind_n, 0] };
  }

  async _configure() {
    this._halt();
  }

  async _validate(c) {
    const issues = [];
    if (c.params.controller !== 'pid') issues.push({ level: 'warning', path: 'params.controller', message: 'LQR and MPC download SciPy (about 13 MB) the first time they are used.' });
    if (c.scenario !== 4 && c.params.sea_state !== 3) issues.push({ level: 'warning', path: 'params.sea_state', message: 'Sea state only affects scenarios with a vessel.' });
    if (Math.hypot(c.wind_e, c.wind_n) > 15) issues.push({ level: 'warning', path: 'wind_e', message: 'Mean wind above 15 m/s is beyond what the recovery controller was tested for.' });
    return issues;
  }

  _halt() {
    if (this.worker && this.active) this.worker.postMessage({ type: 'stop' });
    this.active = false;
    this.frame = null;
    this.seen.clear();
    this.lastState = null;
    this.lastT = -1;
  }

  async _start() {
    this.active = true;
    this.worker.postMessage({ type: 'start', scenario: this.config.scenario, params: this._engineParams() });
    if (this.config.rate !== 1) this.worker.postMessage({ type: 'cmd', cmd: { cmd: 'speed', value: this.config.rate } });
  }

  async _pause() {
    this.worker.postMessage({ type: 'cmd', cmd: { cmd: 'pause' } });
  }

  async _resume() {
    this.worker.postMessage({ type: 'cmd', cmd: { cmd: 'resume' } });
  }

  async _stop() {
    this.worker.postMessage({ type: 'stop' });
    this.active = false;
  }

  async _reset() {
    this._halt();
  }

  /** Optional verb used by the workspace speed control. */
  setSpeed(x) {
    if (this.worker && this.active) this.worker.postMessage({ type: 'cmd', cmd: { cmd: 'speed', value: x } });
  }

  _onMessage(m) {
    if (!m || !this.active) return;
    if (m.type === 'status' && this.onStatus) this.onStatus(m.text || '');
    else if (m.type === 'error') {
      this.active = false;
      this._fail(new Error(m.text)).catch(() => {});
    } else if (m.type === 'frame') {
      const data = safeParse(m.json);
      if (!data || !data.frame) return;
      const fr = data.frame;
      this.frame = fr;
      this.rt = m.rt === null || m.rt === undefined ? this.rt : m.rt;
      if (fr.t <= this.lastT) return; // paused, or a repeated frame
      this.lastT = fr.t;
      const values = mapFrame(fr);
      if (values) this.emitSample(fr.t, values);
      const u = fr.uavs[0];
      if (u && u.state !== this.lastState) {
        if (this.lastState !== null) this.emitEvent(fr.t, u.mode === 'CRASHED' || u.mode === 'HARD_LANDING' ? 'critical' : 'info', 'STATE', `${u.id}: ${this.lastState} → ${u.state}`);
        this.lastState = u.state;
      }
      for (const e of fr.events || []) {
        const key = e.t + '|' + e.event + '|' + (e.uav || e.id || '');
        if (this.seen.has(key)) continue;
        this.seen.add(key);
        const sev = /crash|hard_landing|collision|lost|unavailable|abort/i.test(e.event) ? 'critical' : /go_around|outage|denied|degraded|recall|warn|timeout/i.test(e.event) ? 'warn' : 'info';
        const detail = Object.entries(e).filter(([k]) => !['t', 'event'].includes(k)).map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`).join(', ');
        this.emitEvent(e.t, sev, String(e.event).toUpperCase(), detail ? `${e.event}: ${detail}` : String(e.event));
      }
      if (fr.t >= this.config.params.t_end || allDone(fr)) {
        this.worker.postMessage({ type: 'stop' });
        this.active = false;
        this.complete();
      }
    }
  }

  async _getState() {
    const fr = this.frame;
    if (!fr || !fr.uavs[0]) return {};
    const u = fr.uavs[0];
    return {
      pose: { frame: 'ENU', position: u.p, velocity: u.v, quaternion: u.q },
      mode: u.mode,
      phase: u.state,
      realTimeFactor: this.rt === undefined ? null : this.rt,
      vehicles: fr.uavs.map((x) => ({ id: x.id, kind: 'uav', position: x.p, mode: x.mode })),
      platforms: fr.platforms.map((p) => ({ id: p.id, kind: p.kind, position: p.p, heading: p.psi, length: p.length, width: p.width }))
    };
  }

  async _getTelemetry() {
    return this.frame ? { t: this.frame.t, ...mapFrame(this.frame) } : null;
  }

  async _exportResults() {
    const fr = this.frame;
    if (!fr) return null;
    return { source: 'last engine frame', t: fr.t, metrics: fr.metrics, uavs: fr.uavs.map((u) => ({ id: u.id, mode: u.mode, state: u.state, soc: u.soc, energy_wh: u.energy_wh, go_arounds: u.go_arounds })), decisions: fr.decisions };
  }

  async _dispose() {
    if (this.worker) this.worker.terminate();
    this.worker = null;
  }
}
