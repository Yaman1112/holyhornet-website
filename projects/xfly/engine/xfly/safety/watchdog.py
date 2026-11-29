"""Link-loss watchdog and operator confirmation.

Both take time as an argument (no wall clock inside), so they are deterministic
and usable from the simulator, from tests and, later, from a hardware loop.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass
class LinkWatchdog:
    """Declares the link lost when no heartbeat arrived within `timeout_s`.

    While lost, `filter()` forces throttle to zero and steering to neutral.
    After the link returns the output stays at zero until the operator brings
    the throttle input back to zero once (`rearm_required`), so a held-down
    throttle cannot restart the wings by surprise.
    """

    timeout_s: float = 0.5
    _last_heartbeat: float | None = None
    _lost: bool = True
    _rearm_required: bool = True

    def heartbeat(self, t: float) -> None:
        self._last_heartbeat = t

    def update(self, t: float) -> bool:
        """Advance to time t. Returns True while the link is considered lost."""
        was_lost = self._lost
        self._lost = self._last_heartbeat is None or (t - self._last_heartbeat) > self.timeout_s
        if self._lost and not was_lost:
            self._rearm_required = True
        return self._lost

    @property
    def lost(self) -> bool:
        return self._lost

    @property
    def rearm_required(self) -> bool:
        return self._rearm_required

    def filter(self, throttle: float, steer: float) -> tuple[float, float]:
        if self._lost:
            return 0.0, 0.0
        if self._rearm_required:
            if throttle <= 0.0:
                self._rearm_required = False
            return 0.0, 0.0
        return throttle, steer


class OperatorConfirmation:
    """A two-step confirmation: request, then confirm with the same token within a window."""

    def __init__(self, window_s: float = 10.0) -> None:
        self.window_s = window_s
        self._pending: tuple[str, float] | None = None
        self._confirmed: set[str] = set()

    def request(self, action: str, t: float) -> None:
        self._pending = (action, t)

    def confirm(self, action: str, t: float) -> bool:
        if self._pending is None:
            return False
        pending_action, t0 = self._pending
        self._pending = None
        if pending_action != action or (t - t0) > self.window_s or t < t0:
            return False
        self._confirmed.add(action)
        return True

    def is_confirmed(self, action: str) -> bool:
        return action in self._confirmed

    def revoke(self, action: str | None = None) -> None:
        if action is None:
            self._confirmed.clear()
        else:
            self._confirmed.discard(action)
