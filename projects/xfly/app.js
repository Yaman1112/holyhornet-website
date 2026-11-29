/* X-Fly project page. Every number shown comes from the Python engine in the worker
   or from the validated inventory JSON; nothing is computed or invented here. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const DASH = '—';
  const fmt = (v, d) => (v === null || v === undefined || !Number.isFinite(v) ? DASH : v.toFixed(d));
  const el = (tag, text, cls) => {
    const n = document.createElement(tag);
    if (text !== undefined) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  };

  /* ---------- theme ---------- */
  const themeBtn = $('theme');
  function syncTheme() {
    const light = document.documentElement.getAttribute('data-theme') === 'light';
    themeBtn.textContent = light ? 'Dark theme' : 'Light theme';
    themeBtn.setAttribute('aria-pressed', String(light));
  }
  themeBtn.addEventListener('click', () => {
    const light = document.documentElement.getAttribute('data-theme') === 'light';
    if (light) document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', 'light');
    try { localStorage.setItem('hh-theme', light ? 'dark' : 'light'); } catch (e) { /* private mode */ }
    syncTheme();
    redraw();
  });
  syncTheme();

  /* ---------- charts (2D canvas) ---------- */
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  function niceTicks(lo, hi, n) {
    if (hi - lo < 1e-9) { lo -= 0.5; hi += 0.5; }
    const raw = (hi - lo) / n;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
    const start = Math.floor(lo / step) * step;
    const ticks = [];
    for (let v = start; v <= hi + step * 0.999; v += step) ticks.push(Math.abs(v) < step * 1e-6 ? 0 : v);
    return ticks;
  }
  const tickLabel = (v, ticks) => {
    const step = ticks.length > 1 ? Math.abs(ticks[1] - ticks[0]) : 1;
    return v.toFixed(step >= 1 ? 0 : step >= 0.1 ? 1 : 2);
  };

  function drawChart(canvas, xs, ys, opts) {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const soft = css('--soft'), line = css('--line');
    g.font = '11px ui-monospace, Consolas, monospace';
    if (!xs || !xs.length) {
      g.fillStyle = soft;
      g.fillText('No run yet', 12, 20);
      return;
    }
    const pts = xs.map((x, i) => [x, ys[i]]).filter((p) => p[0] !== null);
    const fin = pts.filter((p) => p[1] !== null);
    let x0 = Math.min(...fin.map((p) => p[0])), x1 = Math.max(...fin.map((p) => p[0]));
    let y0 = Math.min(...fin.map((p) => p[1])), y1 = Math.max(...fin.map((p) => p[1]));
    const L = 46, R = 10, T = 8, B = 24;
    let pw = w - L - R, ph = h - T - B;
    if (opts && opts.equal) {  // same scale on both axes for the ground track
      const span = Math.max(x1 - x0, y1 - y0, 1) * 1.1;
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
      const perPx = Math.max(span / pw, span / ph);
      x0 = cx - (perPx * pw) / 2; x1 = cx + (perPx * pw) / 2;
      y0 = cy - (perPx * ph) / 2; y1 = cy + (perPx * ph) / 2;
    } else {
      const pad = (y1 - y0) * 0.08 || Math.max(Math.abs(y1) * 0.05, 0.05);
      y0 -= pad; y1 += pad;
    }
    const xt = niceTicks(x0, x1, 5).filter((v) => v >= x0 && v <= x1);
    const yt = niceTicks(y0, y1, 4).filter((v) => v >= y0 && v <= y1);
    const X = (v) => L + ((v - x0) / (x1 - x0)) * pw;
    const Y = (v) => T + ph - ((v - y0) / (y1 - y0)) * ph;
    g.strokeStyle = line; g.lineWidth = 1; g.fillStyle = soft;
    g.textAlign = 'right'; g.textBaseline = 'middle';
    yt.forEach((v) => { g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(w - R, Y(v)); g.stroke(); g.fillText(tickLabel(v, yt), L - 6, Y(v)); });
    g.textAlign = 'center'; g.textBaseline = 'top';
    xt.forEach((v) => { g.beginPath(); g.moveTo(X(v), T); g.lineTo(X(v), T + ph); g.stroke(); g.fillText(tickLabel(v, xt), X(v), T + ph + 6); });
    g.strokeStyle = css(opts && opts.colour ? opts.colour : '--info');
    g.lineWidth = 2; g.lineJoin = 'round';
    g.beginPath();
    let pen = false;
    pts.forEach((p) => {
      if (p[1] === null) { pen = false; return; }  // missing data is a gap
      if (pen) g.lineTo(X(p[0]), Y(p[1])); else g.moveTo(X(p[0]), Y(p[1]));
      pen = true;
    });
    g.stroke();
    if (opts && opts.equal && fin.length) {  // mark start and end in words as well as shape
      const s = fin[0], e = fin[fin.length - 1];
      g.fillStyle = css('--ink');
      g.beginPath(); g.arc(X(s[0]), Y(s[1]), 3.5, 0, 6.3); g.fill();
      g.textAlign = 'left'; g.textBaseline = 'bottom';
      g.fillText('start', X(s[0]) + 6, Y(s[1]) - 2);
      g.fillRect(X(e[0]) - 3, Y(e[1]) - 3, 6, 6);
      g.fillText('end', X(e[0]) + 6, Y(e[1]) - 2);
    }
  }

  let last = null;
  function redraw() {
    const s = last ? last.series : null;
    drawChart($('c-z'), s && s.t, s && s.z);
    drawChart($('c-v'), s && s.t, s && s.v);
    drawChart($('c-f'), s && s.t, s && s.f);
    drawChart($('c-soc'), s && s.t, s && s.soc.map((v) => (v === null ? null : v * 100)));
    drawChart($('c-track'), s && s.x, s && s.y, { equal: true, colour: '--honey' });
  }
  window.addEventListener('resize', redraw);

  /* ---------- engine ---------- */
  const status = $('engine-status');
  const setStatus = (text, err) => { status.textContent = text; status.classList.toggle('err', !!err); };
  let worker = null, seq = 0, meta = null, busy = false;
  const pending = new Map();
  function call(cmd, args) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      worker.postMessage({ id, cmd, args });
    });
  }
  function setControls(enabled) {
    ['scenario', 'notch', 'run'].forEach((id) => { $(id).disabled = !enabled; });
  }

  function fillTrim(rows) {
    const body = $('trim').tBodies[0];
    body.replaceChildren();
    rows.forEach((r) => {
      const tr = el('tr');
      const cells = r.feasible
        ? [String(r.notch), fmt(r.airspeed_m_s, 2), fmt(r.throttle * 100, 0), fmt(r.flap_freq_hz, 1),
           fmt(r.lift_to_drag, 1), fmt(r.current_a, 3), fmt(r.endurance_min, 1)]
        : [String(r.notch), fmt(r.airspeed_m_s, 2), DASH, DASH, fmt(r.lift_to_drag, 1), DASH, 'no level trim'];
      cells.forEach((c) => tr.append(el('td', c, 'num')));
      body.append(tr);
    });
  }
  function fillParams(list) {
    const body = $('params').tBodies[0];
    body.replaceChildren();
    list.forEach((p) => {
      const tr = el('tr');
      tr.append(el('td', p.name, 'mono'), el('td', String(Number(p.value.toPrecision(6))), 'num'),
        el('td', p.source, 'conf src-' + p.source), el('td', p.note));
      body.append(tr);
    });
  }
  function describe() {
    const sc = meta.scenarios.find((s) => s.key === $('scenario').value);
    $('scenario-desc').textContent = sc ? sc.description : '';
  }
  function showStats(r) {
    const s = r.summary;
    const items = [
      ['Ended', r.ended === 'duration' ? 'time limit' : r.ended, `at ${fmt(s.time_s, 1)} s`],
      ['Final height', `${fmt(s.height_m, 2)} m`, `min ${fmt(s.height_min_m, 2)} m, max ${fmt(s.height_max_m, 2)} m`],
      ['Final airspeed', `${fmt(s.airspeed_m_s, 2)} m/s`, `assumed stall speed ${fmt(meta.stall_speed_m_s, 2)} m/s`],
      ['Final flapping', `${fmt(s.flap_freq_hz, 1)} Hz`, ''],
      ['Final heading', `${fmt(s.heading_deg, 0)}°`, 'clockwise from north'],
      ['Charge used', `${fmt(s.charge_used_mah, 2)} mAh`, `of ${fmt(s.battery_capacity_mah, 0)} mAh`],
    ];
    const box = $('stats');
    box.replaceChildren();
    items.forEach(([label, value, sub]) => {
      const d = el('div', undefined, 'stat');
      d.append(el('small', label), el('b', value));
      if (sub) d.append(el('span', ' ' + sub));
      box.append(d);
    });
  }
  async function run() {
    if (busy || !meta) return;
    busy = true;
    setControls(false);
    const key = $('scenario').value, notch = Number($('notch').value);
    const sc = meta.scenarios.find((s) => s.key === key);
    setStatus(`Running "${sc.title}" at tail notch ${notch}` + (key === 'endurance' ? '. This one simulates about 12 minutes of flight and can take a while.' : '.'));
    const t0 = performance.now();
    try {
      last = await call('run', { key, notch });
      showStats(last);
      redraw();
      // compute time is not reproducible; it is labelled as such
      setStatus(`SIMULATED · ${last.fidelity} · ${last.samples} steps at ${last.dt} s, ${last.plotted} points plotted · compute time ${((performance.now() - t0) / 1000).toFixed(1)} s (not reproducible)`);
    } catch (err) {
      setStatus('Could not run: ' + err.message, true);
    }
    busy = false;
    setControls(true);
  }

  function startEngine() {
    try {
      worker = new Worker('worker.js');
    } catch (err) {
      setStatus('This browser could not start the engine worker: ' + err.message, true);
      return;
    }
    worker.onmessage = (ev) => {
      const m = ev.data;
      if (m.progress) { setStatus(m.progress + '…'); return; }
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.ok) p.resolve(m.result); else p.reject(new Error(m.error));
    };
    worker.onerror = (ev) => setStatus('Engine error: ' + (ev.message || 'failed to load'), true);
    call('init').then((res) => {
      meta = res.meta;
      $('pill-version').textContent = 'Version ' + meta.version;
      $('foot-version').textContent = meta.version;
      $('pill-fidelity').textContent = 'Fidelity: ' + meta.fidelity;
      $('fidelity-note').textContent = meta.fidelity_note;
      const sel = $('scenario');
      sel.replaceChildren();
      meta.scenarios.forEach((s) => { const o = el('option', s.title); o.value = s.key; sel.append(o); });
      const nsel = $('notch');
      nsel.replaceChildren();
      for (let n = 1; n <= meta.tail_notches; n += 1) { const o = el('option', String(n)); o.value = String(n); nsel.append(o); }
      nsel.value = String(meta.scenarios[0].notch);
      sel.addEventListener('change', describe);
      describe();
      fillTrim(res.trim);
      fillParams(meta.parameters);
      setControls(true);
      setStatus('Engine ready. Choose a scenario and run it.');
      run();
    }).catch((err) => setStatus('The engine did not start: ' + err.message, true));
  }
  $('run').addEventListener('click', run);

  /* ---------- hardware inventory ---------- */
  let inventory = [];
  function fillInventory() {
    const level = $('inv-filter').value;
    const rows = inventory.filter((i) => level === 'All' || i.confidence === level);
    const body = $('inventory').tBodies[0];
    body.replaceChildren();
    const mark = { VERIFIED: '[V] VERIFIED', LIKELY: '[L] LIKELY', UNKNOWN: '[?] UNKNOWN' };
    rows.forEach((i) => {
      const tr = el('tr');
      tr.append(el('td', i.category), el('td', i.item), el('td', i.value || DASH),
        el('td', mark[i.confidence], 'conf ' + i.confidence), el('td', i.source || DASH), el('td', i.notes || ''));
      body.append(tr);
    });
    const n = (k) => inventory.filter((i) => i.confidence === k).length;
    $('inv-count').textContent = `${rows.length} shown · ${n('VERIFIED')} verified, ${n('LIKELY')} likely, ${n('UNKNOWN')} unknown`;
  }
  $('inv-filter').addEventListener('change', fillInventory);
  fetch('data/hardware_inventory.json', { cache: 'no-cache' })
    .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then((d) => { inventory = d.items; fillInventory(); })
    .catch((err) => { $('inv-count').textContent = 'Inventory could not be loaded: ' + err.message; $('inv-count').classList.add('err'); });

  redraw();
  startEngine();
})();
