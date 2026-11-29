// Adapter: SkyGrid (engine `skygrid.core`, Python on Pyodide 0.29, worker at
// /projects/skygrid/engine/worker.js). Protocol: {type:"call", id, cmd, args, actor} -> {type:"reply"},
// plus {type:"frame", json} at 5 Hz. Every command goes through the engine's own Workspace.call, so
// its permission checks and audit log still apply; the adapter acts as one named organisation admin.
// Positions are local ENU metres about the site origin; angles are degrees.

import { SimulationModule, SUPPORT, FIDELITY } from '../../core/contract.js';
import { startWorker, safeParse } from '../transport.js';

const { NATIVE, EMULATED, UNSUPPORTED } = SUPPORT;

const ACTOR = { id: 'u-sim-platform', name: 'Simulation Platform', role: 'org_admin', org_id: 'org-demo', email: 'simulation-platform@local' };

// id, label, number of aircraft (from the engine's built-in scenario list)
const SCENARIOS = [
  ['skygrid-demo', 'Demo · Multi-UAV industrial inspection', 5],
  ['single-uav', '1 · Single-UAV mission', 1],
  ['five-uav-inspection', '2 · Five-UAV coordinated inspection', 5],
  ['ten-uav-survey', '3 · Ten-UAV area survey', 10],
  ['route-conflict', '4 · Multi-UAV route conflict', null],
  ['low-battery-reassign', '5 · Low-battery mission reassignment', null],
  ['comms-loss', '6 · Communication-loss scenario', null],
  ['aircraft-unavailable', '7 · Aircraft unavailable during a mission', null],
  ['independent-ops', 'Independent operations (3 missions)', null],
  ['mission-interruption', 'Mission interruption and recovery', null]
];

