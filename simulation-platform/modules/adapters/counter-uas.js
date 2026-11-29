// Adapter: Counter-UAS Intelligence (engine `hhcuas`, Python on Pyodide 0.29, worker at
// /projects/counter-uas/engine/worker.js). The live feed is live_open{sid, params} / live_stop{sid};
// the worker then renders, detects and tracks frame after frame as fast as it can and posts
// {type:"live", sid, data}: one "start", a "frame" per image, one "end" summary, then "live_end".
// This is a sensor-and-perception simulation: there is no flight state. Telemetry is per-frame
// detection and tracking output; time is the simulated camera time of each frame.

import { SimulationModule, SUPPORT, FIDELITY } from '../../core/contract.js';
import { startWorker, safeParse } from '../transport.js';

const { NATIVE, EMULATED, UNSUPPORTED } = SUPPORT;

const SCENARIOS = [
  ['A', 'Daylight detection'],
  ['B', 'Low-light detection'],
  ['C', 'High-speed target'],
  ['D', 'Multiple targets'],
  ['E', 'Partial occlusion'],
  ['F', 'Sensor degradation'],
  ['G', 'False-positive evaluation'],
  ['H', 'Multi-sensor comparison']
];
const DETECTORS = [
  ['classical-contrast', 'Classical: contrast'],
  ['classical-motion', 'Classical: motion'],
  ['cnn-day', 'CNN: daylight'],
  ['cnn-lowlight', 'CNN: low light'],
  ['cnn-multi', 'CNN: multi-condition'],
  ['cnn-thermal', 'CNN: thermal']
];
const opts = (list) => list.map(([value, label]) => ({ value, label }));

