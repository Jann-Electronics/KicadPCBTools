from dataclasses import dataclass, field
from enum import Enum

from pcb.types import ViaSpec, check_size


class PatternKind(Enum):
    RECTANGULAR = "rectangular"
    CONCENTRIC = "concentric"


class FillKind(Enum):
    AREA = "area"
    EDGE = "edge"


@dataclass
class StitchingOptions:
    via: ViaSpec = field(default_factory=ViaSpec)
    extra_clearance_mm: float = 0.0  # Added to the clearance of the board, except to the net of the vias.
    pattern: PatternKind = PatternKind.RECTANGULAR
    grid_mm: float = 2.54         # On the edge, the distance between vias.
    fill: FillKind = FillKind.AREA
    edge_gap_mm: float = 0.5      # From the edge of the zone or the board to the edge of the via.
    net_name: str = "GND"
    refill: str = "all"  # One of refill.MODES.
    skip_zones: frozenset[str] = frozenset()   # Zones of the net that are not filled, by id.
    cross_zones: frozenset[str] = frozenset()  # Zones of other nets the vias can go through, by id.
    single_zones: frozenset[str] = frozenset()  # Zones of the net filled even where no other layer connects, by id.

    def validate(self) -> None:
        self.via.validate()
        check_size("Grid", self.grid_mm)
        check_size("Distance to edge", self.edge_gap_mm, minimum=0.0)
        check_size("Extra clearance", self.extra_clearance_mm, minimum=0.0)
        if self.grid_mm < self.via.copper_diameter_mm:
            raise ValueError("Grid cannot be smaller than the via copper diameter")
        if not self.net_name:
            raise ValueError("Net name is required")


@dataclass
class StitchingResult:
    placed: int = 0
    skipped: int = 0
    reasons: dict[str, int] = field(default_factory=dict)  # Skip value -> spots.
    zone_vias: dict[str, int] = field(default_factory=dict)  # Zone id of the net -> new vias in its copper.
    zone_reasons: dict[str, dict[str, int]] = field(default_factory=dict)  # The same as reasons, by zone id.
    blocked: dict[str, int] = field(default_factory=dict)  # Zone id -> spots lost only because of zones like it.
    crossed: dict[str, int] = field(default_factory=dict)  # Zone id of another net -> vias that go through it.
    zones_processed: int = 0
    zones_unfilled: int = 0
    cancelled: bool = False
    group_id: str = ""
    group_error: str = ""
    refilled: bool = False
    refill_error: str = ""
