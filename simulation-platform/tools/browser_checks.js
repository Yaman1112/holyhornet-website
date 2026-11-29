// Browser integration checks against the real published engines. Run in the page console (or by a
// browser automation tool) on /simulation-platform/:
//
//   const { runChecks } = await import('/simulation-platform/tools/browser_checks.js');
//   await runChecks();            // all adapters
//   await runChecks(['deepflight']);
//
// Each check drives an engine only through the standard contract and returns measured values; the
// results recorded in docs/TEST_RESULTS.md come from this script.

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** True when no number anywhere in a JSON-like value is NaN or infinite (text is not inspected). */
function allFinite(v) {
  if (typeof v === 'number') return Number.isFinite(v);
  if (Array.isArray(v)) return v.every(allFinite);
  if (v && typeof v === 'object') return Object.values(v).every(allFinite);
  return true;
}

async function waitFor(session, pred, ms) {
  const t0 = performance.now();
  while (!pred()) {
    if (performance.now() - t0 > ms) throw new Error('timeout');
    await wait(50);
  }
}

function defaults(d) {
  const cfg = {};
  for (const p of d.parameters) {
    const keys = p.path.split('.');
    let cur = cfg;
    keys.slice(0, -1).forEach((k) => (cur = cur[k] = cur[k] || {}));
    cur[keys[keys.length - 1]] = JSON.parse(JSON.stringify(p.default));
  }
  return cfg;
}

const CHECKS = {
  async deepflight(session, out) {
    const d = session.descriptor;
    const cfg = defaults(d);
    const stepRun = async () => {
      await session.configure(cfg);
      await session.step(30);
      return session.telemetry.toJSON();
    };
    const a = await stepRun();
    await session.reset();
    out.resetClears = session.telemetry.length === 0 && session.lifecycle === 'configured';
    const b = await stepRun();
    out.stepSamples = a.t.length;
    out.stepSimTime = a.t[a.t.length - 1];
    // deterministic channels: everything except wall-clock compute time
    const ids = d.channels.map((c) => c.id).filter((id) => id !== 'compute');
    out.stepDelivers = a.t.length === 30 && b.t.length === 30;
    out.deterministic = a.t.length > 0 && ids.every((id) => JSON.stringify(a.columns[id]) === JSON.stringify(b.columns[id]));
    await session.resume();
    await waitFor(session, () => session.telemetry.tEnd >= 6, 60000);
    await session.pause();
    await wait(400);
    const n = session.telemetry.length;
    await wait(1200);
    out.pauseHolds = session.telemetry.length === n;
    const state = await session.getState();
    out.getState = { lifecycle: state.lifecycle, t: state.t, hasPose: Boolean(state.pose), integrity: state.integrity };
    await session.stop();
    const run = await session.buildRun();
    out.run = { outcome: run.outcome, samples: run.telemetry.stats.samples, maxErr_m: run.analysis.stats.err.max, meanSigmaH_m: run.analysis.stats.sigma_h.mean, anomalies: run.analysis.anomalies.length, hasEngineMetrics: Boolean(run.engineSummary && run.engineSummary.metrics) };
    out.jsonSafe = allFinite(run) && JSON.stringify(run).length > 0;
    // a bad configuration must be refused by the platform before the engine sees it
    try {
      await session.configure({ ...cfg, seed: -5 });
      out.rejectsBadSeed = false;
    } catch (e) {
      out.rejectsBadSeed = e.name === 'ValidationError';
    }
  },

  async 'moving-ecosystem'(session, out) {
    const d = session.descriptor;
    const cfg = defaults(d);
    cfg.rate = 8;
    cfg.params.t_end = 40;
    const fly = async () => {
      await session.configure(cfg);
      const t0 = performance.now();
      await session.start();
      await waitFor(session, () => session.lifecycle === 'completed', 120000);
      return { wall: (performance.now() - t0) / 1000, run: await session.buildRun() };
    };
    const a = await fly();
    out.completesAtDuration = Math.abs(a.run.simDuration - 40) < 1.5;
    out.realTimeFactor = a.run.simDuration / a.wall;
    out.samples = a.run.telemetry.stats.samples;
    const st = a.run.analysis.stats;
    // independent consistency check: integral of recorded power vs the engine's own energy counter
    out.energyCheck = { integratedPower_Wh: st.power.integral / 3600, engineCounter_Wh: st.energy.last - st.energy.first };
    out.energyAgreement = Math.abs(out.energyCheck.integratedPower_Wh - out.energyCheck.engineCounter_Wh) / Math.max(1e-9, out.energyCheck.engineCounter_Wh);
    out.maxAlt_m = st.alt.max;
    out.jsonSafe = allFinite(a.run) && JSON.stringify(a.run).length > 0;
    // pause / resume / stop / reset
    await session.configure(cfg);
    await session.start();
    await waitFor(session, () => session.telemetry.tEnd >= 5, 60000);
    await session.pause();
    await wait(400);
    const n = session.telemetry.length;
    await wait(1000);
    out.pauseHolds = session.telemetry.length === n;
    await session.resume();
    await waitFor(session, () => session.telemetry.length > n + 3, 30000);
    out.resumeContinues = true;
    await session.stop();
    out.stopped = session.lifecycle === 'stopped';
    await session.reset();
    out.resetClears = session.telemetry.length === 0 && session.lifecycle === 'configured';
    try {
      await session.step(1);
      out.stepRefused = false;
    } catch (e) {
      out.stepRefused = e.name === 'LifecycleError';
    }
    try {
      await session.configure({ ...cfg, wind_e: 400 });
      out.rejectsOutOfRange = false;
    } catch (e) {
      out.rejectsOutOfRange = e.name === 'ValidationError';
    }
  }
};

