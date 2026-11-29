"""Named simulation scenarios. Each is deterministic."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Callable

from ..flight_control.controllers import AltitudeHold
from .model import Controller, InitialState, Inputs, SimResult, Simulator, trim_level
from .params import XFlyParameters


@dataclass(frozen=True)
class Scenario:
    key: str
    title: str
    description: str
    duration_s: float
    notch: int
    build: Callable[[XFlyParameters, int], tuple[InitialState, Controller]]
    dt: float = 0.005
    stop_on_empty: bool = False


def _trimmed(p: XFlyParameters, notch: int, z: float) -> tuple[InitialState, float]:
    tr = trim_level(p, notch)
    if not tr.feasible:
        raise ValueError(f"no level trim at tail notch {notch} with these parameters")
    return InitialState(z=z, v=tr.airspeed_m_s, f=tr.flap_freq_hz), tr.throttle


def _hand_launch(p, notch):
    return InitialState(z=1.5, v=3.0), lambda t, s: Inputs(1.0, 0.0)


def _level_cruise(p, notch):
    init, thr = _trimmed(p, notch, 10.0)
    return init, lambda t, s: Inputs(thr, 0.0)


def _steady_turn(p, notch):
    init, thr = _trimmed(p, notch, 20.0)
    return init, lambda t, s: Inputs(thr, 0.5 if t >= 2.0 else 0.0)


def _glide(p, notch):
    init, thr = _trimmed(p, notch, 15.0)
    return init, lambda t, s: Inputs(thr if t < 2.0 else 0.0, 0.0)


def _throttle_step(p, notch):
    init, thr = _trimmed(p, notch, 10.0)
    return init, lambda t, s: Inputs(min(1.0, thr + 0.2) if t >= 2.0 else thr, 0.0)


def _endurance(p, notch):
    init, thr = _trimmed(p, notch, 10.0)
    hold = AltitudeHold(target_m=10.0, trim_throttle=thr)
    dt = 0.02

    def ctrl(t, s):
        return Inputs(hold.update(s["z"], dt), 0.0)

    return init, ctrl


SCENARIOS: dict[str, Scenario] = {
    s.key: s
    for s in (
        Scenario("hand_launch", "Hand launch and climb",
                 "Launched level at 3 m/s from 1.5 m with full throttle.", 15.0, 3, _hand_launch),
        Scenario("level_cruise", "Level cruise at trim",
                 "Starts at the closed-form level trim and holds the trim throttle.", 20.0, 3, _level_cruise),
        Scenario("steady_turn", "Right turn at half steering",
                 "Trimmed, then half right steering from t = 2 s. Throttle is not increased, so it descends.",
                 20.0, 3, _steady_turn),
        Scenario("glide", "Power-off glide",
                 "Trimmed, then throttle cut at t = 2 s from 15 m.", 30.0, 3, _glide),
        Scenario("throttle_step", "Throttle step",
                 "Trimmed, then throttle raised by 0.2 at t = 2 s.", 15.0, 3, _throttle_step),
        Scenario("endurance", "Level flight until the battery is empty",
                 "Altitude hold at 10 m from a full battery until charge runs out.", 3600.0, 3, _endurance,
                 dt=0.02, stop_on_empty=True),
    )
}


def run_scenario(key: str, *, params: XFlyParameters | None = None, notch: int | None = None) -> SimResult:
    sc = SCENARIOS[key]
    p = params or XFlyParameters()
    n = sc.notch if notch is None else notch
    initial, controller = sc.build(p, n)
    sim = Simulator(p, notch=n, initial=initial, dt=sc.dt)
    return sim.run(sc.duration_s, controller, stop_on_empty=sc.stop_on_empty)
