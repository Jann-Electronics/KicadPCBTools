"""The board as plain data, read once per run.

board_reader.py fills these from KiCad; the placement code only reads them. Keeping
KiCad out of the placement code lets it be tested on any Python.
Clearances are already resolved per item: local override, then the footprint's,
then the net class. All lengths are in nm.
"""
from dataclasses import dataclass, field

from shapely.geometry.base import BaseGeometry

from .geometry import XY
from .types import DesignRules


@dataclass
class ZoneData:
    id: str
    net: str
    layers: list[int]  # Copper layers, front to back.
    outline: BaseGeometry
    fills: dict[int, BaseGeometry]  # Layer -> filled area; missing or empty if not filled.
    clearance: int
    thermal_gap: int
    selected: bool = False
    name: str = ""
    is_teardrop: bool = False

    @property
    def first_layer(self) -> int:
        return self.layers[0]

    @property
    def is_filled(self) -> bool:
        return any(not fill.is_empty for fill in self.fills.values())


@dataclass
class PadData:
    copper: BaseGeometry  # Every copper layer of the pad, merged; empty for a bare hole.
    position: XY
    hole_radius: int  # 0 for pads without a hole.
    clearance: int
    net: str = ""
    layers: list[int] = field(default_factory=list)  # Copper layers.
    id: str = ""
    owner: str = ""  # The id of its footprint.
    number: str = ""
    kind: str = ""  # As the custom rules name it.


@dataclass
class TrackData:
    start: XY
    end: XY
    width: int
    clearance: int
    net: str = ""
    mid: XY | None = None  # Set for arcs.
    id: str = ""
    selected: bool = False
    layer: int = 0  # Only to draw it.
    locked: bool = False


@dataclass
class ViaData:
    id: str
    position: XY
    diameter: int
    drill: int
    net: str
    clearance: int
    locked: bool = False


@dataclass
class GroupData:
    id: str
    name: str
    item_ids: list[str]


@dataclass
class BoardSnapshot:
    rules: DesignRules
    net_names: list[str] = field(default_factory=list)
    net_clearance: dict[str, int] = field(default_factory=dict)  # Net class clearance per net.
    pair_gap: dict[str, int] = field(default_factory=dict)  # Net class gap for differential pairs, per net.
    zones: list[ZoneData] = field(default_factory=list)  # Copper pours only, no rule areas.
    pads: list[PadData] = field(default_factory=list)
    tracks: list[TrackData] = field(default_factory=list)
    vias: list[ViaData] = field(default_factory=list)
    via_keepouts: list[BaseGeometry] = field(default_factory=list)
    edges: list[BaseGeometry] = field(default_factory=list)  # Edge.Cuts lines.
    copper_graphics: list[BaseGeometry] = field(default_factory=list)
    graphic_layers: list[int] = field(default_factory=list)  # The layer of each one.
    track_keepouts: list[tuple[BaseGeometry, list[int]]] = field(default_factory=list)  # With their layers.
    groups: list[GroupData] = field(default_factory=list)
    copper_layers: list[int] = field(default_factory=list)  # Front to back.
    net_classes: dict[str, list[str]] = field(default_factory=dict)  # Of each net.
    references: dict[str, str] = field(default_factory=dict)  # Of each footprint, by id.

    @property
    def selected_tracks(self) -> list[TrackData]:
        return [t for t in self.tracks if t.selected]