CHECKS['perching-uav'] = async (session, out) => {
  const d = session.descriptor;
  const cfg = defaults(d);
  const ids = d.channels.map((c) => c.id);
  const stepRun = async () => {
    await session.configure(cfg);
    await session.step(6); // 6 x 0.5 s
    return session.telemetry.toJSON();
  };
  const a = await stepRun();
  await session.reset();
  out.resetClears = session.telemetry.length === 0 && session.lifecycle === 'configured';
  const b = await stepRun();
  out.stepSamples = a.t.length;
  out.stepSimTime = a.t[a.t.length - 1];
  out.deterministic = a.t.length > 0 && JSON.stringify(a.t) === JSON.stringify(b.t) && ids.every((id) => JSON.stringify(a.columns[id]) === JSON.stringify(b.columns[id]));
  await session.resume();
  await waitFor(session, () => session.telemetry.tEnd >= 6, 90000);
  await session.pause();
  await wait(500);
  const n = session.telemetry.length;
  await wait(1200);
  out.pauseHolds = session.telemetry.length === n;
  const state = await session.getState();
  out.getState = { lifecycle: state.lifecycle, mode: state.mode, hasPose: Boolean(state.pose), rtf: state.realTimeFactor };
  await session.stop();
  out.stopped = session.lifecycle === 'stopped';
  const run = await session.buildRun();
  const st = run.analysis.stats;
  out.run = { samples: run.telemetry.stats.samples, maxHeight_m: st.z.max, maxNavErr_m: st.nav_err.max, anomalies: run.analysis.anomalies.length, engineRunId: run.engineSummary && run.engineSummary.run_id, engineVersion: run.engineSummary && run.engineSummary.engine_version };
  // independent consistency checks on recorded data
  out.energyCheck = { integratedPower_Wh: st.power.integral / 3600, engineCounter_Wh: st.energy.last - st.energy.first };
  out.powerVsVI = Math.abs(st.power.mean - st.voltage.mean * st.current.mean) / st.power.mean; // rough: means, not samplewise
  out.jsonSafe = allFinite(run) && JSON.stringify(run).length > 0;
  try {
    await session.configure({ ...cfg, override_env: true, wind_speed: 55 });
    out.rejectsOutOfRange = false;
  } catch (e) {
    out.rejectsOutOfRange = e.name === 'ValidationError';
  }
};

CHECKS.skygrid = async (session, out) => {
  const d = session.descriptor;
  const cfg = defaults(d);
  cfg.rate = 30;
  await session.configure(cfg);
  const v = await session.validate();
  out.validate = { ok: v.ok, issues: v.issues.map((i) => i.message) };
  const t0 = performance.now();
  await session.start();
  await waitFor(session, () => session.telemetry.tEnd >= 60, 60000);
  await session.pause();
  await wait(500);
  const n = session.telemetry.length;
  await wait(1200);
  out.pauseHolds = session.telemetry.length === n;
  await session.resume();
  await waitFor(session, () => session.lifecycle === 'completed', 180000);
  out.completes = true;
  const run = await session.buildRun();
  const st = run.analysis.stats;
  out.run = { simDuration_s: run.simDuration, wall_s: (performance.now() - t0) / 1000, samples: run.telemetry.stats.samples, finalProgress_pct: st.progress.last, minSoc_pct: st.soc.min, maxTrackErr_m: st.track_err.max, anomalies: run.analysis.anomalies.map((x) => x.code + ':' + x.channel), events: run.events.length };
  out.jsonSafe = allFinite(run) && JSON.stringify(run).length > 0;
  // stop and reset paths on a fresh run
  await session.configure(cfg);
  await session.start();
  await waitFor(session, () => session.telemetry.tEnd >= 20, 60000);
  await session.reset();
  out.resetClears = session.telemetry.length === 0 && session.lifecycle === 'configured';
  await session.start();
  await waitFor(session, () => session.telemetry.tEnd >= 20, 60000);
  out.restartAfterReset = session.telemetry.tStart < 5;
  await session.stop();
  out.stopped = session.lifecycle === 'stopped';
  try {
    await session.step(1);
    out.stepRefused = false;
  } catch (e) {
    out.stepRefused = e.name === 'LifecycleError';
  }
  await session.configure({ ...cfg, aircraft: 7 });
  const bad = await session.validate();
  out.rejectsMissingAircraft = bad.ok === false;
};

