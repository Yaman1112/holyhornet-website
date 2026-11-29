// Units and quantities for the HolyHornet simulation platform.
//
// Every telemetry channel and every numeric scenario parameter declares a unit from this registry.
// Internally the platform stores SI base values (the `si` unit of each quantity); conversion happens
// only at the edges (adapters reading an engine that reports km/h, the UI showing knots).
//
// A unit is  value_SI = value * factor + offset.

/** @typedef {{quantity:string, factor:number, offset?:number, label?:string}} UnitDef */

/** @type {Record<string, UnitDef>} */
export const UNITS = {
  // time
  s: { quantity: 'time', factor: 1 },
  ms: { quantity: 'time', factor: 1e-3 },
  min: { quantity: 'time', factor: 60 },
  h: { quantity: 'time', factor: 3600 },
  // length
  m: { quantity: 'length', factor: 1 },
  mm: { quantity: 'length', factor: 1e-3 },
  cm: { quantity: 'length', factor: 1e-2 },
  km: { quantity: 'length', factor: 1e3 },
  ft: { quantity: 'length', factor: 0.3048 },
  NM: { quantity: 'length', factor: 1852 },
  // speed
  'm/s': { quantity: 'speed', factor: 1 },
  'km/h': { quantity: 'speed', factor: 1 / 3.6 },
  kt: { quantity: 'speed', factor: 1852 / 3600 },
  'ft/min': { quantity: 'speed', factor: 0.3048 / 60 },
  // acceleration
  'm/s2': { quantity: 'acceleration', factor: 1 },
  g: { quantity: 'acceleration', factor: 9.80665 },
  // angle
  rad: { quantity: 'angle', factor: 1 },
  deg: { quantity: 'angle', factor: Math.PI / 180 },
  // angular rate
  'rad/s': { quantity: 'angular_rate', factor: 1 },
  'deg/s': { quantity: 'angular_rate', factor: Math.PI / 180 },
  rpm: { quantity: 'angular_rate', factor: (2 * Math.PI) / 60 },
  // frequency
  Hz: { quantity: 'frequency', factor: 1 },
  // mass
  kg: { quantity: 'mass', factor: 1 },
  g_mass: { quantity: 'mass', factor: 1e-3, label: 'g' },
  // force / torque
  N: { quantity: 'force', factor: 1 },
  kgf: { quantity: 'force', factor: 9.80665 },
  'N·m': { quantity: 'torque', factor: 1 },
  // pressure / density / temperature
  Pa: { quantity: 'pressure', factor: 1 },
  hPa: { quantity: 'pressure', factor: 100 },
  'kg/m3': { quantity: 'density', factor: 1 },
  K: { quantity: 'temperature', factor: 1 },
  degC: { quantity: 'temperature', factor: 1, offset: 273.15, label: '°C' },
  // electrical
  V: { quantity: 'voltage', factor: 1 },
  A: { quantity: 'current', factor: 1 },
  W: { quantity: 'power', factor: 1 },
  kW: { quantity: 'power', factor: 1e3 },
  J: { quantity: 'energy', factor: 1 },
  Wh: { quantity: 'energy', factor: 3600 },
  C: { quantity: 'charge', factor: 1 },
  'A·h': { quantity: 'charge', factor: 3600 },
  'mA·h': { quantity: 'charge', factor: 3.6 },
  ohm: { quantity: 'resistance', factor: 1, label: 'Ω' },
  // dimensionless
  '1': { quantity: 'ratio', factor: 1, label: '' },
  '%': { quantity: 'ratio', factor: 0.01 },
  count: { quantity: 'count', factor: 1, label: '' },
  px: { quantity: 'image_length', factor: 1 },
  'J/kg': { quantity: 'specific_energy', factor: 1 },
  dB: { quantity: 'level', factor: 1 },
  dBm: { quantity: 'level_power', factor: 1 }
};

/** SI (storage) unit for each quantity. */
export const SI_UNIT = Object.fromEntries(
  Object.entries(UNITS)
    .filter(([, u]) => u.factor === 1 && !u.offset)
    .map(([name, u]) => [u.quantity, name])
);

export class UnitError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UnitError';
  }
}

export function isKnownUnit(unit) {
  return Object.prototype.hasOwnProperty.call(UNITS, unit);
}

export function unitLabel(unit) {
  const u = UNITS[unit];
  if (!u) return unit;
  return u.label !== undefined ? u.label : unit;
}

export function quantityOf(unit) {
  const u = UNITS[unit];
  if (!u) throw new UnitError(`Unknown unit "${unit}"`);
  return u.quantity;
}

/** Convert a value between two units of the same quantity. Throws on unknown or incompatible units. */
export function convert(value, from, to) {
  if (from === to) return value;
  const a = UNITS[from];
  const b = UNITS[to];
  if (!a) throw new UnitError(`Unknown unit "${from}"`);
  if (!b) throw new UnitError(`Unknown unit "${to}"`);
  if (a.quantity !== b.quantity) {
    throw new UnitError(`Cannot convert ${from} (${a.quantity}) to ${to} (${b.quantity})`);
  }
  const si = value * a.factor + (a.offset || 0);
  return (si - (b.offset || 0)) / b.factor;
}

export function toSI(value, unit) {
  return convert(value, unit, SI_UNIT[quantityOf(unit)]);
}

/** Wrap an angle to (-pi, pi]. */
export function wrapPi(a) {
  let x = (a + Math.PI) % (2 * Math.PI);
  if (x <= 0) x += 2 * Math.PI;
  return x - Math.PI;
}

/** Wrap a heading to [0, 2pi). */
export function wrap2Pi(a) {
  const x = a % (2 * Math.PI);
  return x < 0 ? x + 2 * Math.PI : x;
}
