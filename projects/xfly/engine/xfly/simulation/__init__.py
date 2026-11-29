"""Simulation-only ornithopter model. Nothing here touches the radio."""

from .model import (
    CHANNELS,
    InitialState,
    Inputs,
    SimResult,
    Simulator,
    Trim,
    glide_steady,
    trim_level,
)
from .params import FIDELITY, FIDELITY_NOTE, XFlyParameters, provenance
from .scenarios import SCENARIOS, Scenario, run_scenario

__all__ = [
    "CHANNELS",
    "FIDELITY",
    "FIDELITY_NOTE",
    "InitialState",
    "Inputs",
    "SCENARIOS",
    "Scenario",
    "SimResult",
    "Simulator",
    "Trim",
    "XFlyParameters",
    "glide_steady",
    "provenance",
    "run_scenario",
    "trim_level",
]
