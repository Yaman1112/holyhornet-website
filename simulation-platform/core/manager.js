// Simulation Management Engine: module registry and run sessions.
//
// A session owns one module instance plus everything recorded from it: the telemetry store, the
// event log and the lifecycle history. The UI never talks to an engine directly; it calls the
// session, and reads `session.telemetry` / `session.latest` on its own render clock, so rendering
// rate and simulation rate are independent.

import { TelemetryStore } from './telemetry.js';
import { LIFECYCLE, checkDescriptor } from './contract.js';
import { validateParameterSpecs, validateConfig, findNonFinite, newId } from './scenario.js';
import { analyseRun } from './analysis.js';

export const PLATFORM_VERSION = '0.7.0';
export const RUN_SCHEMA = 'hh.run/1';

export class SimulationSession {
  /**
   * @param {import('./contract.js').SimulationModule} module
   * @param {{capacity?:number, now?:()=>number}} [opts]
   */
  constructor(module, opts = {}) {
    this.module = module;
    this.descriptor = module.descriptor;
    this.now = opts.now || (() => Date.now());
    this.telemetry = new TelemetryStore(this.descriptor.channels, { capacity: opts.capacity });
    this.events = [];
    this.lifecycleLog = [];
    this.latest = null; // last sample {t, ...values}
    this.recording = true;
    this.scenario = null;
    this.startedAt = null;
    this.finishedAt = null;
    this.progress = null;
    this.revision = 0; // bumps on every change; cheap dirty check for the UI
    this.listeners = new Map();
    module.sink = (msg) => this._receive(msg);
  }

  on(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
    return () => this.listeners.get(type).delete(fn);
  }

  _notify(type, payload) {
    const set = this.listeners.get(type);
    if (set) for (const fn of set) fn(payload);
  }

  _receive(msg) {
    this.revision += 1;
    if (msg.type === 'sample') {
      this.latest = { t: msg.t, ...msg.values };
      if (this.recording) this.telemetry.append(msg.t, msg.values);
    } else if (msg.type === 'event') {
      const e = msg.event;
      if (!Number.isFinite(e.t)) e.t = this.module.simTime;
      this.events.push(e);
      if (this.events.length > 5000) this.events.splice(0, this.events.length - 5000);
      this._notify('event', e);
    } else if (msg.type === 'lifecycle') {
      this.lifecycleLog.push({ from: msg.from, to: msg.to, t: msg.t, wall: this.now() });
      if (msg.to === LIFECYCLE.RUNNING && this.startedAt === null) this.startedAt = this.now();
      if ([LIFECYCLE.COMPLETED, LIFECYCLE.STOPPED, LIFECYCLE.FAILED].includes(msg.to)) this.finishedAt = this.now();
      this._notify('lifecycle', msg);
    } else if (msg.type === 'progress') {
      this.progress = msg;
      this._notify('progress', msg);
    }
  }

  get lifecycle() {
    return this.module.lifecycle;
  }

  /** Platform-side validation (types, bounds, finiteness) before the engine sees the config. */
  checkConfig(config) {
    const issues = validateConfig(this.descriptor.parameters, config);
    for (const p of findNonFinite(config)) issues.push({ level: 'error', path: p, message: `${p} is not a finite number` });
    return issues;
  }

  async configure(config, scenario = null) {
    const issues = this.checkConfig(config);
    if (issues.some((i) => i.level === 'error')) {
      const err = new Error('Configuration is not valid: ' + issues.map((i) => i.message).join('; '));
      err.name = 'ValidationError';
      err.issues = issues;
      throw err;
    }
    this._clear();
    this.scenario = scenario;
    await this.module.configure(JSON.parse(JSON.stringify(config)));
  }

  _clear() {
    this.telemetry.clear();
    this.events.length = 0;
    this.lifecycleLog.length = 0;
    this.latest = null;
    this.startedAt = null;
    this.finishedAt = null;
    this.progress = null;
    this.revision += 1;
  }

