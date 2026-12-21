"""Types shared by the tools that place vias."""
from dataclasses import dataclass


_MIN_SIZE_MM = 0.001
_MAX_SIZE_MM = 1000.0


def check_size(name: str, value: float, minimum: float = _MIN_SIZE_MM) -> None:
    # Written so that NaN, which fails every comparison, is rejected too.
    if not minimum <= value <= _MAX_SIZE_MM:
        raise ValueError(f"{name} must be between {minimum} and {_MAX_SIZE_MM:g} mm")


@dataclass
class ViaSpec:
    copper_diameter_mm: float = 0.45
    drill_diameter_mm: float = 0.20
    clearance_mm: float = 0.127

    def validate(self) -> None:
        check_size("Copper diameter", self.copper_diameter_mm)
        check_size("Drill diameter", self.drill_diameter_mm)
        check_size("Clearance", self.clearance_mm, minimum=0.0)
        if self.drill_diameter_mm >= self.copper_diameter_mm:
            raise ValueError("Drill must be smaller than copper diameter")


@dataclass(frozen=True)
class DesignRules:
    """Board minimums from Board Setup > Constraints, in nm."""
    min_clearance: int
    min_via_diameter: int
    min_through_drill: int
    min_via_annular_width: int
    copper_edge_clearance: int
    hole_clearance: int
    hole_to_hole: int
    source: str = ""  # File the values came from, or "" for KiCad's defaults.


@dataclass
class ViaGroupInfo:
    group_id: str
    name: str
    net_name: str
    via_ids: list[str]
    created_timestamp: int  # 0 if name has no timestamp suffix
    copper_diameter: int = 0  # Of its first via, in nm.
    drill_diameter: int = 0

    @property
    def via_count(self) -> int:
        return len(self.via_ids)
