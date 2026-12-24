from pcb.board_reader import TRACK_TYPES
from pcb.geometry import mm_to_nm
from pcb.outline import bounds_mm
from pcb.placement import ProgressCallback
from pcb.scene import line_path, track_line, track_paths
from pcb.snapshot import BoardSnapshot
from pcb.types import ViaGroupInfo
from pcb.via_manager import ViaManager, without_group

from .placed import Placed, bare_length, tracks_of
from .placement import Plan, plan_vias, route_chains, route_tracks
from .route import PathPiece
from .types import ShieldingOptions

MIN_ARROW_NM = mm_to_nm(0.25)


class RouteShieldingManager(ViaManager):
    LABEL = "Route Shielding"
    GROUP_PREFIX = "RouteShielding"
    KEEP_SELECTED = TRACK_TYPES

    def __init__(self, get_board):
        super().__init__(get_board, ShieldingOptions())
        self.placed: Placed | None = None  # The last group.

    def plan(self, snapshot: BoardSnapshot, progress: ProgressCallback | None) -> Plan:
        return plan_vias(snapshot, self.options, progress)

    def _write(self, writer, board, snapshot: BoardSnapshot, positions, result, replaced: ViaGroupInfo | None) -> None:
        super()._write(writer, board, snapshot, positions, result, replaced)
        o, shielded = self.options, set(result.tracks)
        nets = sorted({t.net for t in snapshot.tracks if t.id in shielded} - {o.net_name})
        routed = tracks_of(snapshot, nets)
        rest = without_group(snapshot, replaced.group_id) if replaced else snapshot
        beside = positions + [via.position for via in rest.vias if via.net == o.net_name]
        gap = mm_to_nm(o.offset_mm + o.via.copper_diameter_mm / 2)
        self.placed = Placed(dict(zip(self.placed_ids, positions)), nets, [t.id for t in routed if t.id not in shielded],
                             bare_length(routed, beside, gap, mm_to_nm(o.pitch_mm)))

    def draw_targets(self, snapshot: BoardSnapshot) -> dict:
        tracks = route_tracks(snapshot, self.options)
        chains = route_chains(tracks)
        return {
            "route": track_paths(tracks),
            "arrows": "".join(_arrow(chain) for chain in chains),
            "zones": [],
            "focus": bounds_mm([track_line(t) for t in tracks]),
        }


def _arrow(chain: list[PathPiece]) -> str:
    """Which way the route runs: left and right depend on it."""
    piece = max(chain, key=lambda p: p.length)
    size = max(piece.half_width_nm, MIN_ARROW_NM)
    back = max(piece.length / 2 - size, 0)
    points = [piece.offset_point(back, size, True), piece.offset_point(piece.length / 2, 0, True),
              piece.offset_point(back, size, False)]
    return line_path([p for p in points if p is not None])