  validate() {
    return this.module.validate();
  }
  start() {
    return this.module.start();
  }
  pause() {
    return this.module.pause();
  }
  resume() {
    return this.module.resume();
  }
  stop() {
    return this.module.stop();
  }
  step(n) {
    return this.module.step(n);
  }
  async reset() {
    await this.module.reset();
    this._clear();
  }
  getState() {
    return this.module.getState();
  }

  setRecording(on) {
    this.recording = Boolean(on);
    this.revision += 1;
  }

  /** Freeze what has been recorded into a self-contained, JSON-safe run record. */
  async buildRun({ label = null } = {}) {
    let engineSummary = null;
    if (this.module.supports('exportResults')) {
      try {
        engineSummary = await this.module.exportResults('summary');
      } catch (e) {
        this.events.push({ t: this.module.simTime, severity: 'warn', code: 'EXPORT_FAILED', message: 'Engine summary could not be read: ' + e.message, data: null });
      }
    }
    const d = this.descriptor;
    const events = this.events.map((e) => ({ ...e }));
    const run = {
      schema: RUN_SCHEMA,
      id: newId('run'),
      label,
      platformVersion: PLATFORM_VERSION,
      moduleId: d.id,
      moduleName: d.name,
      engine: d.engine,
      fidelity: d.fidelity,
      fidelityNote: d.fidelityNote,
      assumptions: d.assumptions,
      limitations: d.limitations,
      frame: d.frame || null,
      scenario: this.scenario ? { id: this.scenario.id, name: this.scenario.name, revision: this.scenario.revision, description: this.scenario.description } : null,
      config: JSON.parse(JSON.stringify(this.module.config)),
      startedAt: this.startedAt ? new Date(this.startedAt).toISOString() : null,
      finishedAt: this.finishedAt ? new Date(this.finishedAt).toISOString() : null,
      wallDuration: this.startedAt && this.finishedAt ? (this.finishedAt - this.startedAt) / 1000 : null,
      outcome: this.module.lifecycle,
      error: this.module.error ? this.module.error.message : null,
      simDuration: this.telemetry.length ? this.telemetry.tEnd - this.telemetry.tStart : 0,
      telemetry: this.telemetry.toJSON(),
      events,
      lifecycle: this.lifecycleLog.slice(),
      analysis: analyseRun(this.telemetry, events),
      engineSummary: sanitize(engineSummary)
    };
    return run;
  }

  async dispose() {
    await this.module.dispose();
    this.listeners.clear();
  }
}

/** Replace non-finite numbers with null anywhere in a JSON-like value (engine summaries are untrusted). */
export function sanitize(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) return value.map(sanitize);
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value)) out[k] = sanitize(value[k]);
    return out;
  }
  return value === undefined ? null : value;
}

export class SimulationManager {
  constructor() {
    this.entries = new Map();
  }

  /**
   * @param {import('./contract.js').ModuleDescriptor} descriptor
   * @param {(context:Object)=>import('./contract.js').SimulationModule} factory
   */
  register(descriptor, factory) {
    const issues = [...checkDescriptor(descriptor)];
    if (!issues.length) issues.push(...validateParameterSpecs(descriptor.parameters));
    if (issues.length) throw new Error(`Module "${descriptor.id}" cannot be registered: ${issues.join('; ')}`);
    if (this.entries.has(descriptor.id)) throw new Error(`Module "${descriptor.id}" is already registered`);
    this.entries.set(descriptor.id, { descriptor, factory });
  }

  has(id) {
    return this.entries.has(id);
  }

  descriptors() {
    return [...this.entries.values()].map((e) => e.descriptor);
  }

  /** Create and initialize a session. `context` reaches the adapter (base URL, status callback). */
  async createSession(id, context = {}, opts = {}) {
    const entry = this.entries.get(id);
    if (!entry) throw new Error(`Unknown simulation module "${id}"`);
    const module = entry.factory(context);
    const session = new SimulationSession(module, opts);
    await module.initialize(context);
    return session;
  }
}
