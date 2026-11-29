// The standard simulation module contract.
//
// Every simulator on the platform, whatever its engine (Python on Pyodide, a FastAPI service, native
// JavaScript), is driven through one interface:
//
//   initialize()  configure(config)  validate()  start()  pause()  resume()  stop()  reset()
//   step(n)  getState()  getTelemetry()  exportResults(format)
//
// An adapter extends SimulationModule and implements the underscore hooks. The base class owns the
// lifecycle state machine, so illegal transitions fail identically for every module, and it records
// which verbs the underlying engine supports natively, emulates, or cannot do at all. Nothing is
// faked: a verb an engine cannot perform is reported as unsupported in the descriptor and throws.

export const LIFECYCLE = Object.freeze({
  CREATED: 'created',
  INITIALIZED: 'initialized',
  CONFIGURED: 'configured',
  READY: 'ready',
  RUNNING: 'running',
  PAUSED: 'paused',
  COMPLETED: 'completed',
  STOPPED: 'stopped',
  FAILED: 'failed'
});

const L = LIFECYCLE;

/** verb -> lifecycle states from which it may be called */
export const TRANSITIONS = Object.freeze({
  initialize: [L.CREATED],
  configure: [L.INITIALIZED, L.CONFIGURED, L.READY, L.COMPLETED, L.STOPPED, L.FAILED],
  validate: [L.CONFIGURED, L.READY],
  start: [L.READY],
  pause: [L.RUNNING],
  resume: [L.PAUSED],
  step: [L.READY, L.PAUSED],
  stop: [L.RUNNING, L.PAUSED],
  reset: [L.CONFIGURED, L.READY, L.RUNNING, L.PAUSED, L.COMPLETED, L.STOPPED, L.FAILED]
});

export const VERBS = Object.freeze([
  'initialize',
  'configure',
  'validate',
  'start',
  'pause',
  'resume',
  'stop',
  'reset',
  'step',
  'getState',
  'getTelemetry',
  'exportResults'
]);

/** How an adapter provides a verb. */
export const SUPPORT = Object.freeze({
  NATIVE: 'native', // the engine does it
  EMULATED: 'emulated', // the adapter does it on top of the engine (documented in the descriptor notes)
  UNSUPPORTED: 'unsupported' // not available for this module; calling it throws
});

/** Model fidelity classes shown on every module, run and report. */
export const FIDELITY = Object.freeze({
  VALIDATED: 'validated', // compared against analytical solutions or reference data, results published
  ENGINEERING: 'engineering', // engineering approximation with documented assumptions
  EDUCATIONAL: 'educational', // simplified model for understanding, not for design decisions
  EXPERIMENTAL: 'experimental' // research or AI-generated model, unvalidated
});

export const FIDELITY_LABEL = Object.freeze({
  validated: 'Physically validated model',
  engineering: 'Engineering approximation',
  educational: 'Simplified educational model',
  experimental: 'Experimental model'
});

export class LifecycleError extends Error {
  constructor(message, detail) {
    super(message);
    this.name = 'LifecycleError';
    this.detail = detail;
  }
}

export class ValidationError extends Error {
  constructor(issues) {
    super('Configuration is not valid: ' + issues.filter((i) => i.level === 'error').map((i) => i.message).join('; '));
    this.name = 'ValidationError';
    this.issues = issues;
  }
}

/**
 * @typedef {Object} ModuleDescriptor
 * @property {string} id                 slug, equal to the /projects/<id>/ path
 * @property {string} name
 * @property {string} domain             e.g. "Flight dynamics", "Mission systems"
 * @property {string} summary
 * @property {string} fidelity           one of FIDELITY
 * @property {string} fidelityNote       what the class rests on (validation report, tests, or nothing)
 * @property {{name:string, version:string, runtime:string}} engine
 * @property {Record<string,string>} support   verb -> SUPPORT
 * @property {string[]} [supportNotes]
 * @property {import('./telemetry.js').ChannelSpec[]} channels
 * @property {Object[]} parameters       configurable parameters (see scenario.js ParameterSpec)
 * @property {string[]} assumptions
 * @property {string[]} limitations
 * @property {{frame:string, origin?:Object}} [frame]  frame of the pose channels
 */

