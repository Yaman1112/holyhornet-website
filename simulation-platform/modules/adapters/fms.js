// Adapter: HH-FMS (engine `hhfms`, FastAPI + pandas on Pyodide 0.29, worker at
// /projects/fms/engine/worker.js). Protocol: HTTP-shaped req/res with ArrayBuffer bodies through the
// real ASGI app (authentication and roles apply).
//
// HH-FMS is an airline operations system on a fictional demo airline, not a flight-dynamics
// simulator. Its flight positions come from a closed-form model (great-circle route with a
// climb/cruise/descent profile). The adapter replays ONE completed flight from the engine's history
// (GET /api/history/playback) as a batch: time is seconds since the flight left the gate. Positions
// arrive as latitude/longitude and are converted to local east-north metres about the first point;
// feet and knots are converted to metres and metres per second.

import { SimulationModule, SUPPORT, FIDELITY } from '../../core/contract.js';
import { geodeticToEnu, haversine } from '../../core/frames.js';
import { convert } from '../../core/units.js';
import { startWorker, BinaryRequestClient } from '../transport.js';

const { NATIVE, EMULATED, UNSUPPORTED } = SUPPORT;

// The browser edition runs entirely in the tab on a fictional demo airline. Its demo accounts are
// offered on the simulator's own sign-in page and exist only in that in-memory demo database; the
// adapter signs in as the read-only Analyst demo role.
const DEMO_ACCOUNT = { username: 'analyst', password: 'Analyst#2026' };

export const descriptor = {
  id: 'fms',
  name: 'HH-FMS',
  domain: 'Airline operations',
  summary: 'A flight management system for airline operations on a fictional demo airline.',
  fidelity: FIDELITY.EDUCATIONAL,
  fidelityNote:
    'Flight positions are a closed-form reconstruction: a great-circle route with a climb, cruise and descent profile and a lateral offset, evaluated at the requested time. There is no aircraft dynamics, no winds aloft and no surveillance data. 48 project tests; no validation report. Suitable for exercising operations workflows, not for trajectory or performance analysis.',
  engine: { name: 'hhfms', version: 'published build', runtime: 'Python on Pyodide 0.29 (WebAssembly)' },
  support: {
    initialize: NATIVE,
    configure: NATIVE,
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
    'initialize: starts the engine (which brings its demo operation up to the current time) and signs in with the simulator\'s published Analyst demo account (in-tab demo data only).',
    'configure: asks the engine for its completed flights and selects one by recency.',
    'validate: reports whether the selected flight exists and what it is.',
    'start: reads the engine\'s reconstructed track for that flight in one call (GET /api/history/playback).',
    'pause/resume/stop/step: a history query cannot be interrupted; replay the recording on the timeline instead.',
    'exportResults: the engine\'s flight record (route, aircraft, scheduled and actual times, delays).'
  ],
  frame: { frame: 'ENU about the first track point' },
  view: { x: 'east', y: 'north', z: 'alt', charts: ['alt', 'gs', 'track_speed'] },
  templates: [
    { name: 'Most recent arrival', description: 'The flight that most recently reached its gate in the demo operation.', overrides: {} },
    { name: 'Tenth most recent arrival, 15 s steps', description: 'A different flight at the finest time step the engine offers.', overrides: { flight: 10, step: 15 } }
  ],
  channels: [
    { id: 'east', label: 'East of departure', unit: 'm', group: 'position', digits: 0, source: 'state' },
    { id: 'north', label: 'North of departure', unit: 'm', group: 'position', digits: 0, source: 'state' },
    { id: 'alt', label: 'Altitude', unit: 'm', group: 'position', digits: 0, source: 'state' },
    { id: 'alt_ft', label: 'Altitude', unit: 'ft', group: 'position', digits: 0, source: 'state' },
    { id: 'gs', label: 'Ground speed reported by the engine', unit: 'm/s', group: 'velocity', digits: 1, source: 'state' },
    { id: 'gs_kt', label: 'Ground speed reported by the engine', unit: 'kt', group: 'velocity', digits: 0, source: 'state' },
    { id: 'track_speed', label: 'Speed along the reported track', unit: 'm/s', group: 'velocity', digits: 1, source: 'derived' },
    { id: 'vs', label: 'Vertical speed from the altitude profile', unit: 'm/s', group: 'velocity', digits: 2, source: 'derived' },
    { id: 'heading', label: 'Heading', unit: 'deg', group: 'attitude', digits: 0, source: 'state' },
    { id: 'distance', label: 'Distance flown', unit: 'km', group: 'mission', digits: 1, source: 'derived' }
  ],
  parameters: [
    { path: 'flight', label: 'Completed flight, counted back from the most recent arrival', type: 'integer', unit: 'count', min: 1, max: 200, default: 1, group: 'mission', help: '1 is the most recent arrival. The demo operation moves with the clock, so the same number is a different flight later.' },
    { path: 'step', label: 'Time step', type: 'integer', unit: 's', min: 15, max: 120, step: 15, default: 30, group: 'simulation' }
  ],
  assumptions: [
    'The flight, its times and its route are records of the engine\'s fictional demo airline.',
    '"Speed along the reported track" is computed by the adapter from great-circle distance between consecutive reported positions; vertical speed is computed from consecutive altitudes.',
    'East and north are local-tangent-plane metres about the first track point, so on long routes they are not map coordinates.'
  ],
  limitations: [
    'Not a flight-dynamics simulation: no aircraft performance model, no winds aloft, generic per-type fuel burn.',
    'The engine\'s reported ground speed disagrees with the speed along its own track during descent, and steps at top of climb (audit finding). Both are plotted so the difference is visible.',
    'The lateral-offset reference switches mid-route, which can kink long tracks (audit finding).',
    'Not reproducible by flight number: the demo database is shifted to today\'s date and advances with the clock. Each run record carries the flight identity instead.',
    'What-if scenarios, dispatch and analytics need the HH-FMS interface.'
  ]
};