export const descriptor = {
  id: 'counter-uas',
  name: 'Counter-UAS Intelligence',
  domain: 'Detection · Tracking evaluation',
  summary: 'Measures how well drones can be detected and tracked across camera, radar, RF and acoustic sensors.',
  fidelity: FIDELITY.ENGINEERING,
  fidelityNote:
    'Targets follow closed-form trajectories and every camera frame is rendered statelessly from the seed, so runs are deterministic. Detection and tracking scores are measured against the simulation\'s own ground truth with standard metrics (precision, recall, HOTA, MOTA, IDF1). 60 project tests and a validation report; all data are synthetic and in-distribution, with no field recordings.',
  engine: { name: 'hhcuas', version: 'published build', runtime: 'Python on Pyodide 0.29 (WebAssembly)' },
  support: {
    initialize: NATIVE,
    configure: EMULATED,
    validate: EMULATED,
    start: NATIVE,
    pause: UNSUPPORTED,
    resume: UNSUPPORTED,
    stop: NATIVE,
    reset: EMULATED,
    step: UNSUPPORTED,
    getState: EMULATED,
    getTelemetry: EMULATED,
    exportResults: NATIVE
  },
  supportNotes: [
    'configure/validate: the engine checks the request when the feed opens; the platform enforces the same seed and duration ranges first, and an engine rejection is reported as a failed start with the engine message.',
    'pause/resume/step: the worker runs the live feed frame after frame without a pause or step command.',
    'reset: the adapter closes the feed; the next start opens a new one with the same request.',
    'Speed: frames are processed as fast as the browser allows, so there is no speed control. Sample time is the simulated camera time.',
    'exportResults: the engine\'s own end-of-feed summary (precision, recall, F1, HOTA, MOTA, IDF1 and track statistics).'
  ],
  frame: { frame: 'sensor bearing' },
  view: { x: 'track_az', y: 'track_el', z: 'track_el', unit: 'deg', legend: 'SENSOR VIEW · AZIMUTH → · ELEVATION ↑ · DEGREES · BEARING OF THE TRACK NEAREST TO TARGET 1', charts: ['track_err', 'dets', 'detect_ms'] },
  templates: [
    { name: 'Daylight, classical detector', description: 'Clear-sky daylight scene with the contrast detector and the gated Kalman tracker. Baseline.', overrides: {} },
    { name: 'Low light, low-light CNN', description: 'Night urban scene with the low-light CNN detector.', overrides: { scenario: 'B', detector: 'cnn-lowlight' } },
    { name: 'False-positive evaluation', description: 'Birds and clutter with no drone-like confusion allowed; watch detections against true targets.', overrides: { scenario: 'G', detector: 'cnn-multi' } }
  ],
  channels: [
    { id: 'targets', label: 'True targets in frame', unit: 'count', group: 'mission', digits: 0, source: 'state' },
    { id: 'dets', label: 'Detections', unit: 'count', group: 'mission', digits: 0, source: 'sensor' },
    { id: 'tracks', label: 'Active tracks', unit: 'count', group: 'mission', digits: 0, source: 'estimate' },
    { id: 'vis', label: 'Target 1 visibility', unit: '%', group: 'mission', digits: 0, source: 'state' },
    { id: 'truth_x', label: 'Target 1 image x', unit: 'px', group: 'position', digits: 1, source: 'state' },
    { id: 'truth_y', label: 'Target 1 image y', unit: 'px', group: 'position', digits: 1, source: 'state' },
    { id: 'track_err', label: 'Nearest track to target 1, centre distance', unit: 'px', group: 'navigation', digits: 2, source: 'derived' },
    { id: 'track_sigma', label: 'Nearest track 1σ', unit: 'px', group: 'navigation', digits: 2, source: 'estimate' },
    { id: 'track_az', label: 'Nearest track azimuth', unit: 'deg', group: 'navigation', digits: 2, source: 'estimate' },
    { id: 'track_el', label: 'Nearest track elevation', unit: 'deg', group: 'navigation', digits: 2, source: 'estimate' },
    { id: 'detect_ms', label: 'Detector compute time', unit: 'ms', group: 'system', digits: 1, source: 'state' },
    { id: 'track_ms', label: 'Tracker compute time', unit: 'ms', group: 'system', digits: 2, source: 'state' },
    { id: 'dropped', label: 'Frame dropped', unit: 'count', group: 'system', digits: 0, source: 'sensor' }
  ],
  parameters: [
    { path: 'scenario', label: 'Scenario', type: 'enum', options: SCENARIOS.map(([value, label]) => ({ value, label: `${value} · ${label}` })), default: 'A', group: 'mission' },
    { path: 'detector', label: 'Detector', type: 'enum', options: opts(DETECTORS), default: 'classical-contrast', group: 'components' },
    { path: 'tracker', label: 'Tracker', type: 'enum', options: opts([['kalman-gated', 'Gated Kalman'], ['sort', 'SORT'], ['bytetrack', 'ByteTrack']]), default: 'kalman-gated', group: 'components' },
    { path: 'enhance', label: 'Image enhancement', type: 'enum', options: opts([['none', 'None'], ['clahe', 'CLAHE'], ['denoise', 'Denoise'], ['denoise+clahe', 'Denoise + CLAHE']]), default: 'none', group: 'sensors' },
    { path: 'duration', label: 'Feed duration', type: 'number', unit: 's', min: 2, max: 30, step: 1, default: 8, group: 'simulation' },
    { path: 'seed', label: 'Random seed', type: 'integer', unit: 'count', min: 1, max: 9999, default: 1, group: 'simulation' }
  ],
  assumptions: [
    'The feed is the scenario\'s first camera with the scenario\'s default conditions (background, lighting, range, speed).',
    '"Nearest track" pairs target 1 with the closest track by box-centre distance in each frame. This pairing is done by the adapter for display; the engine\'s end-of-feed scores use its own evaluation.',
    'Compute-time channels are wall-clock measurements in the browser and are not reproducible; every other channel is deterministic for a given seed.'
  ],
  limitations: [
    'Synthetic, in-distribution imagery only; no field data.',
    'Radar, acoustic and RF sensors are statistical models and are not part of this live camera feed.',
    'Scenario-specific conditions (range, speed, lighting, birds) cannot be changed from the platform; use the Counter-UAS interface.',
    'The camera image itself is not shown in the platform workspace.',
    'No pause, step or speed control in the engine\'s live feed.'
  ]
};