export const descriptor = {
  id: 'skygrid',
  name: 'SkyGrid',
  domain: 'Fleet coordination',
  summary: 'One operational picture for a UAV fleet: missions, airspace, conflict detection and coordination.',
  fidelity: FIDELITY.ENGINEERING,
  fidelityNote:
    '3-DOF point mass per aircraft with explicit Euler at 0.1 s, acceleration and turn-rate limits, an empirical power model and an OCV/IR battery. Attitude is derived from the motion, not integrated. 42 project tests; parameters are not identified from real aircraft and nothing is compared with flight data.',
  engine: { name: 'skygrid.core', version: 'published build', runtime: 'Python on Pyodide 0.29 (WebAssembly)' },
  support: {
    initialize: NATIVE,
    configure: NATIVE,
    validate: NATIVE,
    start: NATIVE,
    pause: NATIVE,
    resume: NATIVE,
    stop: NATIVE,
    reset: NATIVE,
    step: UNSUPPORTED,
    getState: NATIVE,
    getTelemetry: EMULATED,
    exportResults: EMULATED
  },
  supportNotes: [
    'configure: loads the scenario, which creates and plans its mission in the engine (sim.load_scenario).',
    'validate: reports the engine\'s own plan checks (unassigned tasks, strategic route conflicts).',
    'start: SkyGrid requires an operator approval before execution. The adapter approves the planned mission as "Simulation Platform" and executes it; the approval is written to the engine\'s mission timeline like any other.',
    'step: the engine has no step command (its step hooks are Python-only).',
    'getTelemetry: served from the most recent 5 Hz frame.',
    'exportResults: mission progress, link statistics and separation from the last frame; the engine\'s full reports stay in the SkyGrid interface.'
  ],
  frame: { frame: 'ENU' },
  view: { x: 'east', y: 'north', z: 'alt', charts: ['alt', 'soc', 'min_sep'] },
  templates: [
    { name: 'Single aircraft inspection', description: 'One aircraft flies an inspection task. Simplest case for checking energy and tracking.', overrides: { scenario: 'single-uav' } },
    { name: 'Route conflict', description: 'Two routes cross; watch minimum separation and the coordinator\'s proposals.', overrides: { scenario: 'route-conflict', rate: 4 } },
    { name: 'Five-aircraft inspection with a battery fault', description: 'The demo mission: one aircraft suffers a battery fault mid-mission and its work is reassigned.', overrides: { scenario: 'skygrid-demo', aircraft: 3 } }
  ],
  channels: [
    { id: 'east', label: 'East', unit: 'm', group: 'position', digits: 1, source: 'state' },
    { id: 'north', label: 'North', unit: 'm', group: 'position', digits: 1, source: 'state' },
    { id: 'alt', label: 'Height above site', unit: 'm', group: 'position', digits: 1, source: 'state' },
    { id: 'gs', label: 'Ground speed', unit: 'm/s', group: 'velocity', digits: 2, source: 'sensor' },
    { id: 'vs', label: 'Vertical speed', unit: 'm/s', group: 'velocity', digits: 2, source: 'sensor' },
    { id: 'heading', label: 'Heading', unit: 'deg', group: 'attitude', digits: 0, source: 'sensor' },
    { id: 'roll', label: 'Roll', unit: 'deg', group: 'attitude', digits: 1, source: 'derived' },
    { id: 'pitch', label: 'Pitch', unit: 'deg', group: 'attitude', digits: 1, source: 'derived' },
    { id: 'soc', label: 'Battery state of charge', unit: '%', group: 'power', digits: 1, min: 20, source: 'sensor' },
    { id: 'voltage', label: 'Battery voltage', unit: 'V', group: 'power', digits: 2, source: 'sensor' },
    { id: 'current', label: 'Battery current', unit: 'A', group: 'power', digits: 1, source: 'sensor' },
    { id: 'power', label: 'Electrical power', unit: 'W', group: 'power', digits: 0, source: 'sensor' },
    { id: 'track_err', label: 'Tracker error (estimate − truth)', unit: 'm', group: 'navigation', digits: 2, source: 'derived' },
    { id: 'track_sigma', label: 'Tracker 1σ', unit: 'm', group: 'navigation', digits: 2, source: 'estimate' },
    { id: 'sats', label: 'Satellites', unit: 'count', group: 'navigation', digits: 0, source: 'sensor' },
    { id: 'hdop', label: 'HDOP', unit: '1', group: 'navigation', digits: 2, source: 'sensor' },
    { id: 'link', label: 'Link quality', unit: '%', group: 'system', digits: 0, min: 50, source: 'sensor' },
    { id: 'progress', label: 'Mission progress', unit: '%', group: 'mission', digits: 1, source: 'state' },
    { id: 'min_sep', label: 'Minimum separation in fleet', unit: 'm', group: 'mission', digits: 1, min: 30, source: 'state' },
    { id: 'alerts', label: 'Open alerts', unit: 'count', group: 'mission', digits: 0, source: 'state' },
    { id: 'wind', label: 'Wind speed', unit: 'm/s', group: 'environment', digits: 1, source: 'state' }
  ],
  parameters: [
    { path: 'scenario', label: 'Scenario', type: 'enum', options: SCENARIOS.map(([value, label]) => ({ value, label })), default: 'single-uav', group: 'mission' },
    { path: 'aircraft', label: 'Aircraft shown in telemetry', type: 'integer', unit: 'count', min: 1, max: 10, default: 1, group: 'aircraft', help: 'Position in the scenario\'s fleet. The whole fleet is simulated and drawn; charts follow this one.' },
    { path: 'rate', label: 'Simulation speed', type: 'number', unit: '1', min: 0.25, max: 30, step: 0.25, default: 8, group: 'simulation', help: 'Multiple of real time.' }
  ],
  assumptions: [
    'Aircraft are point masses; roll and pitch are derived from acceleration and turn rate.',
    'Wind changes energy use and attitude but does not move the aircraft.',
    'Weather, seed and fleet come from the engine\'s built-in scenario and are not editable here.',
    'Speed, attitude, battery and link channels are the telemetry the fleet system received (with the engine\'s link model); position is simulation truth.'
  ],
  limitations: [
    'Synthetic data only; no SITL or hardware.',
    'Link quality uses a per-process hash of the aircraft id, so telemetry drops can differ between sessions despite the seed (audit finding): runs are not guaranteed reproducible.',
    'An operator-paused aircraft skips the low-battery return check (audit finding).',
    'Custom weather, zones and fleets need the SkyGrid interface; this adapter runs the built-in scenarios.',
    'The project records three critical separation events in its ten-aircraft survey scenario.'
  ]
};

