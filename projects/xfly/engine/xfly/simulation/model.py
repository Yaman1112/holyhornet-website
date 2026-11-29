"""Cycle-averaged point-mass ornithopter model.

State (SI, local ENU: x east, y north, z up):

    x, y, z      position, m
    v            airspeed, m/s
    gamma        flight-path angle, rad (positive climbing)
    psi          heading, rad, clockwise from north
    phi          bank angle, rad (positive right)
    f            flapping frequency, Hz
    used         battery charge used, mAh

Inputs: throttle in [0, 1], steer in [-1, 1] (positive right), tail notch 1..4.

Equations (wingbeat-averaged, thrust along the velocity vector):

    m dv/dt        = T - D - W sin(gamma)
    m v dgamma/dt  = L cos(phi) - W cos(gamma)
    v cos(gamma) dpsi/dt = (L / m) sin(phi)
    df/dt          = (throttle * f_max - f) / tau_f
    dphi/dt        = (steer * phi_max - phi) / tau_phi
    T = T_max (f / f_max)^2 max(0, 1 - v / v_T0)
    L = q S C_L(notch),  D = q S (C_D0 + k C_L^2),  q = rho v^2 / 2

What this leaves out: wingbeat-frequency body oscillation, pitch dynamics and
angle of attack as a state, lift produced by flapping itself, the real steering
mechanism (wing distortion), the onboard straight-flight and anti-stall
assistance, gusts, and ground effect. The tail notch only selects a trim lift
coefficient. See params.py for which numbers are assumed.

Integration: classical RK4, fixed step, inputs held over the step. No random
numbers and no wall clock, so a repeated run is bit-identical.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Callable

import numpy as np

from .params import FIDELITY, FIDELITY_NOTE, XFlyParameters

STATE_NAMES = ("x", "y", "z", "v", "gamma", "psi", "phi", "f", "used")
V_FLOOR = 0.3  # m/s, keeps 1/v finite; below this the point-mass equations mean nothing anyway

CHANNELS: dict[str, tuple[str, str]] = {
    # id: (unit, label)
    "t": ("s", "Time"),
    "x": ("m", "East position"),
    "y": ("m", "North position"),
    "z": ("m", "Height"),
    "v": ("m/s", "Airspeed"),
    "gamma": ("rad", "Flight-path angle"),
    "psi": ("rad", "Heading"),
    "phi": ("rad", "Bank angle"),
    "f": ("Hz", "Flapping frequency"),
    "used": ("mAh", "Charge used"),
    "throttle": ("1", "Throttle input"),
    "steer": ("1", "Steering input"),
    "thrust": ("N", "Thrust"),
    "lift": ("N", "Lift"),
    "drag": ("N", "Drag"),
    "climb_rate": ("m/s", "Climb rate"),
    "turn_rate": ("rad/s", "Turn rate"),
    "current": ("A", "Battery current"),
    "voltage": ("V", "Battery terminal voltage"),
    "soc": ("1", "State of charge"),
    "below_stall_speed": ("1", "Airspeed below 1 g stall speed"),
    "battery_low": ("1", "Battery below warning level"),
    "battery_empty": ("1", "Battery empty, motor cut"),
}


@dataclass(frozen=True)
class Inputs:
    throttle: float = 0.0
    steer: float = 0.0

    def clamped(self) -> "Inputs":
        return Inputs(min(1.0, max(0.0, float(self.throttle))), min(1.0, max(-1.0, float(self.steer))))


@dataclass(frozen=True)
class InitialState:
    x: float = 0.0
    y: float = 0.0
    z: float = 1.5
    v: float = 3.0
    gamma: float = 0.0
    psi: float = 0.0
    phi: float = 0.0
    f: float = 0.0
    used: float = 0.0

    def vector(self) -> np.ndarray:
        return np.array([getattr(self, n) for n in STATE_NAMES], dtype=float)


def forces(p: XFlyParameters, v: float, f: float, notch: int) -> tuple[float, float, float]:
    """(thrust, lift, drag) in newtons."""
    q = 0.5 * p.rho_kg_m3 * v * v
    cl = p.cl_trim(notch)
    lift = q * p.wing_area_m2 * cl
    drag = q * p.wing_area_m2 * p.cd(cl)
    fr = max(0.0, f) / p.flap_freq_max_hz
    thrust = p.thrust_max_n * fr * fr * max(0.0, 1.0 - v / p.thrust_zero_speed_m_s)
    return thrust, lift, drag


def electrical(p: XFlyParameters, f: float, used_mah: float) -> tuple[float, float, float]:
    """(current A, terminal voltage V, state of charge 0..1) for flapping frequency f."""
    soc = max(0.0, 1.0 - used_mah / p.battery_capacity_mah)
    v_oc = p.battery_v_empty + (p.battery_v_full - p.battery_v_empty) * soc
    fr = max(0.0, f) / p.flap_freq_max_hz
    power = p.power_friction_full_w * fr + p.power_aero_full_w * fr**3 + p.power_avionics_w
    disc = v_oc * v_oc - 4.0 * p.battery_r_int_ohm * power
    if disc <= 0.0:  # demanded power exceeds what the cell can deliver; sits at the maximum-power point
        current = v_oc / (2.0 * p.battery_r_int_ohm)
    else:
        current = (v_oc - math.sqrt(disc)) / (2.0 * p.battery_r_int_ohm)
    return current, v_oc - current * p.battery_r_int_ohm, soc


def derivatives(p: XFlyParameters, y: np.ndarray, u: Inputs, notch: int) -> np.ndarray:
    _, _, _, v, gamma, psi, phi, f, used = y
    v_eff = max(v, V_FLOOR)
    empty = used >= p.battery_capacity_mah
    throttle = 0.0 if empty else u.throttle
    thrust, lift, drag = forces(p, v_eff, f, notch)
    m, w = p.mass_kg, p.weight_n
    cg = math.cos(gamma)
    cg_safe = cg if abs(cg) > 0.1 else math.copysign(0.1, cg if cg != 0 else 1.0)
    current, _, _ = electrical(p, f, used)
    return np.array(
        [
            v * cg * math.sin(psi),
            v * cg * math.cos(psi),
            v * math.sin(gamma),
            (thrust - drag - w * math.sin(gamma)) / m,
            (lift * math.cos(phi) - w * cg) / (m * v_eff),
            lift * math.sin(phi) / (m * v_eff * cg_safe),
            (u.steer * p.bank_max_rad - phi) / p.bank_time_constant_s,
            (throttle * p.flap_freq_max_hz - f) / p.flap_time_constant_s,
            0.0 if empty else current * 1000.0 / 3600.0,  # A -> mAh/s
        ]
    )


def rk4_step(p: XFlyParameters, y: np.ndarray, u: Inputs, notch: int, dt: float) -> np.ndarray:
    k1 = derivatives(p, y, u, notch)
    k2 = derivatives(p, y + 0.5 * dt * k1, u, notch)
    k3 = derivatives(p, y + 0.5 * dt * k2, u, notch)
    k4 = derivatives(p, y + dt * k3, u, notch)
    out = y + (dt / 6.0) * (k1 + 2.0 * k2 + 2.0 * k3 + k4)
    out[3] = max(out[3], 0.0)
    out[7] = max(out[7], 0.0)
    out[8] = min(out[8], p.battery_capacity_mah)
    return out


@dataclass
class SimResult:
    """Columnar record of one run. Everything in it is simulated."""

    channels: dict[str, np.ndarray]
    dt: float
    notch: int
    params: XFlyParameters
    ended: str  # "duration" | "ground" | "battery"
    provenance: str = "simulated"
    fidelity: str = FIDELITY
    fidelity_note: str = FIDELITY_NOTE

    def __getitem__(self, name: str) -> np.ndarray:
        return self.channels[name]

    @property
    def n(self) -> int:
        return len(self.channels["t"])

    def unit(self, name: str) -> str:
        return CHANNELS[name][0]

    def last(self, name: str) -> float:
        return float(self.channels[name][-1])


Controller = Callable[[float, dict[str, float]], Inputs]


def state_dict(t: float, y: np.ndarray) -> dict[str, float]:
    d = {n: float(y[i]) for i, n in enumerate(STATE_NAMES)}
    d["t"] = t
    return d


class Simulator:
    """Steppable simulator. `run()` is the batch form; the ground station calls `step()`."""

    def __init__(
        self,
        params: XFlyParameters | None = None,
        *,
        notch: int = 3,
        initial: InitialState | None = None,
        dt: float = 0.005,
    ) -> None:
        if dt <= 0:
            raise ValueError("dt must be positive")
        self.params = params or XFlyParameters()
        self.params.cl_trim(notch)  # validates
        self.notch = notch
        self.dt = dt
        self._initial = initial or InitialState()
        self.reset()

    def reset(self) -> None:
        self.t = 0.0
        self.y = self._initial.vector()
        self.ended: str | None = None
        self._rows: list[tuple] = []
        self._record(Inputs())

    def _record(self, u: Inputs) -> None:
        p, y = self.params, self.y
        v, gamma, phi, f, used = y[3], y[4], y[6], y[7], y[8]
        thrust, lift, drag = forces(p, max(v, V_FLOOR), f, self.notch)
        current, voltage, soc = electrical(p, f, used)
        cg = math.cos(gamma)
        turn_rate = lift * math.sin(phi) / (p.mass_kg * max(v, V_FLOOR) * (cg if abs(cg) > 0.1 else 0.1))
        self._rows.append(
            (
                self.t, *y, u.throttle, u.steer, thrust, lift, drag, v * math.sin(gamma), turn_rate,
                current, voltage, soc,
                1.0 if v < p.stall_speed_m_s else 0.0,
                1.0 if soc < p.battery_low_fraction else 0.0,
                1.0 if used >= p.battery_capacity_mah else 0.0,
            )
        )

    def state(self) -> dict[str, float]:
        return state_dict(self.t, self.y)

    def step(self, inputs: Inputs) -> dict[str, float]:
        """Advance one dt. After the run has ended this is a no-op that returns the final state."""
        if self.ended is not None:
            return self.state()
        u = inputs.clamped()
        self.y = rk4_step(self.params, self.y, u, self.notch, self.dt)
        self.t = round(self.t + self.dt, 10)
        if self.y[2] <= 0.0:
            self.y[2] = 0.0
            self.ended = "ground"
        self._record(u)
        return self.state()

    def result(self, ended: str | None = None) -> SimResult:
        names = list(CHANNELS)
        arr = np.array(self._rows, dtype=float)
        return SimResult(
            channels={n: arr[:, i].copy() for i, n in enumerate(names)},
            dt=self.dt,
            notch=self.notch,
            params=self.params,
            ended=ended or self.ended or "duration",
        )

    def run(self, duration_s: float, controller: Controller, *, stop_on_empty: bool = False) -> SimResult:
        steps = int(round(duration_s / self.dt))
        for _ in range(steps):
            self.step(controller(self.t, self.state()))
            if self.ended is not None:
                break
            if stop_on_empty and self.y[8] >= self.params.battery_capacity_mah:
                self.ended = "battery"
                break
        return self.result()


@dataclass(frozen=True)
class Trim:
    notch: int
    airspeed_m_s: float
    throttle: float
    flap_freq_hz: float
    lift_to_drag: float
    current_a: float
    feasible: bool


def trim_level(p: XFlyParameters, notch: int) -> Trim:
    """Closed-form steady level flight: L = W fixes airspeed, T = D fixes frequency."""
    cl = p.cl_trim(notch)
    v = math.sqrt(2.0 * p.weight_n / (p.rho_kg_m3 * p.wing_area_m2 * cl))
    ld = cl / p.cd(cl)
    t_req = p.weight_n / ld
    avail = p.thrust_max_n * max(0.0, 1.0 - v / p.thrust_zero_speed_m_s)
    feasible = avail >= t_req and avail > 0.0
    fr = math.sqrt(t_req / avail) if avail > 0.0 else float("inf")
    f = fr * p.flap_freq_max_hz
    current = electrical(p, f, 0.5 * p.battery_capacity_mah)[0] if feasible else float("nan")
    return Trim(notch, v, fr, f, ld, current, feasible)


def glide_steady(p: XFlyParameters, notch: int) -> tuple[float, float]:
    """Closed-form steady power-off glide: (airspeed m/s, flight-path angle rad, negative)."""
    cl = p.cl_trim(notch)
    gamma = -math.atan(p.cd(cl) / cl)
    v = math.sqrt(2.0 * p.weight_n * math.cos(gamma) / (p.rho_kg_m3 * p.wing_area_m2 * cl))
    return v, gamma
