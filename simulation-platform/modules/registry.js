// Catalogue of every simulator published under /projects/, from the platform audit (docs/AUDIT.md).
//
// integration:
//   "adapter"  the module runs inside the platform workspace through the standard contract
//   "launch"   the module opens in its own interface; an adapter is not written yet (see `hook`)
//
// `native` lists the lifecycle verbs the engine itself already has, as found in the audit. Nothing
// here is a capability claim beyond what the audit read in the code.

import { FIDELITY } from '../core/contract.js';
import { descriptor as movingEcosystem, MovingEcosystemModule } from './adapters/moving-ecosystem.js';
import { descriptor as deepflight, DeepFlightModule } from './adapters/deepflight.js';
import { descriptor as perching, PerchingModule } from './adapters/perching-uav.js';
import { descriptor as skygrid, SkyGridModule } from './adapters/skygrid.js';
import { descriptor as flapper, FlapperModule } from './adapters/flapper.js';
import { descriptor as counterUas, CounterUasModule } from './adapters/counter-uas.js';
import { descriptor as uavLab, UavLabModule } from './adapters/uav-lab.js';
import { descriptor as skytherm, SkyThermModule } from './adapters/skytherm.js';
import { descriptor as integra, IntegraModule } from './adapters/integra.js';
import { descriptor as aomDis, AomDisModule } from './adapters/aom-dis.js';
import { descriptor as aerosOps, AerosOpsModule } from './adapters/aeros-ops.js';
import { descriptor as fms, FmsModule } from './adapters/fms.js';
import { descriptor as aicn, AicnModule } from './adapters/aicn.js';
import { descriptor as falcon, FalconModule } from './adapters/falcon-intelligence.js';

const E = FIDELITY.ENGINEERING;
const S = FIDELITY.EDUCATIONAL;
const X = FIDELITY.EXPERIMENTAL;

