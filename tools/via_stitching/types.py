from dataclasses import dataclass, field
from enum import Enum

from pcb.types import ViaSpec, check_size


class PatternKind(Enum):
    RECTANGULAR = "rectangular"
    CONCENTRIC = "concentric"


@dataclass
class StitchingOptions:
    via: ViaSpec = field(default_factory=ViaSpec)
    pattern: PatternKind = PatternKind.RECTANGULAR
    grid_mm: float = 2.54
    net_name: str = "GND"
    refill_zones: bool = True
    cross_inner_zones: bool = False  # Go through the zones other nets have on inner layers.

    def validate(self) -> None:
        self.via.validate()
        check_size("Grid", self.grid_mm)
        if self.grid_mm < self.via.copper_diameter_mm:
            raise ValueError("Grid cannot be smaller than the via copper diameter")
        if not self.net_name:
            raise ValueError("Net name is required")


@dataclass
class StitchingResult:
    placed: int = 0
    skipped: int = 0
    skipped_single_layer: int = 0  # Subset of skipped: only one layer of the net to connect.
    skipped_inner_zones: int = 0   # Subset of skipped: only a zone of another net on an inner layer is in the way.
    zones_processed: int = 0
    zones_unfilled: int = 0
    used_selection: bool = False
    cancelled: bool = False
    group_error: str = ""
    refilled: bool = False
    refill_error: str = ""
