// Scenario model, parameter validation and the scenario/run stores.
//
// A scenario is a named, versioned configuration of one module: everything needed to reproduce a
// run (parameters, environment, mission, seed). Scenarios are plain JSON so they can be saved,
// duplicated, compared, exported and imported.

import { isKnownUnit } from './units.js';

export const SCENARIO_SCHEMA = 'hh.scenario/1';

/**
 * @typedef {Object} ParameterSpec
 * @property {string} path      dotted path in the config object, e.g. "environment.wind_speed"
 * @property {string} label
 * @property {'number'|'integer'|'boolean'|'enum'|'string'} type
 * @property {string} [unit]    unit of the stored value (numbers only)
 * @property {number} [min]     inclusive lower bound
 * @property {number} [max]     inclusive upper bound
 * @property {number} [step]
 * @property {Array<{value:any,label:string}>} [options]  for enum
 * @property {any} default
 * @property {string} group     aircraft | components | sensors | flight | environment | mission | simulation
 * @property {string} [help]
 */

export const PARAM_GROUPS = [
  ['aircraft', 'Aircraft configuration'],
  ['components', 'Components'],
  ['sensors', 'Sensors'],
  ['flight', 'Flight parameters'],
  ['environment', 'Environment'],
  ['mission', 'Mission configuration'],
  ['simulation', 'Simulation settings']
];

export function getPath(obj, path) {
  let cur = obj;
  for (const key of path.split('.')) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = cur[key];
  }
  return cur;
}

export function setPath(obj, path, value) {
  const keys = path.split('.');
  let cur = obj;
  for (let i = 0; i < keys.length - 1; i += 1) {
    const k = keys[i];
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') throw new Error('Illegal parameter path');
    if (cur[k] === null || typeof cur[k] !== 'object') cur[k] = {};
    cur = cur[k];
  }
  const last = keys[keys.length - 1];
  if (last === '__proto__' || last === 'constructor' || last === 'prototype') throw new Error('Illegal parameter path');
  cur[last] = value;
  return obj;
}

export function validateParameterSpecs(specs) {
  const issues = [];
  const seen = new Set();
  for (const p of specs) {
    if (!p.path || !/^[a-zA-Z_][\w]*(\.[a-zA-Z_][\w]*)*$/.test(p.path)) issues.push(`Parameter path "${p.path}" is not valid`);
    if (seen.has(p.path)) issues.push(`Duplicate parameter "${p.path}"`);
    seen.add(p.path);
    if (!p.label) issues.push(`Parameter "${p.path}" has no label`);
    if (!['number', 'integer', 'boolean', 'enum', 'string'].includes(p.type)) issues.push(`Parameter "${p.path}" has unknown type "${p.type}"`);
    if (p.unit && !isKnownUnit(p.unit)) issues.push(`Parameter "${p.path}" uses unknown unit "${p.unit}"`);
    if (p.type === 'enum' && (!Array.isArray(p.options) || p.options.length === 0)) issues.push(`Parameter "${p.path}" needs options`);
    if (p.default === undefined) issues.push(`Parameter "${p.path}" has no default`);
    if (!PARAM_GROUPS.some(([g]) => g === p.group)) issues.push(`Parameter "${p.path}" has unknown group "${p.group}"`);
  }
  return issues;
}

export function defaultConfig(specs) {
  const cfg = {};
  for (const p of specs) setPath(cfg, p.path, structuredCloneSafe(p.default));
  return cfg;
}

function structuredCloneSafe(v) {
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}

/** Check one value against its spec. Returns an issue or null. */
export function checkValue(spec, value) {
  const at = spec.path;
  const err = (message) => ({ level: 'error', path: at, message: `${spec.label}: ${message}` });
  if (value === undefined || value === null || value === '') return err('a value is required');
  switch (spec.type) {
    case 'number':
    case 'integer': {
      if (typeof value !== 'number' || Number.isNaN(value)) return err('must be a number');
      if (!Number.isFinite(value)) return err('must be finite');
      if (spec.type === 'integer' && !Number.isInteger(value)) return err('must be a whole number');
      const u = spec.unit && spec.unit !== '1' && spec.unit !== 'count' ? ' ' + spec.unit : '';
      if (spec.min !== undefined && value < spec.min) return err(`must be at least ${spec.min}${u} (got ${value})`);
      if (spec.max !== undefined && value > spec.max) return err(`must be at most ${spec.max}${u} (got ${value})`);
      return null;
    }
    case 'boolean':
      return typeof value === 'boolean' ? null : err('must be on or off');
    case 'enum':
      return spec.options.some((o) => o.value === value) ? null : err(`"${value}" is not one of the options`);
    case 'string':
      return typeof value === 'string' ? null : err('must be text');
    default:
      return err('unknown parameter type');
  }
}

/** Validate a whole config against the module's parameter specs (boundary, type and finiteness checks). */
export function validateConfig(specs, config) {
  const issues = [];
  for (const spec of specs) {
    const issue = checkValue(spec, getPath(config, spec.path));
    if (issue) issues.push(issue);
  }
  return issues;
}

/** Any non-finite number anywhere in a JSON-like value; returns the offending paths. */
export function findNonFinite(value, path = '', out = []) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) out.push(path || '(root)');
  } else if (Array.isArray(value)) {
    for (let i = 0; i < value.length && out.length < 50; i += 1) findNonFinite(value[i], `${path}[${i}]`, out);
  } else if (value && typeof value === 'object') {
    for (const k of Object.keys(value)) {
      if (out.length >= 50) break;
      findNonFinite(value[k], path ? `${path}.${k}` : k, out);
    }
  }
  return out;
}

