from dataclasses import dataclass, field
from enum import Enum

from pcb.types import ViaSpec, check_size


class Side(Enum):
    LEFT = "left"
    RIGHT = "right"
    BOTH = "both"


@dataclass
class ShieldingOptions:
    via: ViaSpec = field(default_factory=ViaSpec)
    pitch_mm: float = 1.27           # Distance between vias along the route.
    offset_mm: float = 0.5           # Gap from the edge of the track to the edge of the via.
    side: Side = Side.BOTH
    net_name: str = "GND"
    refill_zones: bool = True
    cross_inner_zones: bool = False  # Go through the zones other nets have on inner layers.

    def validate(self) -> None:
        self.via.validate()
        check_size("Pitch", self.pitch_mm)
        check_size("Track-to-via gap", self.offset_mm, minimum=0.0)
        min_pitch = self.via.copper_diameter_mm + self.via.clearance_mm
        if self.pitch_mm < min_pitch:
            raise ValueError(
                f"Pitch must be at least {min_pitch:g} mm (via copper diameter + clearance)"
            )
        if self.offset_mm < self.via.clearance_mm:
            raise ValueError(
                f"Track-to-via gap must be at least the clearance ({self.via.clearance_mm:g} mm)"
            )
        if not self.net_name:
            raise ValueError("Net name is required")


@dataclass
class ShieldingResult:
    placed: int = 0
    skipped: int = 0
    skipped_inner_zones: int = 0  # Subset of skipped: only a zone of another net on an inner layer is in the way.
    tracks_processed: int = 0
    cancelled: bool = False
    group_id: str = ""
    group_error: str = ""
    refilled: bool = False
    refill_error: str = ""
