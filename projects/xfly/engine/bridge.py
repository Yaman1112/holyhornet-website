"""Browser bridge: called from the web worker (Pyodide). Returns JSON strings.

Runs the same xfly.simulation package as the desktop application; nothing is
re-implemented in JavaScript. Radio code is not shipped to the browser.
"""

from __future__ import annotations

import json

import numpy as np

from xfly import __version__
from xfly.simulation import (
    CHANNELS, FIDELITY, FIDELITY_NOTE, SCENARIOS, XFlyParameters, provenance, run_scenario, trim_level,
)

PLOT_CHANNELS = ("t", "x", "y", "z", "v", "f", "phi", "psi", "soc", "throttle", "current")
MAX_POINTS = 1500


def _dumps(obj) -> str:
    return json.dumps(obj, allow_nan=False)


def meta() -> str:
    p = XFlyParameters()
    prov = provenance()
    return _dumps({
        "version": __version__,
        "fidelity": FIDELITY,
        "fidelity_note": FIDELITY_NOTE,
        "tail_notches": p.tail_notches,
        "stall_speed_m_s": p.stall_speed_m_s,
        "battery_capacity_mah": p.battery_capacity_mah,
        "scenarios": [
            {"key": s.key, "title": s.title, "description": s.description, "notch": s.notch,
             "duration_s": s.duration_s}
            for s in SCENARIOS.values()
        ],
        "channels": {k: {"unit": CHANNELS[k][0], "label": CHANNELS[k][1]} for k in PLOT_CHANNELS},
        "parameters": [
            {"name": name, "value": float(getattr(p, name)), "source": src, "note": note}
            for name, (src, note) in prov.items()
        ],
    })


def trim() -> str:
    p = XFlyParameters()
    rows = []
    for n in range(1, p.tail_notches + 1):
        t = trim_level(p, n)
        rows.append({
            "notch": n,
            "feasible": t.feasible,
            "airspeed_m_s": t.airspeed_m_s,
            "throttle": t.throttle if t.feasible else None,
            "flap_freq_hz": t.flap_freq_hz if t.feasible else None,
            "lift_to_drag": t.lift_to_drag,
            "current_a": t.current_a if t.feasible else None,
            "endurance_min": (p.battery_capacity_mah / (t.current_a * 1000.0) * 60.0) if t.feasible else None,
        })
    return _dumps(rows)


def run(key: str, notch: int) -> str:
    res = run_scenario(key, notch=int(notch))
    step = max(1, -(-res.n // MAX_POINTS))
    idx = np.arange(0, res.n, step)
    if idx[-1] != res.n - 1:
        idx = np.append(idx, res.n - 1)
    series = {}
    for name in PLOT_CHANNELS:
        values = res[name][idx]
        series[name] = [float(v) if np.isfinite(v) else None for v in values]
    p = res.params
    return _dumps({
        "scenario": key,
        "notch": res.notch,
        "dt": res.dt,
        "samples": res.n,
        "plotted": int(len(idx)),
        "ended": res.ended,
        "provenance": res.provenance,
        "fidelity": res.fidelity,
        "series": series,
        "summary": {
            "time_s": res.last("t"),
            "height_m": res.last("z"),
            "height_min_m": float(res["z"].min()),
            "height_max_m": float(res["z"].max()),
            "airspeed_m_s": res.last("v"),
            "flap_freq_hz": res.last("f"),
            "heading_deg": float(np.degrees(res.last("psi")) % 360.0),
            "charge_used_mah": res.last("used"),
            "battery_capacity_mah": p.battery_capacity_mah,
            "below_stall_samples": int(res["below_stall_speed"].sum()),
        },
    })
