from dataclasses import dataclass, field
from enum import Enum

from pcb.types import ViaSpec, check_size


class Side(Enum):
    LEFT = "left"
    RIGHT = "right"
    BOTH = "both"


@dataclass
class ShieldingOptions:
    via: ViaSpec = field(default_factory=lambda: ViaSpec(clearance_mm=0))  # The clearance comes from the board.
    extra_clearance_mm: float = 0.0  # Added to the clearance of the board, except to the shielded nets.
    pitch_mm: float = 1.27           # Distance between vias along the route.
    offset_mm: float = 0.5           # Gap from the edge of the track to the edge of the via.
    side: Side = Side.BOTH
    net_name: str = "GND"
    refill_zones: bool = True
    cross_zones: frozenset[str] = frozenset()  # Zones of other nets the vias can go through, by id.
    tracks: tuple[str, ...] = ()     # Tracks to shield, by id. Empty: the ones selected in KiCad.

    def validate(self) -> None:
        self.via.validate()
        check_size("Pitch", self.pitch_mm)
        check_size("Track-to-via gap", self.offset_mm, minimum=0.0)
        check_size("Extra clearance", self.extra_clearance_mm, minimum=0.0)
        if not self.net_name:
            raise ValueError("Net name is required")


@dataclass
class ShieldingResult:
    placed: int = 0
    skipped: int = 0
    reasons: dict[str, int] = field(default_factory=dict)  # Skip value -> spots.
    blocked: dict[str, int] = field(default_factory=dict)  # Zone id -> spots lost only because of zones like it.
    crossed: dict[str, int] = field(default_factory=dict)  # Zone id of another net -> vias that go through it.
    loose: int = 0  # Subset of placed: with copper of the net on fewer than two layers.
    tracks: list[str] = field(default_factory=list)  # Ids of the shielded tracks.
    cancelled: bool = False
    group_id: str = ""
    group_error: str = ""
    refilled: bool = False
    refill_error: str = ""
