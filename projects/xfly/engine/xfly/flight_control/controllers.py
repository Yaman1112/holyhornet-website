"""Experimental outer-loop controllers for the simulator.

These read simulation state directly (truth). On the real aircraft neither
height nor heading is known to be available to an external controller, so
these are simulation-only studies until a measured source exists.
"""

from __future__ import annotations

import math


def wrap_pi(a: float) -> float:
    return (a + math.pi) % (2.0 * math.pi) - math.pi


class PID:
    """PID with output limits, conditional-integration anti-windup and derivative on measurement."""

    def __init__(self, kp: float, ki: float = 0.0, kd: float = 0.0, *, out_min: float = -1.0, out_max: float = 1.0):
        if out_min >= out_max:
            raise ValueError("out_min must be below out_max")
        self.kp, self.ki, self.kd = kp, ki, kd
        self.out_min, self.out_max = out_min, out_max
        self.reset()

    def reset(self) -> None:
        self._i = 0.0
        self._prev_meas: float | None = None

    def update(self, error: float, measurement: float, dt: float, bias: float = 0.0) -> float:
        if dt <= 0:
            raise ValueError("dt must be positive")
        d = 0.0 if self._prev_meas is None else -(measurement - self._prev_meas) / dt
        self._prev_meas = measurement
        unsat = bias + self.kp * error + self._i + self.kd * d
        out = min(self.out_max, max(self.out_min, unsat))
        # integrate only when not pushing further into saturation
        if out == unsat or (unsat > self.out_max and error < 0) or (unsat < self.out_min and error > 0):
            self._i += self.ki * error * dt
        return out


class AltitudeHold:
    """Throttle = trim + PID(height error). Simulation only."""

    def __init__(self, target_m: float, trim_throttle: float, kp: float = 0.08, ki: float = 0.01, kd: float = 0.10):
        self.target_m = target_m
        self.trim_throttle = trim_throttle
        self.pid = PID(kp, ki, kd, out_min=0.0, out_max=1.0)

    def update(self, height_m: float, dt: float) -> float:
        return self.pid.update(self.target_m - height_m, height_m, dt, bias=self.trim_throttle)


class HeadingHold:
    """Steering = P(heading error), heading clockwise from north. Simulation only."""

    def __init__(self, target_rad: float, kp: float = 1.2):
        self.target_rad = target_rad
        self.kp = kp

    def update(self, heading_rad: float) -> float:
        return min(1.0, max(-1.0, self.kp * wrap_pi(self.target_rad - heading_rad)))