CHECKS.flapper = async (session, out) => {
  const d = session.descriptor;
  const cfg = defaults(d);
  cfg.duration = 6;
  const ids = d.channels.map((c) => c.id);
  const fly = async () => {
    await session.configure(cfg);
    const t0 = performance.now();
    await session.start();
    const trim = (performance.now() - t0) / 1000;
    await waitFor(session, () => session.lifecycle === 'completed', 180000);
    return { trim, wall: (performance.now() - t0) / 1000, run: await session.buildRun() };
  };
  const a = await fly();
  out.trim_s = a.trim;
  out.completesAtDuration = Math.abs(a.run.telemetry.t[a.run.telemetry.t.length - 1] - 6) < 0.02;
  out.samples = a.run.telemetry.stats.samples;
  out.realTimeFactor = a.run.simDuration / (a.wall - a.trim);
  const st = a.run.analysis.stats;
  out.flight = { meanAlt_m: st.alt.mean, meanAirspeed_ms: st.airspeed.mean, meanFlapHz: st.freq.mean, meanElecPower_W: st.p_elec.mean, anomalies: a.run.analysis.anomalies.map((x) => x.code + ':' + x.channel) };
  // independent consistency checks on recorded data
  out.energyCheck = { integratedPower_Wh: st.p_elec.integral / 3600, engineCounter_Wh: st.energy.last - st.energy.first };
  out.powerVsVI = Math.abs(st.p_elec.mean - st.voltage.mean * st.current.mean) / st.p_elec.mean;
  out.mechBelowElec = st.p_mech.mean < st.p_elec.mean;
  out.hasTrim = Boolean(a.run.engineSummary && a.run.engineSummary.trim);
  out.jsonSafe = allFinite(a.run) && JSON.stringify(a.run).length > 0;
  const b = await fly();
  out.deterministic = a.run.telemetry.t.length === b.run.telemetry.t.length && ids.every((id) => JSON.stringify(a.run.telemetry.columns[id]) === JSON.stringify(b.run.telemetry.columns[id]));
  // pause / resume / stop / reset
  cfg.duration = 60;
  await session.configure(cfg);
  await session.start();
  await waitFor(session, () => session.telemetry.tEnd >= 1.5, 90000);
  await session.pause();
  await wait(600);
  const n = session.telemetry.length;
  await wait(1200);
  out.pauseHolds = session.telemetry.length === n;
  await session.resume();
  await waitFor(session, () => session.telemetry.length > n + 20, 30000);
  out.resumeContinues = true;
  await session.stop();
  out.stopped = session.lifecycle === 'stopped';
  await session.reset();
  out.resetClears = session.telemetry.length === 0 && session.lifecycle === 'configured';
  try {
    await session.step(1);
    out.stepRefused = false;
  } catch (e) {
    out.stepRefused = e.name === 'LifecycleError';
  }
  try {
    await session.configure({ ...cfg, initial_airspeed: 60 });
    out.rejectsOutOfRange = false;
  } catch (e) {
    out.rejectsOutOfRange = e.name === 'ValidationError';
  }
};