export class SimulationModule {
  /** @param {ModuleDescriptor} descriptor */
  constructor(descriptor) {
    this.descriptor = descriptor;
    this.lifecycle = L.CREATED;
    this.config = null;
    this.lastValidation = null;
    this.error = null;
    this.stepCount = 0;
    this.simTime = 0;
    /** set by the manager: receives {type:'sample'|'event'|'lifecycle'|'progress', ...} */
    this.sink = null;
  }

  supports(verb) {
    const s = this.descriptor.support[verb];
    return s === SUPPORT.NATIVE || s === SUPPORT.EMULATED;
  }

  _guard(verb) {
    if (this.descriptor.support[verb] === SUPPORT.UNSUPPORTED) {
      throw new LifecycleError(`${this.descriptor.name} does not support ${verb}()`, { verb, reason: 'unsupported' });
    }
    const allowed = TRANSITIONS[verb];
    if (allowed && !allowed.includes(this.lifecycle)) {
      throw new LifecycleError(`${verb}() is not allowed while the simulation is ${this.lifecycle}`, {
        verb,
        lifecycle: this.lifecycle,
        allowed
      });
    }
  }

  _set(state) {
    if (this.lifecycle === state) return;
    const from = this.lifecycle;
    this.lifecycle = state;
    this._emit({ type: 'lifecycle', from, to: state, t: this.simTime });
  }

  _emit(msg) {
    if (this.sink) this.sink(msg);
  }

  /** Adapters call these from their engine callbacks. */
  emitSample(t, values) {
    this.simTime = t;
    this._emit({ type: 'sample', t, values });
  }

  emitEvent(t, severity, code, message, data) {
    this._emit({ type: 'event', event: { t, severity, code, message, data: data === undefined ? null : data } });
  }

  async _fail(err) {
    this.error = err instanceof Error ? err : new Error(String(err));
    this._set(L.FAILED);
    this.emitEvent(this.simTime, 'critical', 'ENGINE_ERROR', this.error.message);
    throw this.error;
  }

  async initialize(context = {}) {
    this._guard('initialize');
    try {
      await this._initialize(context);
    } catch (e) {
      return this._fail(e);
    }
    this._set(L.INITIALIZED);
  }

  async configure(config) {
    this._guard('configure');
    this.config = config;
    this.lastValidation = null;
    try {
      await this._configure(config);
    } catch (e) {
      return this._fail(e);
    }
    this.stepCount = 0;
    this.simTime = 0;
    this.error = null;
    this._set(L.CONFIGURED);
  }

  /** @returns {Promise<{ok:boolean, issues:{level:'error'|'warning', path:string, message:string}[]}>} */
  async validate() {
    this._guard('validate');
    let issues;
    try {
      issues = (await this._validate(this.config)) || [];
    } catch (e) {
      return this._fail(e);
    }
    const ok = !issues.some((i) => i.level === 'error');
    this.lastValidation = { ok, issues };
    this._set(ok ? L.READY : L.CONFIGURED);
    return this.lastValidation;
  }

  async start() {
    if (this.lifecycle === L.CONFIGURED) {
      const v = await this.validate();
      if (!v.ok) throw new ValidationError(v.issues);
    }
    this._guard('start');
    this._set(L.RUNNING);
    try {
      await this._start();
    } catch (e) {
      return this._fail(e);
    }
  }

  async pause() {
    this._guard('pause');
    try {
      await this._pause();
    } catch (e) {
      return this._fail(e);
    }
    this._set(L.PAUSED);
  }

  async resume() {
    this._guard('resume');
    this._set(L.RUNNING);
    try {
      await this._resume();
    } catch (e) {
      return this._fail(e);
    }
  }