export const CATALOGUE = [
  { ...catalogueFrom(perching), category: 'flight', method: '6-DOF rigid body, semi-implicit Euler at 2 ms with contact sub-stepping; ESC, motor, propeller and battery models; 12 scenarios; seeded.', tests: '85 tests, validation document',
    findings: ['Mechanism switch energy is drawn as a one-step power pulse, sagging bus voltage for one step (medium confidence, small effect).', 'Reported contact force counts feet only and ignores damping.', 'All parameters are assumed, not measured.'] },
  {
    id: 'skyshield', name: 'SkyShield', domain: 'Counter-UAS · Sensor fusion', category: 'surveillance', fidelity: S,
    summary: 'Passive drone detection console fusing radar, RF, Remote ID, camera and acoustic sensors. Detection only.',
    method: 'Waypoint and random-walk target kinematics, five statistical sensors, constant-velocity Kalman tracker, rule-based threat score. Runs on the main thread in JavaScript.',
    engine: 'JavaScript port (minified bundle only)', tests: '27 tests in the original Python source (not the published port)',
    native: ['start', 'configure', 'getState', 'exportResults'], missing: ['pause', 'resume', 'reset', 'step', 'seed'],
    integration: 'launch', hook: 'Only a minified bundle of the published port exists locally; an adapter needs a re-port from the Python source in skyshield.zip.',
    findings: ['Sensor latency and time-sync status shown in the sensors view are generated with Math.random, not simulated (fabricated values).', 'Unseeded and tied to the wall clock, so runs are not reproducible and a background tab loses simulated time.', 'The stats block of the snapshot is always empty.']
  },
  { ...catalogueFrom(uavLab), category: 'flight', method: 'RK4 at 400 Hz on position, velocity, quaternion and body rates; first-order motor lag; 15 scenarios; seeded.', tests: '52 tests; 12 of 15 scenarios pass on one seed',
    findings: ['Frames are serialised without a NaN guard: a diverged estimate would break JSON parsing in the page. The platform adapter records such frames as gaps and raises an event.', 'The controller thrust limit reads true battery state (a truth side channel the project lists as debt).', 'No export of any kind in the simulator itself; saved maps are lost on reload.'] },
  { ...catalogueFrom(movingEcosystem), category: 'flight', method: '6-DOF quaternion rigid body, RK4 at 10 ms, momentum-theory power, EKF/UKF trackers, PID/LQR/MPC; 12 scenarios; seeded.', tests: '44 tests',
    findings: ['Collision counter only tests the first step inside 3 m, so it effectively never counts.', 'The published Experiments page has no data file and shows a "being regenerated" message.', 'No validate, step, reset or export in the engine; the platform adapter supplies range validation, reset and export.'] },
  { ...catalogueFrom(aicn), category: 'operations', method: 'Agent-based twin on one virtual clock (15 min steps, 30 s during missions); not a physics integrator. Fixed seed.', tests: '60 tests; scenario detection 39/40 over 5 seeds',
    findings: ['Herd graze jitter is added per tick regardless of step length, so herds diffuse about 30x faster during 30 s mission steps.', 'No NaN sanitising found in the JSON path.', 'No species model is trained; the slot reports "unavailable".'] },
  { ...catalogueFrom(skygrid), category: 'flight', method: '3-DOF point mass per aircraft, explicit Euler at 0.1 s, empirical power and OCV/IR battery, CV Kalman tracker, CPA conflict probability; 10 scenarios; seeded.', tests: '42 tests',
    findings: ['Link quality uses Python hash() of the aircraft id, which is randomised per process, so runs differ between sessions despite the seed.', 'Operator-paused aircraft skip the low-battery return check.', 'Wind changes energy and attitude but not position.'] },
  { ...catalogueFrom(falcon), category: 'operations', method: 'Scripted kinematic flight segments with first-order speed lag and sensor noise; no dynamics.', tests: '31 tests',
    findings: ['Simulated acceleration is an ad hoc sum yet feeds metrics labelled "measured".', 'Live runs are unseeded and stamped with wall-clock time, so they are not reproducible.'] },
  { ...catalogueFrom(skytherm), category: 'flight', method: '6-DOF rigid body, 13 states, RK4 at 20 ms; handbook aerodynamics; drifting thermals, shear and gusts; thermal-centre EKF; seeded.', tests: '47 tests; 17/17 published validation checks (analytical or synthetic truth)',
    findings: ['The channel named L/D is ground speed over sink rate (wind-affected, capped at 99), not lift-to-drag ratio.', 'Live stream stalls after 20 000 frames when the log rate is raised above the default.', 'Experiments and the validation suite are precomputed in the browser edition.'] },
  { ...catalogueFrom(aomDis), category: 'operations', method: 'Statistical models plus a discrete runway-queue twin (5 min bins); seeded Monte Carlo. Validated against one week of history (hourly correlation 0.983).', tests: '132 tests, quality gate G1-G7',
    findings: ['Monte Carlo re-draws surge, cancellation and delay-wave sampling each run while the output says "timing uncertainty only".', 'No weather, runway-in-use or stand data; capacity figures are assumptions.'] },
  { ...catalogueFrom(deepflight), category: 'flight', method: 'Point mass with attitude lag at 10 ms; 15-state ESKF, VIO, integrity state machine, voxel map, A* planning; seeded with golden digests.', tests: '116 tests, CI gate',
    findings: ['No NaN guard in the engine JSON path; the platform records non-finite values as gaps instead.', 'Vehicle truth has no thrust or motor saturation.', 'VIO covariance is 5–10× over-confident (documented by the project).'] },
  { ...catalogueFrom(flapper), category: 'flight', method: '28 states plus Wagner states per strip; RK4 at 2 ms or adaptive DOPRI5(4); strip-theory unsteady aerodynamics checked against Theodorsen-Garrick.', tests: '53 tests; 58/58 validation checks',
    findings: ['Wing inertial reaction on the body omits the crank-acceleration term in the motor-crank drive (small effect, documented).', 'Park capture is kinematic in the prescribed drive; fail-safe claims need the motor-crank drive.', 'No leading-edge vortex or dynamic stall; experimental in post-stall and fault regimes.'] },
  { ...catalogueFrom(counterUas), category: 'surveillance', method: 'Closed-form target trajectories, stateless frame rendering keyed on seed, Swerling-1 radar, 6-state EKF fusion; fully deterministic.', tests: '60 tests, validation report',
    findings: ['Radar Doppler is simulated but unused by fusion (documented).', 'The command-centre live feed hardcodes seed 1.', 'In-distribution synthetic data only.'] },
  { ...catalogueFrom(fms), category: 'operations', method: 'Closed-form great-circle tracks with a climb/cruise/descent profile; deterministic queueing what-if scenarios; not a dynamics simulation.', tests: '48 tests',
    findings: ['Reported descent ground speed decays while position advances at constant speed, so speed and track disagree.', 'The lateral-offset reference bearing switches at mid-route, kinking long tracks.', 'Taxi fuel carries an unexplained x2.2 factor.'] },
  {
    id: 'quadlab', name: 'QuadLab Pro', domain: 'Multirotor engineering', category: 'flight', fidelity: E,
    summary: 'Design, check, simulate and analyse a multirotor build from real components.',
    method: '6-DOF rigid body, RK4 at 4 ms; thrust and torque fitted to bench data; allocation with saturation; LiPo OCV+R; seeded.',
    engine: 'quadlab 1.0.0 published (1.1.0 in source) · Pyodide 0.29', tests: '156 cases, 91 % coverage, analytic rigid-body references',
    native: ['initialize', 'configure', 'validate', 'start', 'getState', 'getTelemetry', 'reset'], missing: ['pause', 'resume', 'stop', 'step', 'exportResults'],
    integration: 'launch', hook: 'HTTP-shaped worker; POST /api/projects/{id}/simulation/run returns the whole run for post-run playback.',
    findings: ['No defect found in kinematics, allocation or units.', 'Electrical power uses rotor speed at step start rather than the step average (low impact).', 'Published site and installer are one version behind the source.']
  },
  { ...catalogueFrom(integra), category: 'operations', method: 'Deterministic discrete-time fault-injection SIL at 50 Hz around a kinematic point vehicle; tests timing and validity handling, not physics.', tests: '135 tests, 30-check Pyodide smoke test',
    findings: ['A NaN-injection fault on GNSS puts NaN into the result, which the JSON response rejects (confirmed in the engine; HTTP path not exercised).', 'A scenario with no expectations reports "passed".', 'An untargeted communication-interruption fault drops nothing in generated scenarios.'] },
  { ...catalogueFrom(aerosOps), category: 'operations', method: 'Point-mass kinematic and energy model, explicit Euler at 20 ms; multicopter or fixed-wing; seeded.', tests: '18 tests; no simulator physics tests',
    findings: ['Motor PWM and IMU vibration in simulated logs are synthesised patterns, not modelled; vibration analysis of sim logs is on fabricated signals.', 'Summary "minimum voltage" is the final resting voltage, not the minimum.', 'Wind barely affects motion or energy; browser sim time runs slower than wall time.'] },
  {
    id: 'xfly', name: 'X-Fly Control Center', domain: 'Ornithopter research', category: 'flight', fidelity: S,
    summary: 'Research software for a 12 g flapping-wing aircraft: flight simulation, hardware inventory and a read-only ground station.',
    method: 'Described by its own page as educational fidelity: mass, span, thrust and battery figures from the manual, aerodynamics assumed; six deterministic scenarios and a trim point per tail setting. Not yet read by the platform audit.',
    engine: 'xfly (Python on Pyodide 0.29, command worker)', tests: 'not yet audited',
    native: ['initialize', 'start', 'getState'], missing: ['pause', 'resume', 'stop', 'step', 'reset'],
    integration: 'launch', hook: 'Small command worker: init returns metadata and trims, run(key, notch) returns a whole scenario. A batch adapter like SkyTherm would fit.',
    findings: ['Added to the site after the platform audit; its model and code have not been audited yet, so the fidelity class shown is the one the project declares for itself.']
  }
];