/** Pure mapping from one engine frame to platform channel values for aircraft number `index` (0-based). */
export function mapFrame(f, index = 0) {
  const a = f.aircraft && f.aircraft[index];
  if (!a) return null;
  const tm = a.telemetry || {};
  const tr = a.truth || {};
  const es = a.estimate;
  const prog = Object.values(f.progress || {});
  const total = prog.reduce((s, p) => s + (p.total || 0), 0);
  const done = prog.reduce((s, p) => s + (p.done || 0), 0);
  return {
    east: tr.e,
    north: tr.n,
    alt: tr.u,
    gs: tm.gs,
    vs: tm.vs,
    heading: tm.hdg,
    roll: tm.roll,
    pitch: tm.pitch,
    soc: tm.soc === undefined || tm.soc === null ? null : tm.soc * 100,
    voltage: tm.batt_v,
    current: tm.batt_a,
    power: tm.power_w,
    track_err: es && Number.isFinite(tr.e) ? Math.hypot(es.e - tr.e, es.n - tr.n) : null,
    track_sigma: es ? es.sigma : null,
    sats: tm.sats,
    hdop: tm.hdop,
    link: tm.link === undefined || tm.link === null ? null : tm.link * 100,
    progress: total > 0 ? (done / total) * 100 : null,
    min_sep: f.min_separation_m,
    alerts: Array.isArray(f.alerts) ? f.alerts.length : null,
    wind: f.wind ? f.wind.speed_ms : null
  };
}

export class SkyGridModule extends SimulationModule {
  constructor(context = {}) {
    super(descriptor);
    this.base = (context.projectsBase || '/projects') + '/skygrid/';
    this.onStatus = context.onStatus || null;
    this.WorkerCtor = context.WorkerCtor;
    this.worker = null;
    this.pending = new Map();
    this.nextId = 1;
    this._clear();
  }

  _clear() {
    this.frame = null;
    this.lastT = -1;
    this.seen = new Set();
    this.live = false; // a LiveSession for our mission exists in the engine
    this.listening = false;
  }

  async _initialize() {
    const { worker, ready } = startWorker(this.base + 'engine/worker.js', { onStatus: this.onStatus, WorkerCtor: this.WorkerCtor });
    this.worker = worker;
    await ready;
    worker.addEventListener('message', (ev) => this._onMessage(ev.data));
  }

