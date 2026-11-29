"""Step-response metrics for control studies."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np


@dataclass(frozen=True)
class StepMetrics:
    initial: float
    final: float
    rise_time_s: float | None  # 10 % -> 90 % of the change
    overshoot_fraction: float  # peak excursion beyond final, relative to the change; 0 if none
    settling_time_s: float | None  # last time outside +/- band of final


def step_metrics(t, y, *, t_step: float = 0.0, band: float = 0.02, tail_fraction: float = 0.1) -> StepMetrics:
    """Metrics of a response to a step applied at `t_step`.

    `final` is the mean of the last `tail_fraction` of the record, so the record
    must be long enough to have settled.
    """
    t = np.asarray(t, dtype=float)
    y = np.asarray(y, dtype=float)
    if t.shape != y.shape or t.size < 10:
        raise ValueError("t and y must be equal-length arrays of at least 10 samples")
    after = t >= t_step
    ta, ya = t[after] - t_step, y[after]
    initial = float(y[~after][-1]) if (~after).any() else float(ya[0])
    n_tail = max(1, int(len(ya) * tail_fraction))
    final = float(ya[-n_tail:].mean())
    change = final - initial
    if abs(change) < 1e-12:
        return StepMetrics(initial, final, None, 0.0, None)

    norm = (ya - initial) / change
    i10 = np.argmax(norm >= 0.1)
    i90 = np.argmax(norm >= 0.9)
    rise = float(ta[i90] - ta[i10]) if norm.max() >= 0.9 else None
    overshoot = max(0.0, float(norm.max() - 1.0))
    outside = np.nonzero(np.abs(norm - 1.0) > band)[0]
    if outside.size == 0:
        settle = 0.0
    elif outside[-1] + 1 < len(ta):
        settle = float(ta[outside[-1] + 1])
    else:
        settle = None
    return StepMetrics(initial, final, rise, overshoot, settle)
