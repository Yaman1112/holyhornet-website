"""Operating modes and the hardware write lock.

Three modes are kept strictly apart:

* SIMULATION               - no radio traffic at all.
* READ_ONLY_HARDWARE       - scan, connect, discover, read, subscribe. No writes
                             to characteristics.
* REAL_HARDWARE_CONTROL    - writing flight commands to the aircraft.

REAL_HARDWARE_CONTROL cannot be entered in this build. There is no flag, config
key or environment variable that unlocks it: `REAL_CONTROL_AVAILABLE` is a
constant, and changing it is a reviewed code change that must come with the
evidence listed in `REAL_CONTROL_UNLOCK_REQUIREMENTS`.
"""

from __future__ import annotations

from enum import Enum

#: Constant, not configuration. See module docstring.
REAL_CONTROL_AVAILABLE = False

REAL_CONTROL_UNLOCK_REQUIREMENTS: tuple[str, ...] = (
    "Control characteristic and packet layout documented in docs/protocols/ from captured traffic, "
    "reproduced in at least two independent captures.",
    "Every byte of a command packet has a known meaning, range and safe value; no guessed fields.",
    "Throttle-zero and disconnect behaviour of the aircraft measured on the bench with wings restrained.",
    "Link-loss watchdog and operator confirmation exercised in tests and on the bench.",
    "Bench test plan in docs/testing/ executed and signed off by the owner.",
    "Explicit written authorisation from the owner for real aircraft control testing.",
)


class OperatingMode(Enum):
    SIMULATION = "simulation"
    READ_ONLY_HARDWARE = "read_only_hardware"
    REAL_HARDWARE_CONTROL = "real_hardware_control"

    @property
    def label(self) -> str:
        return {
            "simulation": "SIMULATION MODE",
            "read_only_hardware": "READ-ONLY HARDWARE MODE",
            "real_hardware_control": "REAL HARDWARE CONTROL MODE",
        }[self.value]


class Provenance(Enum):
    """Where a displayed or stored value came from. Every value carries one."""

    SIMULATED = "simulated"
    MEASURED = "measured"  # read from the hardware over the radio
    VERIFIED_FLIGHT = "verified_flight"  # measured and confirmed in a logged flight test


class ControlLockedError(PermissionError):
    """Raised on any attempt to enter real control or write to the aircraft."""


class ModeManager:
    """Holds the current mode and answers 'is this action allowed?'."""

    def __init__(self, mode: OperatingMode = OperatingMode.SIMULATION) -> None:
        if mode is OperatingMode.REAL_HARDWARE_CONTROL:
            raise ControlLockedError(self._locked_message())
        self._mode = mode
        self._listeners: list = []

    @property
    def mode(self) -> OperatingMode:
        return self._mode

    def subscribe(self, callback) -> None:
        self._listeners.append(callback)

    def set_mode(self, mode: OperatingMode) -> None:
        if mode is OperatingMode.REAL_HARDWARE_CONTROL and not REAL_CONTROL_AVAILABLE:
            raise ControlLockedError(self._locked_message())
        self._mode = mode
        for cb in list(self._listeners):
            cb(mode)

    def radio_allowed(self) -> bool:
        return self._mode is not OperatingMode.SIMULATION

    def assert_radio_allowed(self) -> None:
        if not self.radio_allowed():
            raise ControlLockedError(
                "Radio access is not allowed in SIMULATION MODE. Switch to READ-ONLY HARDWARE MODE first."
            )

    def assert_write_allowed(self, what: str = "characteristic write") -> None:
        """Always raises in this build."""
        if self._mode is OperatingMode.REAL_HARDWARE_CONTROL and REAL_CONTROL_AVAILABLE:
            return
        raise ControlLockedError(
            f"Blocked: {what}. Writing to the aircraft is disabled. " + self._locked_message()
        )

    @staticmethod
    def _locked_message() -> str:
        return (
            "REAL HARDWARE CONTROL MODE is locked in this build. It needs a verified protocol, "
            "a completed bench test plan and the owner's explicit authorisation "
            "(see xfly.safety.REAL_CONTROL_UNLOCK_REQUIREMENTS)."
        )