/** Pure conversion of one engine playback track ([t, lat, lon, alt_ft, gs_kt, heading]) into samples. */
export function mapTrack(points) {
  if (!points.length) return [];
  const t0 = points[0][0];
  const origin = { lat: points[0][1], lon: points[0][2], h: 0 };
  let dist = 0;
  return points.map((p, i) => {
    const [t, lat, lon, altFt, gsKt, hdg] = p;
    const enu = geodeticToEnu(lat, lon, 0, origin);
    let trackSpeed = null;
    let vs = null;
    if (i > 0) {
      const q = points[i - 1];
      const dt = t - q[0];
      const d = haversine(q[1], q[2], lat, lon);
      dist += d;
      if (dt > 0) {
        trackSpeed = d / dt;
        vs = convert(altFt - q[3], 'ft', 'm') / dt;
      }
    }
    return {
      t: t - t0,
      values: { east: enu[0], north: enu[1], alt: convert(altFt, 'ft', 'm'), alt_ft: altFt, gs: convert(gsKt, 'kt', 'm/s'), gs_kt: gsKt, track_speed: trackSpeed, vs, heading: hdg, distance: dist / 1000 }
    };
  });
}

export class FmsModule extends SimulationModule {
  constructor(context = {}) {
    super(descriptor);
    this.base = (context.projectsBase || '/projects') + '/fms/engine/';
    this.origin = context.origin || (globalThis.location ? globalThis.location.origin : '');
    this.onStatus = context.onStatus || null;
    this.WorkerCtor = context.WorkerCtor;
    this.client = null;
    this.flight = null;
    this.arrived = 0;
    this.track = null;
    this.last = null;
    this.configError = null;
  }

  async _initialize() {
    const base = this.origin + this.base;
    const secret = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');
    const { worker, ready } = startWorker(this.base + 'worker.js', { onStatus: this.onStatus, WorkerCtor: this.WorkerCtor, initMessage: { type: 'init', base, secret }, timeoutMs: 600000 });
    this.worker = worker;
    await ready;
    this.client = new BinaryRequestClient(worker);
    const meta = (await this.client.request('GET', '/api/meta')).data || {};
    if (meta.version) descriptor.engine.version = String(meta.version);
    const login = (await this.client.request('POST', '/api/auth/login', DEMO_ACCOUNT)).data;
    this.client.headers.authorization = 'Bearer ' + login.token; // kept in memory only
    if (this.onStatus) this.onStatus('');
  }

  async _configure(c) {
    this.flight = null;
    this.track = null;
    this.last = null;
    this.configError = null;
    try {
      const now = ((await this.client.request('GET', '/api/meta')).data || {}).time_utc;
      const rows = ((await this.client.request('GET', '/api/history/flights?status=ARRIVED&size=600')).data || {}).items || [];
      const done = rows.filter((r) => r.atd_utc && r.ata_utc && (!now || r.ata_utc <= now)).sort((a, b) => (a.ata_utc < b.ata_utc ? 1 : a.ata_utc > b.ata_utc ? -1 : a.id - b.id));
      this.arrived = done.length;
      this.flight = done[c.flight - 1] || null;
    } catch (e) {
      this.configError = e.message;
    }
  }

