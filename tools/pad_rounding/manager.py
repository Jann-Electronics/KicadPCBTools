"""Rounds the corners of rectangular pads."""
from dataclasses import dataclass
from enum import Enum
from math import hypot

from kipy.proto.board.board_types_pb2 import Pad, PadStackShape, PadStackType, PadType, ZoneType
from shapely.geometry import Point

from host.errors import UserError
from pcb.commits import commit
from pcb.footprints import add_to_selection, read_footprints, read_losses, update_footprints
from pcb.geometry import nm_to_mm
from pcb.outline import bounds_mm, read_edges, svg_path
from pcb.pads import ROUND, draw_pad, pads_in, read_selection

MAX_RATIO = 0.5
# The radius is saved with 4 decimals of the short side: less than that is not a change.
SAME_RATIO = 1e-4
KINDS = {PadType.PT_SMD: "smd", PadType.PT_EDGE_CONNECTOR: "smd", PadType.PT_PTH: "through"}
CORNERS = {PadStackShape.PSS_RECTANGLE: "square", PadStackShape.PSS_ROUNDRECT: "round"}


class Scope(Enum):
    ALL = "all"
    SELECTION = "selection"


@dataclass
class Options:
    ratio: float  # Part of the short side, from 0 to 0.5.
    max_radius: float | None  # In mm.
    smd: bool
    through: bool
    rounded: bool  # Also those that already have rounded corners.


@dataclass
class RoundingResult:
    rounded: int = 0
    squared: int = 0
    unchanged: int = 0
    grown: int = 0  # With corners less round than before: they have more copper.
    refilled: bool = False
    refill_error: str = ""


def kind_of(pad: Pad) -> str:
    """'smd', 'through' or '' if it is not a pad that can be rounded."""
    stack = pad.pad_stack
    # With one shape per layer, corners would have to be chosen for each one.
    if stack.type != PadStackType.PST_NORMAL or not stack.copper_layers or stack.copper_layers[0].shape not in CORNERS:
        return ""
    return KINDS.get(pad.type, "")


def obstacle_of(pad: Pad) -> str:
    """Why a pad without kind cannot be rounded."""
    stack = pad.pad_stack
    if pad.type == PadType.PT_NPTH:
        return "hole"
    if stack.type != PadStackType.PST_NORMAL:
        return "layers"
    return "round" if stack.copper_layers and stack.copper_layers[0].shape in ROUND else "shape"


def corners_of(pad: Pad) -> str:
    return CORNERS[pad.pad_stack.copper_layers[0].shape]


def matches(pad: Pad, options: Options) -> bool:
    kind = kind_of(pad)
    if not kind or not (options.smd if kind == "smd" else options.through):
        return False
    return options.rounded or corners_of(pad) == "square"


def ratio_for(pad: Pad, options: Options) -> float:
    size = pad.pad_stack.copper_layers[0].size
    shortest = nm_to_mm(min(size.x_nm, size.y_nm))
    if options.max_radius is None or shortest <= 0:
        return options.ratio
    return min(options.ratio, options.max_radius / shortest)


class PadRoundingManager:
    def __init__(self, get_board):
        """get_board returns the board open now; it is requested again on each operation."""
        self._get_board = get_board
        self.changed: list[tuple] = []  # The layers and the surroundings of each pad of the last change.

    def apply(self, options: Options, scope: Scope) -> RoundingResult:
        if not 0 <= options.ratio <= MAX_RATIO:
            raise UserError("The corner size must be between 0 and 50%.")
        if options.max_radius is not None and not options.max_radius > 0:
            raise UserError("The largest radius must be greater than zero.")
        board = self._get_board()
        selected, selected_pads = read_selection(board) if scope == Scope.SELECTION else ([], None)
        result = RoundingResult()
        modified, self.changed = [], []
        found = False
        for footprint in read_footprints(board):
            changed = False
            for item in footprint.definition.items:
                pad = Pad()
                if not item.Unpack(pad) or (selected_pads is not None and pad.id.value not in selected_pads):
                    continue
                found = True
                if matches(pad, options) and self._round(pad, options, result):
                    item.Pack(pad)
                    changed = True
                    size = pad.pad_stack.copper_layers[0].size
                    self.changed.append((list(pad.pad_stack.layers), Point(pad.position.x_nm, pad.position.y_nm).buffer(hypot(size.x_nm, size.y_nm))))
            if changed:
                modified.append(footprint)
        if not found:
            raise UserError("No pads found to process")
        if modified:
            with commit(board, "Pad Rounding"):
                # Sending only the pads does not work: KiCad 10 answers OK, but changes one per component.
                update_footprints(board, modified)
            if selected:
                add_to_selection(board, selected)
        return result

    @staticmethod
    def _round(pad: Pad, options: Options, result: RoundingResult) -> bool:
        """Changes the pad, counts it in result and says if it must be sent."""
        ratio = ratio_for(pad, options)
        copper = pad.pad_stack.copper_layers[0]
        if ratio < SAME_RATIO:
            if corners_of(pad) == "square":
                result.unchanged += 1
                return False
            copper.shape = PadStackShape.PSS_RECTANGLE
            result.squared += 1
            result.grown += 1
        else:
            if corners_of(pad) == "round" and abs(copper.corner_rounding_ratio - ratio) < SAME_RATIO:
                result.unchanged += 1
                return False
            if corners_of(pad) == "round" and ratio < copper.corner_rounding_ratio:
                result.grown += 1
            copper.shape = PadStackShape.PSS_ROUNDRECT
            copper.corner_rounding_ratio = round(ratio, 4)
            result.rounded += 1
        return True

    def has_zones(self) -> bool:
        """Zones that a refill changes: KiCad updates the teardrops by itself."""
        return any(z.type in (ZoneType.ZT_COPPER, ZoneType.ZT_GRAPHICAL) for z in self._get_board().get_zones())

    def read_drawing(self) -> dict:
        """Pads and board edge in mm, for the preview, and what the components would lose."""
        board = self._get_board()
        footprints = read_footprints(board)
        edges = read_edges(board, footprints)
        return {
            "pads": [self._drawn(pad, fp.id.value) for fp in footprints for pad in pads_in(fp.definition.items)],
            "losses": read_losses(board, footprints),
            "zones": self.has_zones(),
            "outline": svg_path(edges),
            "bounds": bounds_mm(edges),
        }

    @staticmethod
    def _drawn(pad: Pad, component: str) -> dict:
        kind = kind_of(pad)
        return {"id": pad.id.value, "component": component, "kind": kind, "corners": corners_of(pad) if kind else "",
                "obstacle": "" if kind else obstacle_of(pad), **draw_pad(pad)}