  /** One engine command through Workspace.call; rejects with the engine's own message. */
  call(cmd, args = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ type: 'call', id, cmd, args: JSON.stringify(args), actor: JSON.stringify(ACTOR) });
    });
  }

  async _configure(c) {
    this._clear();
    this.plan = null;
    this.configError = null;
    try {
      const r = await this.call('sim.load_scenario', { scenario_id: c.scenario, auto_execute: false });
      this.mission = r.mission;
      this.plan = r.mission.plan;
      this.fleet = r.scenario.uav_ids || [];
    } catch (e) {
      if (e.kind === 'fatal') throw e;
      this.configError = e.message;
    }
  }

  async _validate(c) {
    if (this.configError) return [{ level: 'error', path: 'scenario', message: 'The engine rejected this scenario: ' + this.configError }];
    const issues = [];
    const p = this.plan || {};
    const n = (p.assignments || []).length;
    if (n === 0) issues.push({ level: 'error', path: 'scenario', message: 'The engine\'s plan assigns no aircraft, so the mission cannot be executed.' });
    else if (c.aircraft > n) issues.push({ level: 'error', path: 'aircraft', message: `Aircraft shown in telemetry: this scenario's plan flies ${n} aircraft, so choose 1 to ${n}.` });
    if (p.unassigned && p.unassigned.length) issues.push({ level: 'warning', path: 'scenario', message: `The plan leaves ${p.unassigned.length} task(s) unassigned.` });
    if (p.strategic && p.strategic.ok === false) issues.push({ level: 'warning', path: 'scenario', message: `The strategic check found ${(p.strategic.conflicts || []).length} route conflict(s) and ${(p.strategic.intrusions || []).length} zone intrusion(s) in the plan; the tactical coordinator has to resolve them in flight.` });
    return issues;
  }

  async _start() {
    this.listening = true;
    if (this.live) {
      await this.call('sim.control', { action: 'start' }); // after a reset the engine session is ready
    } else {
      await this.call('missions.approve', { mission_id: this.mission.id, note: 'Simulation platform run' });
      await this.call('missions.execute', { mission_id: this.mission.id, start: true });
      this.live = true;
    }
    await this.call('sim.control', { action: 'speed', speed: this.config.rate });
  }

  async _pause() {
    await this.call('sim.control', { action: 'pause' });
  }
  async _resume() {
    await this.call('sim.control', { action: 'resume' });
  }
  async _stop() {
    await this.call('sim.control', { action: 'stop' });
    this.listening = false;
    this.live = false; // the engine returns the mission to "approved"; a new run needs configure
  }
  async _reset() {
    const live = this.live;
    this._clear();
    if (live) {
      await this.call('sim.control', { action: 'reset' });
      this.live = true;
    }
  }
  setSpeed(x) {
    if (this.live) this.call('sim.control', { action: 'speed', speed: x }).catch(() => {});
  }

  _onMessage(m) {
    if (!m) return;
    if (m.type === 'reply') {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.ok) p.resolve(safeParse(m.json));
      else {
        const err = new Error(m.error);
        err.kind = m.kind;
        p.reject(err);
      }
    } else if (m.type === 'status') {
      if (this.onStatus) this.onStatus(m.text || '');
      if (/^engine error/.test(m.text || '') && this.listening) {
        this.listening = false;
        this._fail(new Error(m.text)).catch(() => {});
      }
    } else if (m.type === 'frame' && this.listening) {
      const f = safeParse(m.json);
      if (!f || !this.mission || f.mission_id !== this.mission.id) return;
      this._frame(f);
    }
  }

  _frame(f) {
    this.frame = f;
    if (f.t > this.lastT) {
      this.lastT = f.t;
      const values = mapFrame(f, this.config.aircraft - 1);
      if (values) this.emitSample(f.t, values);
    }
    for (const e of f.events || []) {
      const key = `${e.t}|${e.uav_id}|${e.kind}|${e.text}`;
      if (this.seen.has(key)) continue;
      this.seen.add(key);
      const lvl = String(e.level || 'info').toLowerCase();
      this.emitEvent(e.t, /crit|emerg|error/.test(lvl) ? 'critical' : /warn|adv|caution/.test(lvl) ? 'warn' : 'info', String(e.kind || 'EVENT').toUpperCase(), (e.uav_id ? e.uav_id + ': ' : '') + (e.text || e.kind));
    }
    if (f.status === 'completed' && this.listening) {
      this.listening = false;
      this.live = false;
      this.complete();
    }
  }

  async _getState() {
    if (!this.live && !this.frame) return {};
    const f = this.live ? (await this.call('sim.state')) || this.frame : this.frame;
    if (!f || !f.aircraft) return {};
    const i = this.config.aircraft - 1;
    const a = f.aircraft[i] || f.aircraft[0];
    const others = f.aircraft.filter((x) => x !== a);
    const pos = (x) => [x.truth.e, x.truth.n, x.truth.u];
    return {
      engineStatus: { status: f.status, speed: f.speed, t: f.t, run_id: f.run_id },
      pose: { frame: 'ENU', position: pos(a), heading_deg: a.truth.hdg },
      mode: a.mode,
      phase: f.mission_state || f.status,
      vehicles: [a, ...others].map((x) => ({ id: x.id, kind: 'uav', position: pos(x), mode: x.mode })),
      path: (a.route || []).map((p) => [p[0], p[1], p[2]])
    };
  }

  async _getTelemetry() {
    return this.frame ? { t: this.frame.t, ...mapFrame(this.frame, this.config.aircraft - 1) } : null;
  }

  async _exportResults() {
    const f = this.frame;
    if (!f) return null;
    return {
      source: 'last engine frame',
      run_id: f.run_id,
      status: f.status,
      t: f.t,
      mission: f.mission_name,
      progress: f.progress,
      min_separation_m: f.min_separation_m,
      link_stats: f.link_stats,
      open_alerts: (f.alerts || []).length,
      aircraft: f.aircraft.map((a) => ({ id: a.id, mode: a.mode, failsafe: a.failsafe, soc: a.truth ? a.truth.soc : null }))
    };
  }

  async _dispose() {
    if (this.worker) this.worker.terminate();
    this.worker = null;
    for (const p of this.pending.values()) p.reject(new Error('The session was closed'));
    this.pending.clear();
  }
}
