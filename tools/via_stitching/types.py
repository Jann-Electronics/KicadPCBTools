from dataclasses import dataclass, field
from enum import Enum

from pcb.types import ViaSpec, check_size


class PatternKind(Enum):
    RECTANGULAR = "rectangular"
    CONCENTRIC = "concentric"


class Skip(Enum):
    """Why a spot of the grid gets no via."""
    ITEM = "item"
    EDGE = "edge"
    NO_COPPER = "noCopper"
    ONE_LAYER = "oneLayer"
    EXISTING_VIA = "existingVia"
    NEW_VIA = "newVia"
    OTHER_ZONE = "otherZone"


@dataclass
class StitchingOptions:
    via: ViaSpec = field(default_factory=ViaSpec)
    pattern: PatternKind = PatternKind.RECTANGULAR
    grid_mm: float = 2.54
    net_name: str = "GND"
    refill_zones: bool = True
    skip_zones: frozenset[str] = frozenset()   # Zones of the net that are not filled, by id.
    cross_zones: frozenset[str] = frozenset()  # Zones of other nets the vias can go through, by id.
    single_zones: frozenset[str] = frozenset()  # Zones of the net filled even where no other layer connects, by id.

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