  async _validate(c) {
    if (this.configError) return [{ level: 'error', path: 'flight', message: 'The engine could not list its completed flights: ' + this.configError }];
    if (!this.flight) return [{ level: 'error', path: 'flight', message: `Completed flight: the engine has ${this.arrived} completed flights in its history window, so choose 1 to ${this.arrived}.` }];
    const f = this.flight;
    const minutes = (Date.parse(f.ata_utc + 'Z') - Date.parse(f.atd_utc + 'Z')) / 60000;
    const issues = [];
    if (minutes * 60 < c.step * 4) issues.push({ level: 'warning', path: 'step', message: 'The time step is coarse for a flight this short; few points will be recorded.' });
    return issues;
  }

  async _start() {
    const f = this.flight;
    const step = this.config.step;
    this.pendingRun = this.client.request('GET', `/api/history/playback?start=${encodeURIComponent(f.atd_utc)}&end=${encodeURIComponent(f.ata_utc)}&step=${step}`).then(
      (res) => {
        if (this.flight !== f || this.lifecycle !== 'running') return;
        const tr = (res.data.tracks || []).find((x) => x.flight_id === f.id);
        if (!tr || !tr.points.length) throw new Error(`The engine returned no track for flight ${f.flight_number}`);
        this.track = tr;
        const offset = tr.points[0][0]; // seconds from gate departure to the first airborne point
        const samples = mapTrack(tr.points);
        for (const s of samples) this.emitSample(s.t + offset, s.values);
        this.last = samples.length ? { t: samples[samples.length - 1].t + offset, values: samples[samples.length - 1].values } : null;
        this.emitEvent(0, 'info', 'OFF_BLOCK', `${f.flight_number} ${f.origin} → ${f.destination} (${f.aircraft_type}, ${f.registration}) left the gate` + (Number.isFinite(f.dep_delay_min) && f.dep_delay_min !== 0 ? `, ${Math.abs(f.dep_delay_min)} min ${f.dep_delay_min > 0 ? 'late' : 'early'}` : ', on time'));
        this.emitEvent(offset, 'info', 'AIRBORNE', 'First airborne position in the engine track');
        const peak = samples.reduce((m, s) => Math.max(m, s.values.alt_ft), 0);
        const toc = samples.find((s) => s.values.alt_ft >= peak);
        const tod = [...samples].reverse().find((s) => s.values.alt_ft >= peak);
        if (toc) this.emitEvent(toc.t + offset, 'info', 'TOP_OF_CLIMB', `Top of climb at ${Math.round(peak)} ft`);
        if (tod && tod !== toc) this.emitEvent(tod.t + offset, 'info', 'TOP_OF_DESCENT', 'Top of descent');
        // the engine track covers the airborne part only; gate arrival comes from the flight record
        if (this.last) this.emitEvent(this.last.t, 'info', 'LANDED', 'Last airborne position in the engine track');
        const block = (Date.parse(f.ata_utc + 'Z') - Date.parse(f.atd_utc + 'Z')) / 1000;
        if (Number.isFinite(block)) this.emitEvent(block, Number.isFinite(f.arr_delay_min) && f.arr_delay_min > 15 ? 'warn' : 'info', 'ARRIVED', `Arrived at the gate` + (Number.isFinite(f.arr_delay_min) && f.arr_delay_min !== 0 ? `, ${Math.abs(f.arr_delay_min)} min ${f.arr_delay_min > 0 ? 'late' : 'early'}` : ', on time') + (f.delay_reason ? ` (${f.delay_reason})` : ''));
        this.complete();
      }
    ).catch((e) => {
      if (this.lifecycle === 'running') this._fail(e).catch(() => {});
    });
  }

  async _reset() {
    this.track = null;
    this.last = null;
  }

  async _getState() {
    const f = this.flight;
    if (!f) return {};
    return { mode: `${f.flight_number} ${f.origin}–${f.destination}`, phase: this.track ? `${f.aircraft_type} ${f.registration}, arrived` : `${f.aircraft_type} ${f.registration}` };
  }

  async _getTelemetry() {
    return this.last ? { t: this.last.t, ...this.last.values } : null;
  }

  async _exportResults() {
    const f = this.flight;
    if (!f || !this.track) return null;
    const keep = ['id', 'flight_number', 'callsign', 'flight_date', 'airline', 'origin', 'destination', 'aircraft_type', 'registration', 'std_utc', 'sta_utc', 'atd_utc', 'ata_utc', 'dep_delay_min', 'arr_delay_min', 'delay_code', 'delay_reason', 'cruise_fl', 'airborne_min', 'data_source'];
    return { flight: Object.fromEntries(keep.map((k) => [k, f[k] === undefined ? null : f[k]])), track_points: this.track.points.length, track_source: 'HISTORICAL (simulated trajectory reconstruction)' };
  }

  async _dispose() {
    if (this.worker) this.worker.terminate();
    this.worker = null;
  }
}
