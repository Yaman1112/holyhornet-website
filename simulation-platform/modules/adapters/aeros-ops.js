// Adapter: AEROS OPS PRO (engine `aeros`, FastAPI on Pyodide 0.29, worker at
// /projects/aeros-ops/engine/worker.js). Protocol: HTTP-shaped req/res with ArrayBuffer bodies through
// the real ASGI app, so the engine's own roles and mission rules apply.
//
// This is a BATCH engine: POST /api/missions/{id}/simulate flies the mission in the engine's internal
// kinematic simulator (faster than real time), stores a flight log, and returns a summary. The
// adapter then reads that log (GET /api/logs/{id}/series, 10 Hz) and records it. Positions arrive as
// latitude/longitude and are converted to local east-north metres about the mission's home point.

import { SimulationModule, SUPPORT, FIDELITY } from '../../core/contract.js';
import { geodeticToEnu } from '../../core/frames.js';
import { startWorker, BinaryRequestClient } from '../transport.js';

const { NATIVE, EMULATED, UNSUPPORTED } = SUPPORT;

const MISSION_ID = 1; // the demonstration dataset ships one mission (DEMO-MSN-01)
const ROLE = 'flight_ops'; // a role the engine allows to validate and simulate missions

const FAULTS = [
  ['none', 'No fault'],
  ['battery_sag', 'Battery sag (pack resistance ×3)'],
  ['gps_degrade', 'GPS degraded'],
  ['link_loss', 'Telemetry link loss'],
  ['vibration', 'High vibration']
];

