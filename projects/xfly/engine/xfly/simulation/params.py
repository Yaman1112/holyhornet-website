"""Model parameters with provenance.

Every number is tagged:

* MANUAL   - printed in the official X-Fly manual (v2, 07-07-2025).
* DERIVED  - computed from MANUAL values by the stated formula.
* ASSUMED  - an engineering placeholder. Not measured on the aircraft, not from
             the manufacturer. Replace it when a measurement exists.

Most of the aerodynamics is ASSUMED, so the model is educational fidelity: it
shows the right kind of behaviour, not this aircraft's numbers.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, fields

G0 = 9.80665  # m/s^2, standard gravity
RHO0 = 1.225  # kg/m^3, ISA sea level

FIDELITY = "educational"
FIDELITY_NOTE = (
    "Cycle-averaged point-mass model. Mass, span, wing loading, maximum flapping frequency, "
    "maximum thrust and battery ratings are from the manual; lift, drag, thrust-versus-speed, "
    "steering response and electrical power are assumed. No flight or bench data has been used."
)


@dataclass(frozen=True)
class XFlyParameters:
    # --- MANUAL ---
    mass_kg: float = 0.0122
    span_m: float = 0.380
    wing_loading_kg_m2: float = 0.37  # 3.7 g/dm^2
    flap_freq_max_hz: float = 18.0
    thrust_max_n: float = 0.011 * G0  # "Max wing thrust: 11 g"
    battery_capacity_mah: float = 58.0
    battery_nominal_v: float = 3.7
    battery_current_max_a: float = 1.1  # "20 C - 1100 mA"
    battery_low_fraction: float = 0.15  # app warns below 15 %
    tail_notches: int = 4

    # --- ASSUMED ---
    cl_notch_fast: float = 0.45  # trim lift coefficient at tail notch 1 (low tail, fast)
    cl_notch_slow: float = 0.95  # trim lift coefficient at tail notch 4 (high tail, slow)
    cl_max: float = 1.20
    cd0: float = 0.09
    oswald_e: float = 0.70
    thrust_zero_speed_m_s: float = 9.0  # airspeed at which flapping thrust falls to zero
    flap_time_constant_s: float = 0.15  # throttle -> flapping frequency lag
    bank_max_rad: float = math.radians(40.0)  # bank reached at full steering input
    bank_time_constant_s: float = 0.25
    power_friction_full_w: float = 1.0  # electrical power term proportional to frequency
    power_aero_full_w: float = 1.6  # electrical power term proportional to frequency cubed
    power_avionics_w: float = 0.15
    battery_r_int_ohm: float = 0.6
    battery_v_full: float = 4.2
    battery_v_empty: float = 3.3

    # --- environment ---
    rho_kg_m3: float = RHO0
    g_m_s2: float = G0

    # --- DERIVED ---
    @property
    def weight_n(self) -> float:
        return self.mass_kg * self.g_m_s2

    @property
    def wing_area_m2(self) -> float:
        """mass / wing loading."""
        return self.mass_kg / self.wing_loading_kg_m2

    @property
    def aspect_ratio(self) -> float:
        return self.span_m**2 / self.wing_area_m2

    @property
    def induced_k(self) -> float:
        return 1.0 / (math.pi * self.aspect_ratio * self.oswald_e)

    @property
    def stall_speed_m_s(self) -> float:
        """1 g stall speed for the assumed cl_max."""
        return math.sqrt(2.0 * self.weight_n / (self.rho_kg_m3 * self.wing_area_m2 * self.cl_max))

    def cl_trim(self, notch: int) -> float:
        """Trim lift coefficient for a tail notch (1 = fast ... tail_notches = slow). ASSUMED linear."""
        if not 1 <= notch <= self.tail_notches:
            raise ValueError(f"tail notch must be 1..{self.tail_notches}, got {notch}")
        frac = (notch - 1) / (self.tail_notches - 1)
        return self.cl_notch_fast + frac * (self.cl_notch_slow - self.cl_notch_fast)

    def cd(self, cl: float) -> float:
        return self.cd0 + self.induced_k * cl * cl


_MANUAL = {
    "mass_kg": "manual p.3 'X-Fly weight: 12.2 g'",
    "span_m": "manual p.1 'Wingspan 380 mm'",
    "wing_loading_kg_m2": "manual p.4 'Ratio weight/wing area: 3.7 g/dm2'",
    "flap_freq_max_hz": "manual p.4 'Wings flapping frequency max: 18 Hz' (product page says 20 Hz)",
    "thrust_max_n": "manual p.4 'Max wing thrust: 11 g'; taken as static thrust at maximum frequency",
    "battery_capacity_mah": "manual p.3 'LiPO 58 mAh' (product page says 60 mAh)",
    "battery_nominal_v": "manual p.6 '3.7 Volt 1 cell'",
    "battery_current_max_a": "manual p.3 '20 C- 1100 mA'",
    "battery_low_fraction": "manual p.32 'When it drops below 15%'",
    "tail_notches": "manual p.31 'tail angle is adjustable (4 notches)'",
}
_ENV = {"rho_kg_m3": "ISA sea level", "g_m_s2": "standard gravity"}


def provenance() -> dict[str, tuple[str, str]]:
    """name -> (MANUAL | ASSUMED | ENVIRONMENT, note) for every field."""
    out: dict[str, tuple[str, str]] = {}
    for f in fields(XFlyParameters):
        if f.name in _MANUAL:
            out[f.name] = ("MANUAL", _MANUAL[f.name])
        elif f.name in _ENV:
            out[f.name] = ("ENVIRONMENT", _ENV[f.name])
        else:
            out[f.name] = ("ASSUMED", "engineering placeholder; not measured on the aircraft")
    return out