CHECKS['counter-uas'] = async (session, out) => {
  const d = session.descriptor;
  const cfg = defaults(d);
  cfg.duration = 3;
  const ids = d.channels.map((c) => c.id).filter((id) => !/_ms$/.test(id)); // compute times are wall-clock
  const feed = async () => {
    await session.configure(cfg);
    const t0 = performance.now();
    await session.start();
    await waitFor(session, () => session.lifecycle === 'completed', 180000);
    return { wall: (performance.now() - t0) / 1000, run: await session.buildRun() };
  };
  const a = await feed();
  out.frames = a.run.telemetry.stats.samples;
  out.simDuration_s = a.run.simDuration;
  out.wall_s = a.wall;
  out.evaluation = a.run.engineSummary && a.run.engineSummary.evaluation;
  const st = a.run.analysis.stats;
  out.observed = { meanDetections: st.dets.mean, meanTracks: st.tracks.mean, meanTrackErr_px: st.track_err.mean, maxTrackErr_px: st.track_err.max, meanDetect_ms: st.detect_ms.mean };
  out.summaryEvent = a.run.events.some((e) => e.code === 'SUMMARY');
  out.jsonSafe = allFinite(a.run) && JSON.stringify(a.run).length > 0;
  out.noImageStored = !/"jpeg"/.test(JSON.stringify(a.run));
  const b = await feed();
  out.deterministic = a.run.telemetry.t.length === b.run.telemetry.t.length && ids.every((id) => JSON.stringify(a.run.telemetry.columns[id]) === JSON.stringify(b.run.telemetry.columns[id]));
  out.sameEvaluation = JSON.stringify(a.run.engineSummary.evaluation) === JSON.stringify(b.run.engineSummary.evaluation);
  // stop mid-feed, reset, unsupported verbs
  cfg.duration = 20;
  await session.configure(cfg);
  await session.start();
  await waitFor(session, () => session.telemetry.length >= 10, 60000);
  await session.stop();
  await wait(300);
  const n = session.telemetry.length;
  await wait(800);
  out.stopHolds = session.lifecycle === 'stopped' && session.telemetry.length === n;
  await session.reset();
  out.resetClears = session.telemetry.length === 0 && session.lifecycle === 'configured';
  await session.start();
  await waitFor(session, () => session.telemetry.length >= 5, 60000);
  try {
    await session.pause();
    out.pauseRefused = false;
  } catch (e) {
    out.pauseRefused = e.name === 'LifecycleError';
  }
  out.stillRunningAfterRefusedPause = session.lifecycle === 'running';
  await session.stop();
  try {
    await session.configure({ ...cfg, seed: 20000 });
    out.rejectsReservedSeed = false;
  } catch (e) {
    out.rejectsReservedSeed = e.name === 'ValidationError';
  }
};

CHECKS['uav-lab'] = async (session, out) => {
  const d = session.descriptor;
  const cfg = defaults(d);
  const ids = d.channels.map((c) => c.id);
  const stepRun = async () => {
    await session.configure(cfg);
    await session.step(30); // 30 x 0.1 s
    return session.telemetry.toJSON();
  };
  const a = await stepRun();
  await session.reset();
  out.resetClears = session.telemetry.length === 0 && session.lifecycle === 'configured';
  const b = await stepRun();
  out.stepSamples = a.t.length;
  out.stepSimTime = a.t[a.t.length - 1];
  out.deterministic = a.t.length > 0 && JSON.stringify(a.t) === JSON.stringify(b.t) && ids.every((id) => JSON.stringify(a.columns[id]) === JSON.stringify(b.columns[id]));
  session.module.setSpeed(8);
  await session.resume();
  await waitFor(session, () => session.telemetry.tEnd >= 12, 120000);
  await session.pause();
  await wait(500);
  const n = session.telemetry.length;
  await wait(1200);
  out.pauseHolds = session.telemetry.length === n;
  const state = await session.getState();
  out.getState = { lifecycle: state.lifecycle, mode: state.mode, hasPose: Boolean(state.pose) };
  await session.stop();
  out.stopped = session.lifecycle === 'stopped';
  const run = await session.buildRun();
  const st = run.analysis.stats;
  out.run = { samples: run.telemetry.stats.samples, maxHeight_m: st.z.max, meanPosErr_m: st.pos_err.mean, maxPosErr_m: st.pos_err.max, landmarksEnd: st.landmarks.last, anomalies: run.analysis.anomalies.length, invalidFrames: run.engineSummary && run.engineSummary.invalid_frames, summaryKeys: run.engineSummary ? Object.keys(run.engineSummary).length : 0 };
  out.hoverThrustCheck = { meanThrust_N: st.thrust.mean }; // compare with vehicle weight from the engine summary if present
  out.jsonSafe = allFinite(run) && JSON.stringify(run).length > 0;
  try {
    await session.configure({ ...cfg, rate: 500 });
    out.rejectsOutOfRange = false;
  } catch (e) {
    out.rejectsOutOfRange = e.name === 'ValidationError';
  }
};