function catalogueFrom(d) {
  return {
    id: d.id, name: d.name, domain: d.domain, fidelity: d.fidelity, summary: d.summary, engine: `${d.engine.name} · ${d.engine.runtime}`,
    native: Object.entries(d.support).filter(([, s]) => s === 'native').map(([v]) => v),
    missing: Object.entries(d.support).filter(([, s]) => s === 'unsupported').map(([v]) => v),
    integration: 'adapter', hook: 'Runs in the platform workspace through the standard contract.'
  };
}

export const ADAPTERS = [
  [movingEcosystem, (ctx) => new MovingEcosystemModule(ctx)],
  [deepflight, (ctx) => new DeepFlightModule(ctx)],
  [perching, (ctx) => new PerchingModule(ctx)],
  [skygrid, (ctx) => new SkyGridModule(ctx)],
  [flapper, (ctx) => new FlapperModule(ctx)],
  [counterUas, (ctx) => new CounterUasModule(ctx)],
  [uavLab, (ctx) => new UavLabModule(ctx)],
  [skytherm, (ctx) => new SkyThermModule(ctx)],
  [integra, (ctx) => new IntegraModule(ctx)],
  [aomDis, (ctx) => new AomDisModule(ctx)],
  [aerosOps, (ctx) => new AerosOpsModule(ctx)],
  [fms, (ctx) => new FmsModule(ctx)],
  [aicn, (ctx) => new AicnModule(ctx)],
  [falcon, (ctx) => new FalconModule(ctx)]
];

export function registerAll(manager) {
  for (const [descriptor, factory] of ADAPTERS) manager.register(descriptor, factory);
  return manager;
}

export function catalogueEntry(id) {
  return CATALOGUE.find((c) => c.id === id) || null;
}