const centre = (b) => [(b.x1 + b.x2) / 2, (b.y1 + b.y2) / 2];

/** Pure mapping from one engine live frame to platform channel values. */
export function mapFrame(f) {
  const truth = f.truth || [];
  const tracks = f.tracks || [];
  const t1 = truth[0];
  let tc = null;
  let near = null;
  let dist = null;
  if (t1) {
    tc = [(t1.bbox[0] + t1.bbox[2]) / 2, (t1.bbox[1] + t1.bbox[3]) / 2];
    for (const tr of tracks) {
      const c = centre(tr);
      const d = Math.hypot(c[0] - tc[0], c[1] - tc[1]);
      if (dist === null || d < dist) {
        dist = d;
        near = tr;
      }
    }
  }
  return {
    targets: truth.length,
    dets: (f.dets || []).length,
    tracks: tracks.length,
    vis: t1 && t1.vis !== null && t1.vis !== undefined ? t1.vis * 100 : null,
    truth_x: tc ? tc[0] : null,
    truth_y: tc ? tc[1] : null,
    track_err: dist,
    track_sigma: near ? near.sigma_px : null,
    track_az: near ? near.az_deg : null,
    track_el: near ? near.el_deg : null,
    detect_ms: f.detect_ms,
    track_ms: f.track_ms,
    dropped: f.dropped ? 1 : 0
  };
}

export function buildParams(c) {
  return { scenario: c.scenario, seed: c.seed, params: { duration_s: c.duration }, detector: c.detector, tracker: c.tracker, enhance: c.enhance };
}

let sidCounter = 0;

export class CounterUasModule extends SimulationModule {
  constructor(context = {}) {
    super(descriptor);
    this.base = (context.projectsBase || '/projects') + '/counter-uas/';
    this.onStatus = context.onStatus || null;
    this.WorkerCtor = context.WorkerCtor;
    this.worker = null;
    this.sid = null;
    this.waiters = [];
    this._clear();
  }