CHECKS.skytherm = async (session, out) => {
  const d = session.descriptor;
  const cfg = defaults(d);
  cfg.duration = 120;
  const ids = d.channels.map((c) => c.id);
  const fly = async () => {
    await session.configure(cfg);
    const v = await session.validate();
    const t0 = performance.now();
    await session.start();
    await waitFor(session, () => ['completed', 'failed'].includes(session.lifecycle), 300000);
    return { v, wall: (performance.now() - t0) / 1000, run: await session.buildRun() };
  };
  const a = await fly();
  out.outcome = a.run.outcome;
  out.error = a.run.error;
  out.validateWarnings = a.v.issues.map((i) => i.message.slice(0, 60));
  out.samples = a.run.telemetry.stats.samples;
  out.simDuration_s = a.run.simDuration;
  out.wall_s = a.wall;
  out.realTimeFactor = a.run.simDuration / a.wall;
  const st = a.run.analysis.stats;
  const es = a.run.engineSummary && a.run.engineSummary.summary;
  out.flight = { startAlt_m: st.alt.first, endAlt_m: st.alt.last, maxAlt_m: st.alt.max, meanAirspeed_ms: st.airspeed.mean, anomalies: a.run.analysis.anomalies.map((x) => x.code + ':' + x.channel) };
  // independent consistency checks against the engine's own summary
  out.vsEngineSummary = es ? { finalAlt: [st.alt.last, es.final_altitude_m], maxAlt: [st.alt.max, es.max_altitude_m], socEnd_pct: [st.soc.last, es.soc_end * 100], batteryWh: [st.energy.last, es.battery_energy_wh], endReason: es.end_reason } : null;
  // specific total energy should equal g*h + v^2/2 at the last sample (ground speed, inertial)
  out.engineVersion = d.engine.version;
  out.modeEvents = a.run.events.filter((e) => e.code === 'MODE').length;
  out.jsonSafe = allFinite(a.run) && JSON.stringify(a.run).length > 0;
  const b = await fly();
  out.deterministic = a.run.telemetry.t.length === b.run.telemetry.t.length && ids.every((id) => JSON.stringify(a.run.telemetry.columns[id]) === JSON.stringify(b.run.telemetry.columns[id]));
  for (const verb of ['pause', 'stop', 'step']) {
    await session.configure(cfg);
    try {
      if (verb !== 'step') await session.start();
      await session[verb](1);
      out[verb + 'Refused'] = false;
    } catch (e) {
      out[verb + 'Refused'] = e.name === 'LifecycleError';
    }
    if (session.lifecycle === 'running') await waitFor(session, () => session.lifecycle === 'completed', 300000);
  }
  try {
    await session.configure({ ...cfg, wind_speed: 80 });
    out.rejectsOutOfRange = false;
  } catch (e) {
    out.rejectsOutOfRange = e.name === 'ValidationError';
  }
};

CHECKS.integra = async (session, out) => {
  const d = session.descriptor;
  const cfg = defaults(d);
  const ids = d.channels.map((c) => c.id);
  const go = async (scenario) => {
    await session.configure({ ...cfg, scenario });
    const v = await session.validate();
    await session.start();
    await waitFor(session, () => ['completed', 'failed'].includes(session.lifecycle), 60000);
    return { v, run: await session.buildRun() };
  };
  const a = await go(1);
  const es = a.run.engineSummary;
  out.scenario1 = { outcome: a.run.outcome, status: es && es.status, samples: a.run.telemetry.stats.samples, simDuration_s: a.run.simDuration, expectations: es && es.expectations.map((e) => `${e.type}:${e.passed}`), events: a.run.events.map((e) => e.code).filter((c, i, arr) => arr.indexOf(c) === i) };
  const st = a.run.analysis.stats;
  // independent checks on recorded data: the fault window and the supervisor's reaction
  out.faultSeconds = st.faults.integral; // lidar dropout is defined as 10 s to 14 s
  out.degradedSeconds = st.degraded.integral;
  out.maxSpeed_ms = st.speed.max;
  out.meanGnssErr_m = st.gnss_err.mean;
  out.engineVersion = d.engine.version;
  out.jsonSafe = allFinite(a.run);
  const b = await go(1);
  out.deterministic = ids.every((id) => JSON.stringify(a.run.telemetry.columns[id]) === JSON.stringify(b.run.telemetry.columns[id])) && JSON.stringify(a.run.engineSummary.expectations) === JSON.stringify(b.run.engineSummary.expectations);
  out.all = {};
  for (let s = 2; s <= 10; s += 1) {
    try {
      const r = await go(s);
      out.all[s] = `${r.run.outcome}/${r.run.engineSummary ? r.run.engineSummary.status : r.run.error} n=${r.run.telemetry.stats.samples} finite=${allFinite(r.run)}`;
    } catch (e) {
      out.all[s] = 'ERROR ' + e.message;
    }
  }
  for (const verb of ['pause', 'stop', 'step']) {
    await session.configure(cfg);
    try {
      await session[verb](1);
      out[verb + 'Refused'] = false;
    } catch (e) {
      out[verb + 'Refused'] = e.name === 'LifecycleError';
    }
  }
  try {
    await session.configure({ ...cfg, scenario: 99 });
    out.rejectsUnknownScenario = false;
  } catch (e) {
    out.rejectsUnknownScenario = e.name === 'ValidationError';
  }
};