export const descriptor = {
  id: 'aeros-ops',
  name: 'AEROS OPS PRO',
  domain: 'Flight-test operations',
  summary: 'From R&D aircraft delivery to validated operational deployment: campaigns, missions, telemetry and release.',
  fidelity: FIDELITY.EDUCATIONAL,
  fidelityNote:
    'The mission simulator is a point-mass kinematic and energy model stepped with explicit Euler at 20 ms: power from momentum theory, a linear open-circuit voltage and a lumped battery thermal model. The project describes it as not a flight-dynamics simulation, and it has no simulator physics tests. Use it to rehearse a mission and its procedures, not to predict aircraft performance.',
  engine: { name: 'aeros', version: 'published build', runtime: 'Python on Pyodide 0.29 (WebAssembly)' },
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
    'initialize: starts the engine and signs in as the Flight Operations Engineer demonstration account. The account list and its password are supplied by the engine itself (GET /api/health) for its demonstration dataset; nothing is stored by the platform.',
    'configure: loads the demonstration mission from the engine.',
    'validate: runs the engine\'s own mission validation (geofence, altitude, boundary, speed and battery checks) and reports each check.',
    'start: the engine simulates the whole mission in one call and stores a flight log; the adapter records that log.',
    'pause/resume/stop/step: the mission simulation over the engine API cannot be interrupted (a step function exists in Python only).',
    'reset: clears the recorded result; the engine keeps its own simulation history for the mission.',
    'exportResults: the engine\'s pass/fail result, its reasons and its summary.'
  ],
  frame: { frame: 'ENU about the mission home point' },
  view: { x: 'east', y: 'north', z: 'alt', charts: ['alt', 'remaining', 'xtrack'] },
  templates: [
    { name: 'Validation circuit', description: 'The demonstration mission as planned, no fault. A pass here is what the engine requires before flight-test authorisation.', overrides: {} },
    { name: 'Battery sag at 40 s', description: 'Pack resistance triples for 30 s; compare voltage and remaining charge with the clean run. The engine never counts a faulted run as a pass.', overrides: { fault: 'battery_sag' } },
    { name: 'GPS degraded at 40 s', description: 'Degraded position for 30 s; watch cross-track error.', overrides: { fault: 'gps_degrade' } }
  ],
  channels: [
    { id: 'east', label: 'East of home', unit: 'm', group: 'position', digits: 1, source: 'sensor' },
    { id: 'north', label: 'North of home', unit: 'm', group: 'position', digits: 1, source: 'sensor' },
    { id: 'alt', label: 'Height above home', unit: 'm', group: 'position', digits: 1, source: 'sensor' },
    { id: 'gs', label: 'Ground speed', unit: 'm/s', group: 'velocity', digits: 2, source: 'sensor' },
    { id: 'climb', label: 'Climb rate', unit: 'm/s', group: 'velocity', digits: 2, source: 'sensor' },
    { id: 'heading', label: 'Heading', unit: 'deg', group: 'attitude', digits: 0, source: 'sensor' },
    { id: 'roll', label: 'Roll', unit: 'deg', group: 'attitude', digits: 1, source: 'sensor' },
    { id: 'pitch', label: 'Pitch', unit: 'deg', group: 'attitude', digits: 1, source: 'sensor' },
    { id: 'voltage', label: 'Battery voltage', unit: 'V', group: 'power', digits: 2, source: 'sensor' },
    { id: 'current', label: 'Battery current', unit: 'A', group: 'power', digits: 1, source: 'sensor' },
    { id: 'power', label: 'Electrical power (V × I)', unit: 'W', group: 'power', digits: 0, source: 'derived' },
    { id: 'remaining', label: 'Battery remaining', unit: '%', group: 'power', digits: 1, min: 20, source: 'sensor' },
    { id: 'used', label: 'Charge used', unit: 'mA·h', group: 'power', digits: 0, source: 'sensor' },
    { id: 'batt_temp', label: 'Battery temperature', unit: 'degC', group: 'power', digits: 1, max: 60, source: 'sensor' },
    { id: 'xtrack', label: 'Cross-track error', unit: 'm', group: 'navigation', digits: 2, source: 'state' },
    { id: 'sats', label: 'Satellites', unit: 'count', group: 'navigation', digits: 0, source: 'sensor' },
    { id: 'hdop', label: 'HDOP', unit: '1', group: 'navigation', digits: 2, source: 'sensor' }
  ],
  parameters: [
    { path: 'fault', label: 'Injected fault', type: 'enum', options: FAULTS.map(([value, label]) => ({ value, label })), default: 'none', group: 'simulation' },
    { path: 'fault_at', label: 'Fault starts at', type: 'number', unit: 's', min: 0, max: 600, step: 5, default: 40, group: 'simulation', help: 'Used only when a fault is chosen.' },
    { path: 'fault_duration', label: 'Fault lasts', type: 'number', unit: 's', min: 5, max: 120, step: 5, default: 30, group: 'simulation' }
  ],
  assumptions: [
    'The mission, aircraft and geofence are the engine\'s demonstration records (DEMO-MSN-01); they are edited in the AEROS OPS interface.',
    'Channels are the values the engine wrote to its simulated flight log, in the form a telemetry log would have.',
    'Electrical power is computed by the adapter as voltage × current from the logged values.',
    'East and north are computed from logged latitude and longitude on the WGS-84 ellipsoid about the mission home point.'
  ],
  limitations: [
    'Point-mass kinematics: no attitude dynamics, and vertical speed has no acceleration limit.',
    'Wind barely affects the simulated flight: 6 % of wind moves the vehicle and power uses ground speed (audit finding).',
    'Motor outputs and vibration in the engine\'s simulated logs are synthetic patterns, not modelled (audit finding), so they are deliberately not shown here.',
    'The engine summary\'s "minimum voltage" is the final resting voltage, not the minimum during flight (audit finding); the recorded voltage channel gives the true minimum.',
    'A run with a fault injected is a rehearsal: the engine always reports it as a fail for validation purposes.',
    'Simulated flight only. Nothing here authorises or evidences a real flight.'
  ]
};

