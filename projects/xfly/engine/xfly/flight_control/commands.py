"""Control commands and where they may go.

The manual states the aircraft has two controls: power (altitude) and steering.
`ControlCommand` models exactly those two as normalised values. How (or whether)
they map onto bytes on the radio link is unknown, so `HardwareSink` has no
encoder and raises on every call.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol

from ..safety.modes import ControlLockedError, ModeManager


@dataclass(frozen=True)
class ControlCommand:
    throttle: float = 0.0  # 0 .. 1
    steer: float = 0.0  # -1 (left) .. +1 (right)

    def __post_init__(self) -> None:
        for name, lo in (("throttle", 0.0), ("steer", -1.0)):
            v = getattr(self, name)
            if v != v or v in (float("inf"), float("-inf")):
                raise ValueError(f"{name} must be finite")
            object.__setattr__(self, name, min(1.0, max(lo, float(v))))

    @classmethod
    def neutral(cls) -> "ControlCommand":
        return cls(0.0, 0.0)


class CommandSink(Protocol):
    def send(self, command: ControlCommand) -> None: ...


class RecordingSink:
    """Simulation-side sink: keeps the latest command for the simulator to read."""

    def __init__(self) -> None:
        self.latest = ControlCommand.neutral()
        self.count = 0

    def send(self, command: ControlCommand) -> None:
        self.latest = command
        self.count += 1


class HardwareSink:
    """The only path towards the aircraft. Locked."""

    def __init__(self, modes: ModeManager) -> None:
        self._modes = modes

    def send(self, command: ControlCommand) -> None:
        self._modes.assert_write_allowed("flight command to aircraft")
        # Unreachable in this build. Deliberately no packet encoder: the protocol is unknown.
        raise ControlLockedError("No verified command encoding exists for the X-Fly.")