let counter = 0;
export function newId(prefix) {
  counter = (counter + 1) % 0xffff;
  const rnd = Math.floor(Math.random() * 0xffffff).toString(36);
  return `${prefix}_${Date.now().toString(36)}${counter.toString(36)}${rnd}`;
}

export function createScenario({ moduleId, name, description = '', config, seed = null, template = false, parentId = null }) {
  if (!moduleId) throw new Error('A scenario needs a moduleId');
  if (!name || !String(name).trim()) throw new Error('A scenario needs a name');
  const bad = findNonFinite(config);
  if (bad.length) throw new Error('Scenario config contains non-finite numbers at ' + bad.join(', '));
  const now = new Date().toISOString();
  return {
    schema: SCENARIO_SCHEMA,
    id: newId('scn'),
    moduleId,
    name: String(name).trim(),
    description,
    config: structuredCloneSafe(config),
    seed,
    template,
    parentId,
    createdAt: now,
    updatedAt: now,
    revision: 1
  };
}

/** Flat list of differences between two configs: [{path, a, b}]. */
export function diffConfigs(a, b, path = '', out = []) {
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  if (isObj(a) && isObj(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of [...keys].sort()) diffConfigs(a[k], b[k], path ? `${path}.${k}` : k, out);
  } else if (JSON.stringify(a) !== JSON.stringify(b)) {
    out.push({ path, a: a === undefined ? null : a, b: b === undefined ? null : b });
  }
  return out;
}

// ---- storage ------------------------------------------------------------------------------------
// Stores take an async key-value backend so the same code runs on localStorage / IndexedDB in the
// browser and on a Map in tests.

export class MemoryBackend {
  constructor() {
    this.map = new Map();
  }
  async get(key) {
    return this.map.has(key) ? JSON.parse(this.map.get(key)) : null;
  }
  async set(key, value) {
    this.map.set(key, JSON.stringify(value));
  }
  async delete(key) {
    this.map.delete(key);
  }
  async keys(prefix = '') {
    return [...this.map.keys()].filter((k) => k.startsWith(prefix));
  }
}

export class ScenarioStore {
  constructor(backend, prefix = 'hh.scn.') {
    this.backend = backend;
    this.prefix = prefix;
  }

  async list(moduleId) {
    const keys = await this.backend.keys(this.prefix);
    const all = (await Promise.all(keys.map((k) => this.backend.get(k)))).filter(Boolean);
    return all.filter((s) => !moduleId || s.moduleId === moduleId).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  }

  async get(id) {
    return this.backend.get(this.prefix + id);
  }

  async save(scenario) {
    if (scenario.schema !== SCENARIO_SCHEMA) throw new Error(`Unsupported scenario schema "${scenario.schema}"`);
    const bad = findNonFinite(scenario.config);
    if (bad.length) throw new Error('Scenario config contains non-finite numbers at ' + bad.join(', '));
    const existing = await this.get(scenario.id);
    const next = { ...scenario, updatedAt: new Date().toISOString(), revision: existing ? (existing.revision || 1) + 1 : scenario.revision || 1 };
    await this.backend.set(this.prefix + next.id, next);
    return next;
  }

  async duplicate(id, name) {
    const src = await this.get(id);
    if (!src) throw new Error('Scenario not found');
    const copy = createScenario({
      moduleId: src.moduleId,
      name: name || `${src.name} (copy)`,
      description: src.description,
      config: src.config,
      seed: src.seed,
      parentId: src.id
    });
    await this.backend.set(this.prefix + copy.id, copy);
    return copy;
  }

  async remove(id) {
    await this.backend.delete(this.prefix + id);
  }

  /** Accepts a scenario exported by this platform; returns the stored copy under a new id. */
  async importScenario(obj) {
    if (!obj || obj.schema !== SCENARIO_SCHEMA) throw new Error('This file is not a HolyHornet scenario (hh.scenario/1)');
    const copy = createScenario({ moduleId: obj.moduleId, name: obj.name, description: obj.description || '', config: obj.config, seed: obj.seed === undefined ? null : obj.seed });
    await this.backend.set(this.prefix + copy.id, copy);
    return copy;
  }
}

/** Run records can be large; the index (without samples) is kept separately so lists stay cheap. */
export class RunStore {
  constructor(backend, prefix = 'hh.run.') {
    this.backend = backend;
    this.prefix = prefix;
  }

  static summaryOf(run) {
    return {
      id: run.id,
      moduleId: run.moduleId,
      moduleName: run.moduleName,
      scenarioId: run.scenario ? run.scenario.id : null,
      scenarioName: run.scenario ? run.scenario.name : null,
      startedAt: run.startedAt,
      outcome: run.outcome,
      simDuration: run.simDuration,
      samples: run.telemetry.stats.samples,
      anomalies: run.analysis ? run.analysis.anomalies.length : 0,
      label: run.label || null
    };
  }

  async save(run) {
    await this.backend.set(this.prefix + 'data.' + run.id, run);
    await this.backend.set(this.prefix + 'idx.' + run.id, RunStore.summaryOf(run));
  }

  async list(moduleId) {
    const keys = await this.backend.keys(this.prefix + 'idx.');
    const all = (await Promise.all(keys.map((k) => this.backend.get(k)))).filter(Boolean);
    return all.filter((r) => !moduleId || r.moduleId === moduleId).sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
  }

  async get(id) {
    return this.backend.get(this.prefix + 'data.' + id);
  }

  async remove(id) {
    await this.backend.delete(this.prefix + 'data.' + id);
    await this.backend.delete(this.prefix + 'idx.' + id);
  }
}