/** Pure conversion of an engine log series (+ home point) into samples. */
export function mapSeries(series, home) {
  const t = series.t || [];
  const origin = { lat: home.lat, lon: home.lon, h: 0 };
  const at = (k, i) => (Array.isArray(series[k]) ? series[k][i] : undefined);
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const out = [];
  for (let i = 0; i < t.length; i += 1) {
    const lat = num(at('lat', i));
    const lon = num(at('lon', i));
    const enu = lat !== null && lon !== null ? geodeticToEnu(lat, lon, 0, origin) : null;
    const v = num(at('voltage', i));
    const a = num(at('current', i));
    const yaw = num(at('yaw', i));
    out.push({
      t: t[i],
      values: {
        east: enu ? enu[0] : null,
        north: enu ? enu[1] : null,
        alt: at('rel_alt', i),
        gs: at('gs', i),
        climb: at('climb', i),
        heading: yaw === null ? null : ((yaw % 360) + 360) % 360,
        roll: at('roll', i),
        pitch: at('pitch', i),
        voltage: v,
        current: a,
        power: v !== null && a !== null ? v * a : null,
        remaining: at('remaining', i),
        used: at('mah', i),
        batt_temp: at('batt_temp', i),
        xtrack: at('xtrack', i),
        sats: at('sats', i),
        hdop: at('hdop', i)
      }
    });
  }
  return out;
}

export function buildFaults(c) {
  return c.fault === 'none' ? [] : [{ type: c.fault, at_s: c.fault_at, duration_s: c.fault_duration }];
}

export class AerosOpsModule extends SimulationModule {
  constructor(context = {}) {
    super(descriptor);
    this.base = (context.projectsBase || '/projects') + '/aeros-ops/engine/';
    this.origin = context.origin || (globalThis.location ? globalThis.location.origin : '');
    this.onStatus = context.onStatus || null;
    this.WorkerCtor = context.WorkerCtor;
    this.client = null;
    this.mission = null;
    this.validation = null;
    this.result = null;
    this.last = null;
    this.configError = null;
  }

  async _initialize() {
    const { worker, ready } = startWorker(this.base + 'worker.js', { onStatus: this.onStatus, WorkerCtor: this.WorkerCtor, initMessage: { type: 'init', base: this.origin + this.base } });
    this.worker = worker;
    await ready;
    this.client = new BinaryRequestClient(worker);
    const health = (await this.client.request('GET', '/api/health')).data || {};
    if (health.version) descriptor.engine.version = String(health.version);
    const demo = health.demo_accounts;
    const user = demo && (demo.users || []).find((u) => /^demo\./.test(u.username) && /flight operations/i.test(u.role));
    if (!demo || !demo.password || !user) throw new Error('The engine did not offer its demonstration accounts, so the platform cannot sign in to it');
    const login = (await this.client.request('POST', '/api/login', { username: user.username, password: demo.password })).data;
    if (!login.user || login.user.role !== ROLE) throw new Error('The demonstration account does not have the Flight Operations role');
    this.client.headers.authorization = 'Bearer ' + login.token; // kept in memory only
    if (this.onStatus) this.onStatus('');
  }

  async _configure() {
    this.result = null;
    this.last = null;
    this.validation = null;
    this.configError = null;
    try {
      this.mission = (await this.client.request('GET', `/api/missions/${MISSION_ID}`)).data;
    } catch (e) {
      this.configError = e.message;
    }
  }