  _clear() {
    this.frame = null;
    this.info = null;
    this.summary = null;
    this.lastT = -1;
    this.trackEvents = 0;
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

  async _initialize() {
    const { worker, ready } = startWorker(this.base + 'engine/worker.js', { onStatus: this.onStatus, WorkerCtor: this.WorkerCtor });
    this.worker = worker;
    const info = (await ready).info || {};
    if (info.version) descriptor.engine.version = String(info.version);
    this.models = info.models || null;
    worker.addEventListener('message', (ev) => this._onMessage(ev.data));
  }

  /** Close the open feed, if any, and wait for the worker's live_end so no late frame reaches the next feed. */
  async _halt() {
    if (this.sid) {
      const ended = this._wait('live_end', 15000);
      this.worker.postMessage({ type: 'live_stop', sid: this.sid });
      await ended;
    }
    this._clear();
  }

  async _configure() {
    await this._halt();
  }

  async _validate(c) {
    const issues = [];
    if (this.models && !this.models.includes(c.detector)) issues.push({ level: 'error', path: 'detector', message: `Detector "${c.detector}" is not in the published engine build (it offers ${this.models.join(', ')}).` });
    if (c.detector === 'cnn-thermal' && c.scenario !== 'H') issues.push({ level: 'warning', path: 'detector', message: 'The thermal CNN was trained on thermal imagery; on a visible-light camera its scores are not meaningful.' });
    if (c.duration > 15) issues.push({ level: 'warning', path: 'duration', message: 'Long feeds take a while: every frame is rendered and processed in the browser.' });
    return issues;
  }

  async _start() {
    this.sid = 'hh-platform-' + ++sidCounter;
    const opened = this._wait('start', 120000);
    this.worker.postMessage({ type: 'live_open', sid: this.sid, params: buildParams(this.config) });
    try {
      this.info = await opened;
    } catch (e) {
      this.sid = null;
      throw e;
    }
  }

  async _stop() {
    await this._halt();
  }
  async _reset() {
    await this._halt();
  }

  _onMessage(m) {
    if (!m) return;
    if (m.type === 'status' && this.onStatus) return void this.onStatus(m.text || '');
    if (m.type === 'live_end' && m.sid === this.sid) {
      const finished = this.summary !== null;
      this.sid = null;
      this._settle('live_end', true);
      if (finished) this.complete();
      return;
    }
    if (m.type !== 'live' || m.sid !== this.sid) return;
    const d = safeParse(m.data);
    if (!d) return;
    if (d.type === 'start') this._settle('start', d);
    else if (d.type === 'error') {
      const err = new Error(typeof d.error === 'string' ? d.error : JSON.stringify(d.error));
      const waiting = this.waiters.length > 0;
      this.sid = null; // the worker follows an error with live_end and keeps no feed open
      this._settle(null, null, err);
      if (!waiting) this._fail(err).catch(() => {});
    } else if (d.type === 'frame') {
      if (!(d.t > this.lastT)) return;
      this.lastT = d.t;
      const { jpeg, ...rest } = d; // the image is not kept: the platform does not display it
      this.frame = rest;
      this.emitSample(d.t, mapFrame(d));
      for (const e of d.new_events || []) {
        const kind = String(e.kind || e.type || e.event || 'track').toUpperCase();
        this.emitEvent(d.t, /lost|switch|drop/i.test(kind) ? 'warn' : 'info', kind, `Track ${e.id === undefined ? '' : e.id} ${String(e.kind || e.type || e.event || 'event')}` + (e.frame !== undefined ? ` at frame ${e.frame}` : ''));
      }
    } else if (d.type === 'end') {
      this.summary = d.summary || {};
      const s = this.summary;
      const p = (v) => (Number.isFinite(v) ? v.toFixed(3) : 'n/a');
      this.emitEvent(this.lastT, 'info', 'SUMMARY', `Engine evaluation over ${d.frames} frames: precision ${p(s.precision)}, recall ${p(s.recall)}, HOTA ${p(s.hota)}, MOTA ${p(s.mota)}, IDF1 ${p(s.idf1)}, identity switches ${s.id_switches}`);
    }
  }

  async _getState() {
    const f = this.frame;
    if (!f) return this.info ? { phase: this.info.scenario } : {};
    const i = this.info || {};
    return {
      mode: `${i.sensor || 'camera'} · ${i.detector || ''}`,
      phase: `frame ${f.idx + 1} of ${i.frames || '?'}`,
      sensor: { id: i.sensor, kind: i.sensor_kind, fps: i.fps, width: i.width, height: i.height, hfov_deg: i.hfov_deg, az_deg: i.az_deg, el_deg: i.el_deg },
      conditions: i.conditions || null,
      tracks: f.tracks,
      truth: f.truth
    };
  }

  async _getTelemetry() {
    return this.frame ? { t: this.frame.t, ...mapFrame(this.frame) } : null;
  }

  async _exportResults() {
    if (!this.info) return null;
    const i = this.info;
    return { scenario: i.scenario, sensor: i.sensor, sensor_kind: i.sensor_kind, detector: i.detector, tracker: i.tracker, frames: i.frames, fps: i.fps, conditions: i.conditions, evaluation: this.summary };
  }

  async _dispose() {
    if (this.worker) this.worker.terminate();
    this.worker = null;
    this._settle(null, null, new Error('The session was closed'));
  }
}