CHECKS['aom-dis'] = async (session, out) => {
  const d = session.descriptor;
  const cfg = defaults(d);
  const ids = d.channels.map((c) => c.id);
  const go = async (over) => {
    await session.configure({ ...cfg, ...over });
    const v = await session.validate();
    if (!v.ok) return { v };
    const t0 = performance.now();
    await session.start();
    await waitFor(session, () => ['completed', 'failed'].includes(session.lifecycle), 120000);
    return { v, wall: (performance.now() - t0) / 1000, run: await session.buildRun() };
  };
  const base = await go({});
  const es = base.run.engineSummary;
  out.replay = { outcome: base.run.outcome, samples: base.run.telemetry.stats.samples, simDuration_h: base.run.simDuration / 3600, wall_s: base.wall, flights: es.scenario.flights, served: es.scenario.served, totalDelay_min: es.scenario.total_delay_min };
  const a = await go({ preset: 'runway_closure' });
  const st = a.run.analysis.stats;
  const sc = a.run.engineSummary.scenario;
  out.outage = { maxQueueRecorded: st.queue.max, maxQueueEngine: sc.max_queue, maxQueueAt: sc.max_queue_at, totalDelay_min: sc.total_delay_min, delayed15: sc.delayed_15, deltaDelay_min: a.run.engineSummary.delta_vs_baseline.total_delay_min, anomalies: a.run.analysis.anomalies.map((x) => x.code + ':' + x.channel), events: a.run.events.map((e) => e.code) };
  // independent checks: flights served across the day equals the engine total; demand equals flights
  out.conservation = { sumServedHourly: st.served.integral / 3600, engineServed: sc.served, sumDemandHourly: st.demand.integral / 3600, engineFlights: sc.flights };
  out.fingerprint = a.run.engineSummary.fingerprint;
  out.jsonSafe = allFinite(a.run);
  const b = await go({ preset: 'runway_closure' });
  out.deterministic = ids.every((id) => JSON.stringify(a.run.telemetry.columns[id]) === JSON.stringify(b.run.telemetry.columns[id])) && a.run.engineSummary.reproducibility.result_digest === b.run.engineSummary.reproducibility.result_digest;
  const bad = await go({ day: '2023-07-01' });
  out.rejectsDayWithoutData = bad.v.ok === false ? bad.v.issues[0].message.slice(0, 110) : false;
  const bad2 = await go({ day: '15 March' });
  out.rejectsMalformedDay = bad2.v.ok === false;
  for (const verb of ['pause', 'stop', 'step']) {
    await session.configure(cfg);
    try {
      await session[verb](1);
      out[verb + 'Refused'] = false;
    } catch (e) {
      out[verb + 'Refused'] = e.name === 'LifecycleError';
    }
  }
};

CHECKS['aeros-ops'] = async (session, out) => {
  const d = session.descriptor;
  const cfg = defaults(d);
  const ids = d.channels.map((c) => c.id);
  const go = async (over) => {
    await session.configure({ ...cfg, ...over });
    const v = await session.validate();
    const t0 = performance.now();
    await session.start();
    await waitFor(session, () => ['completed', 'failed'].includes(session.lifecycle), 120000);
    return { v, wall: (performance.now() - t0) / 1000, run: await session.buildRun() };
  };
  const a = await go({});
  const es = a.run.engineSummary;
  const st = a.run.analysis.stats;
  out.clean = { outcome: a.run.outcome, error: a.run.error, validateOk: a.v.ok, result: es && es.result, samples: a.run.telemetry.stats.samples, wall_s: a.wall, anomalies: a.run.analysis.anomalies.map((x) => x.code + ':' + x.channel) };
  // independent checks of the recorded log against the engine's own summary
  const s = es.summary;
  out.vsSummary = { flightTime: [a.run.simDuration, s.flight_time_s], mahUsed: [st.used.last, s.mah_used], minRemaining: [st.remaining.min, s.min_remaining_pct], maxDistanceHome: [Math.max(...a.run.telemetry.columns.east.map((e, i) => Math.hypot(e, a.run.telemetry.columns.north[i]))), s.max_distance_home_m] };
  out.minVoltage = { recordedMinimum: st.voltage.min, recordedFinal: st.voltage.last, engineSummary: s.min_voltage }; // audit: the summary value is the final voltage
  out.chargeFromCurrent_mAh = st.current.integral / 3.6; // integral of I dt, in mA·h, against the logged counter
  out.maxAlt_m = st.alt.max;
  out.engineVersion = d.engine.version;
  out.jsonSafe = allFinite(a.run);
  const b = await go({});
  out.deterministic = ids.every((id) => JSON.stringify(a.run.telemetry.columns[id]) === JSON.stringify(b.run.telemetry.columns[id]));
  const f = await go({ fault: 'battery_sag' });
  const fs = f.run.analysis.stats;
  out.batterySag = { result: f.run.engineSummary.result, minVoltage: fs.voltage.min, cleanMinVoltage: st.voltage.min, warned: f.v.issues.some((i) => /rehearsal/.test(i.message)), events: f.run.events.map((e) => e.code) };
  for (const verb of ['pause', 'stop', 'step']) {
    await session.configure(cfg);
    try {
      await session[verb](1);
      out[verb + 'Refused'] = false;
    } catch (e) {
      out[verb + 'Refused'] = e.name === 'LifecycleError';
    }
  }
  try {
    await session.configure({ ...cfg, fault_at: 5000 });
    out.rejectsOutOfRange = false;
  } catch (e) {
    out.rejectsOutOfRange = e.name === 'ValidationError';
  }
};