  async stop() {
    this._guard('stop');
    try {
      await this._stop();
    } catch (e) {
      return this._fail(e);
    }
    this._set(L.STOPPED);
  }

  async reset() {
    this._guard('reset');
    try {
      await this._reset();
    } catch (e) {
      return this._fail(e);
    }
    this.stepCount = 0;
    this.simTime = 0;
    this.error = null;
    this.lastValidation = null;
    this._set(L.CONFIGURED);
  }

  /** Advance n engine steps while ready or paused. Leaves the module paused (or completed). */
  async step(n = 1) {
    if (this.lifecycle === L.CONFIGURED) {
      const v = await this.validate();
      if (!v.ok) throw new ValidationError(v.issues);
    }
    this._guard('step');
    if (!Number.isInteger(n) || n < 1) throw new LifecycleError('step(n) needs a positive integer');
    let done;
    try {
      done = await this._step(n);
    } catch (e) {
      return this._fail(e);
    }
    this.stepCount += n;
    this._set(done ? L.COMPLETED : L.PAUSED);
  }

  /** Called by adapters when the engine reaches the end of the run on its own. */
  complete() {
    if (this.lifecycle === L.RUNNING || this.lifecycle === L.PAUSED) this._set(L.COMPLETED);
  }

  async getState() {
    const extra = this.lifecycle === L.CREATED ? {} : (await this._getState()) || {};
    return {
      moduleId: this.descriptor.id,
      lifecycle: this.lifecycle,
      t: this.simTime,
      step: this.stepCount,
      error: this.error ? this.error.message : null,
      ...extra
    };
  }

  /** Latest values straight from the engine (the manager's TelemetryStore holds the history). */
  async getTelemetry() {
    return this._getTelemetry();
  }

  async exportResults(format = 'json') {
    if (this.descriptor.support.exportResults === SUPPORT.UNSUPPORTED) {
      throw new LifecycleError(`${this.descriptor.name} does not support exportResults()`);
    }
    return this._exportResults(format);
  }

  async dispose() {
    try {
      await this._dispose();
    } finally {
      this.sink = null;
    }
  }

  // ---- hooks for adapters -------------------------------------------------------------------
  async _initialize() {}
  async _configure() {}
  async _validate() {
    return [];
  }
  async _start() {
    throw new LifecycleError('start() is not implemented by this adapter');
  }
  async _pause() {}
  async _resume() {}
  async _stop() {}
  async _reset() {}
  async _step() {
    throw new LifecycleError('step() is not implemented by this adapter');
  }
  async _getState() {
    return {};
  }
  async _getTelemetry() {
    return null;
  }
  async _exportResults() {
    return null;
  }
  async _dispose() {}
}

/** Static checks every module descriptor must pass before it is registered. */
export function checkDescriptor(d) {
  const issues = [];
  const need = ['id', 'name', 'domain', 'summary', 'fidelity', 'fidelityNote', 'engine', 'support', 'channels', 'parameters', 'assumptions', 'limitations'];
  for (const k of need) if (d[k] === undefined || d[k] === null) issues.push(`descriptor.${k} is missing`);
  if (issues.length) return issues;
  if (!/^[a-z0-9-]+$/.test(d.id)) issues.push('descriptor.id must be a slug');
  if (!Object.values(FIDELITY).includes(d.fidelity)) issues.push(`descriptor.fidelity "${d.fidelity}" is not a fidelity class`);
  if (!d.fidelityNote) issues.push('descriptor.fidelityNote must say what the fidelity class rests on');
  for (const v of VERBS) {
    if (!Object.values(SUPPORT).includes(d.support[v])) issues.push(`descriptor.support.${v} must be native, emulated or unsupported`);
  }
  if (!Array.isArray(d.limitations) || d.limitations.length === 0) issues.push('descriptor.limitations must list at least one known limitation');
  if (!Array.isArray(d.assumptions)) issues.push('descriptor.assumptions must be an array');
  return issues;
}