  async _validate(c) {
    if (this.configError) return [{ level: 'error', path: 'fault', message: 'The engine could not load its demonstration mission: ' + this.configError }];
    let v;
    try {
      const m = (await this.client.request('POST', `/api/missions/${MISSION_ID}/validate`, {})).data;
      this.mission = m;
      v = m.validation || {};
    } catch (e) {
      return [{ level: 'error', path: 'fault', message: 'The engine refused to validate the mission: ' + e.message }];
    }
    this.validation = v;
    const issues = [];
    for (const chk of v.checks || []) {
      if (chk.level === 'ok') continue;
      issues.push({ level: chk.level === 'error' || chk.level === 'fail' ? 'error' : 'warning', path: 'fault', message: `Mission check, ${chk.rule}: ${chk.message}` });
    }
    if (v.ok === false && !issues.some((i) => i.level === 'error')) issues.push({ level: 'error', path: 'fault', message: 'The engine\'s mission validation did not pass.' });
    if (c.fault !== 'none') issues.push({ level: 'warning', path: 'fault', message: 'Fault injection is active: the engine treats a faulted run as a rehearsal and reports it as a fail.' });
    return issues;
  }

  async _start() {
    const key = JSON.stringify(this.config);
    const run = async () => {
      const sim = (await this.client.request('POST', `/api/missions/${MISSION_ID}/simulate`, { faults: buildFaults(this.config) })).data;
      const series = (await this.client.request('GET', `/api/logs/${sim.flight_log_id}/series?max_points=6000`)).data;
      return { sim, series };
    };
    this.pendingRun = run().then(
      ({ sim, series }) => {
        if (JSON.stringify(this.config) !== key || this.lifecycle !== 'running') return;
        this.result = sim;
        const samples = mapSeries(series, this.mission.home);
        for (const s of samples) this.emitSample(s.t, s.values);
        this.last = samples[samples.length - 1] || null;
        const end = this.last ? this.last.t : 0;
        for (const f of buildFaults(this.config)) {
          this.emitEvent(f.at_s, 'warn', 'FAULT_INJECTED', `Fault injected: ${f.type} for ${f.duration_s} s`);
          this.emitEvent(f.at_s + f.duration_s, 'info', 'FAULT_CLEARED', `Fault removed: ${f.type}`);
        }
        const s = sim.summary || {};
        for (const r of s.reasons || []) this.emitEvent(end, /fault injection/i.test(r) ? 'warn' : 'critical', 'FINDING', r);
        this.emitEvent(end, sim.result === 'pass' ? 'info' : 'warn', 'RESULT', `Engine result: ${String(sim.result).toUpperCase()}. Flight time ${s.flight_time_s} s, distance ${s.distance_m} m, ${s.mah_used} mA·h used, ${s.min_remaining_pct} % remaining, ${s.geofence_breaches} geofence breach(es).`);
        this.complete();
      },
      (e) => {
        if (this.lifecycle === 'running') this._fail(e).catch(() => {});
      }
    );
  }

  async _reset() {
    this.result = null;
    this.last = null;
  }

  async _getState() {
    const m = this.mission;
    if (!m) return {};
    const origin = { lat: m.home.lat, lon: m.home.lon, h: 0 };
    const pt = (w) => {
      const e = geodeticToEnu(w.lat, w.lon, 0, origin);
      return [e[0], e[1], w.alt || 0];
    };
    return {
      mode: `${m.code} rev ${m.revision}`,
      phase: this.result ? `simulation ${this.result.result}` : m.status,
      path: [[0, 0, 0], ...(m.waypoints || []).map(pt), [0, 0, 0]],
      geofence: m.geofence && m.geofence.polygon ? m.geofence.polygon.map((p) => pt({ lat: p[0], lon: p[1], alt: 0 })) : null
    };
  }

  async _getTelemetry() {
    return this.last ? { t: this.last.t, ...this.last.values } : null;
  }

  async _exportResults() {
    const r = this.result;
    if (!r) return null;
    const m = this.mission || {};
    return { mission: { code: m.code, name: m.name, revision: m.revision, cruise_speed: m.cruise_speed }, engine: 'internal_kinematic', result: r.result, summary: r.summary, flight_log_id: r.flight_log_id, validation_ok: this.validation ? this.validation.ok : null };
  }

  async _dispose() {
    if (this.worker) this.worker.terminate();
    this.worker = null;
  }
}