CHECKS.fms = async (session, out) => {
  const d = session.descriptor;
  const cfg = defaults(d);
  const ids = d.channels.map((c) => c.id);
  const go = async (over) => {
    await session.configure({ ...cfg, ...over });
    const v = await session.validate();
    if (!v.ok) return { v };
    await session.start();
    await waitFor(session, () => ['completed', 'failed'].includes(session.lifecycle), 120000);
    return { v, run: await session.buildRun() };
  };
  const a = await go({});
  const fl = a.run.engineSummary.flight;
  const st = a.run.analysis.stats;
  out.flight = { outcome: a.run.outcome, error: a.run.error, id: fl.flight_number, route: fl.origin + '-' + fl.destination, type: fl.aircraft_type, samples: a.run.telemetry.stats.samples, events: a.run.events.map((e) => e.code) };
  // independent checks: unit conversion, and the audit finding (reported speed vs speed along the track)
  out.units = { maxAlt_m: st.alt.max, maxAlt_ft: st.alt_ft.max, ratio: st.alt_ft.max / st.alt.max, maxGs_ms: st.gs.max, maxGs_kt: st.gs_kt.max };
  const tel = a.run.telemetry;
  let worst = 0;
  let at = null;
  for (let i = 1; i < tel.t.length; i += 1) {
    const diff = Math.abs(tel.columns.gs[i] - tel.columns.track_speed[i]);
    if (diff > worst) {
      worst = diff;
      at = tel.t[i];
    }
  }
  out.reportedVsTrackSpeed = { meanReported_ms: st.gs.mean, meanAlongTrack_ms: st.track_speed.mean, largestDifference_ms: worst, at_s: at, flightDuration_s: tel.t[tel.t.length - 1] };
  out.distance_km = st.distance.last;
  out.blockMinutes = [(Date.parse(fl.ata_utc + 'Z') - Date.parse(fl.atd_utc + 'Z')) / 60000, tel.t[tel.t.length - 1] / 60];
  out.engineVersion = d.engine.version;
  out.jsonSafe = allFinite(a.run);
  const b = await go({});
  out.sameFlightRerunIdentical = b.run.engineSummary.flight.id === fl.id && ids.every((id) => JSON.stringify(a.run.telemetry.columns[id]) === JSON.stringify(b.run.telemetry.columns[id]));
  const c = await go({ flight: 10, step: 15 });
  out.otherFlight = { id: c.run.engineSummary.flight.flight_number, samples: c.run.telemetry.stats.samples, different: c.run.engineSummary.flight.id !== fl.id };
  const bad = await go({ flight: 200 });
  out.rejectsMissingFlight = bad.v.ok === false ? bad.v.issues[0].message.slice(0, 90) : 'accepted (engine has 200 or more completed flights)';
  for (const verb of ['pause', 'stop', 'step']) {
    await session.configure(cfg);
    try {
      await session[verb](1);
      out[verb + 'Refused'] = false;
    } catch (e) {
      out[verb + 'Refused'] = e.name === 'LifecycleError';
    }
  }
};

CHECKS.aicn = async (session, out) => {
  const d = session.descriptor;
  const cfg = defaults(d);
  cfg.duration = 6;
  const ids = d.channels.map((c) => c.id);
  const go = async (over) => {
    const t0 = performance.now();
    await session.configure({ ...cfg, ...over });
    const cfgS = (performance.now() - t0) / 1000;
    const v = await session.validate();
    await session.start();
    await waitFor(session, () => ['completed', 'failed'].includes(session.lifecycle), 240000);
    return { v, cfgS, wall: (performance.now() - t0) / 1000, run: await session.buildRun() };
  };
  const quiet = await go({});
  const qs = quiet.run.analysis.stats;
  out.quiet = { outcome: quiet.run.outcome, error: quiet.run.error, samples: quiet.run.telemetry.stats.samples, simHours: quiet.run.simDuration / 3600 + 0.25, wall_s: quiet.wall, alertsEnd: qs.alerts.last, strayingMax: qs.straying.max, movedMax_m: qs.moved.max };
  const a = await go({ event: 'stray' });
  const st = a.run.analysis.stats;
  const tel = a.run.telemetry;
  const firstStray = tel.t[tel.columns.straying.findIndex((v) => v > 0)];
  const firstMissing = tel.t[tel.columns.missing.findIndex((v) => v > 0)];
  const firstAlert = tel.t[tel.columns.alerts.findIndex((v) => v > 0)];
  out.stray = { restart_s: a.cfgS, injectedEvent: a.run.events.find((e) => e.code === 'EVENT_INJECTED') && a.run.events.find((e) => e.code === 'EVENT_INJECTED').message, followed: a.run.engineSummary.followed_animal, firstStraying_h: firstStray / 3600, firstReportedMissing_h: firstMissing === undefined ? null : firstMissing / 3600, firstAlert_h: firstAlert === undefined ? null : firstAlert / 3600, movedMax_m: st.moved.max, alertsEnd: st.alerts.last, alertEvents: a.run.events.filter((e) => e.code === 'ALERT').map((e) => e.message.slice(0, 80)) };
  out.jsonSafe = allFinite(a.run);
  const b = await go({ event: 'stray' });
  out.deterministicAfterRestart = ids.every((id) => JSON.stringify(a.run.telemetry.columns[id]) === JSON.stringify(b.run.telemetry.columns[id]));
  // native step, pause, stop, reset
  await session.configure(cfg);
  await session.step(4);
  out.step = { samples: session.telemetry.length, t_h: session.telemetry.tEnd / 3600, lifecycle: session.lifecycle };
  await session.resume();
  await waitFor(session, () => session.telemetry.length >= 8, 60000);
  await session.pause();
  const n = session.telemetry.length;
  await wait(1200);
  out.pauseHolds = session.telemetry.length === n;
  await session.stop();
  out.stopped = session.lifecycle === 'stopped';
  await session.reset();
  out.resetClears = session.telemetry.length === 0 && session.lifecycle === 'configured';
  const state = await session.getState();
  out.clockAfterReset = state.engineStatus && state.engineStatus.clock;
  try {
    await session.configure({ ...cfg, step_min: 5 });
    out.rejectsOutOfRange = false;
  } catch (e) {
    out.rejectsOutOfRange = e.name === 'ValidationError';
  }
};

CHECKS['falcon-intelligence'] = async (session, out) => {
  const d = session.descriptor;
  const cfg = defaults(d);
  await session.configure(cfg);
  const v = await session.validate();
  out.validate = { ok: v.ok, messages: v.issues.map((i) => i.level + ': ' + i.message.slice(0, 70)) };
  for (const verb of ['pause', 'step']) {
    try {
      await session[verb](1);
      out[verb + 'Refused'] = false;
    } catch (e) {
      out[verb + 'Refused'] = e.name === 'LifecycleError';
    }
  }
  if (session.lifecycle !== 'ready') {
    await session.configure(cfg);
    await session.validate();
  }
  const t0 = performance.now();
  await session.start();
  await waitFor(session, () => session.telemetry.length >= 15, 120000);
  out.first15_s = (performance.now() - t0) / 1000;
  try {
    await session.pause();
    out.pauseWhileRunningRefused = false;
  } catch (e) {
    out.pauseWhileRunningRefused = e.name === 'LifecycleError';
  }
  await waitFor(session, () => ['completed', 'failed'].includes(session.lifecycle), 420000);
  const run = await session.buildRun();
  const st = run.analysis.stats;
  const es = run.engineSummary || {};
  out.flight = { outcome: run.outcome, error: run.error, wall_s: (performance.now() - t0) / 1000, samples: run.telemetry.stats.samples, simDuration_s: run.simDuration, maxAlt_m: st.alt.max, maxSpeed_ms: st.speed.max, farthest_m: Math.max(...run.telemetry.columns.east.map((e, i) => Math.hypot(e, run.telemetry.columns.north[i]))), anomalies: run.analysis.anomalies.map((x) => x.code + ':' + x.channel), events: run.events.map((e) => e.code) };
  out.engine = { truth_points: es.truth_points, reported_points: es.reported_points, delivery_ratio: es.delivery_ratio, horizontal_error_m: es.horizontal_error_m };
  // independent check: the platform recorded what the engine says it delivered
  out.recordedVsDelivered = [run.telemetry.stats.samples, es.reported_points];
  out.medianReportInterval_s = (() => { const dt = run.telemetry.t.slice(1).map((t, i) => t - run.telemetry.t[i]).sort((a, b) => a - b); return dt[dt.length >> 1]; })();
  out.jsonSafe = allFinite(run);
  await session.configure({ ...cfg, bird: 12 });
  out.rejectsMissingBird = (await session.validate()).ok === false;
};

export async function runChecks(only) {
  const { manager, config } = window.hhPlatform;
  const results = {};
  for (const id of only || Object.keys(CHECKS)) {
    const out = {};
    results[id] = out;
    const t0 = performance.now();
    let session;
    try {
      session = await manager.createSession(id, { projectsBase: config.projectsBase });
      out.engineLoad_s = (performance.now() - t0) / 1000;
      await CHECKS[id](session, out);
      out.ok = true;
    } catch (e) {
      out.ok = false;
      out.error = `${e.name}: ${e.message}`;
    } finally {
      if (session) await session.dispose();
    }
  }
  return results;
}
