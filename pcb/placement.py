"""What every tool that places vias needs to decide if a position is valid.

Works on a BoardSnapshot and never talks to KiCad.
"""
from dataclasses import dataclass
from typing import Callable

from shapely.geometry import Polygon

from .geometry import MAX_CHORD_ERROR_NM, flatten_arc, mm_to_nm, nm_to_mm
from .obstacles import ArcObstacle, CircleObstacle, Obstacle, ObstacleIndex, SegmentObstacle, ShapeObstacle, ZoneObstacle
from .snapshot import BoardSnapshot, TrackData, ViaData
from .types import DesignRules, ViaSpec


# Candidates examined between two progress calls.
PROGRESS_EVERY = 500

# Receives a status message, and can_cancel=False once stopping is no longer possible.
# Returns False to stop.
ProgressCallback = Callable[..., bool]


@dataclass(frozen=True)
class ViaRules:
    """New via geometry and the design rules that apply to it, in nm."""
    radius: int
    drill_radius: int
    clearance: int
    edge_clearance: int
    hole_to_hole: int
    hole_clearance: int

    def required_from_copper(self, half_width: int, item_clearance: int) -> int:
        """Centre-to-centerline distance to copper of the given half width."""
        return max(
            self.radius + half_width + item_clearance,
            self.drill_radius + half_width + self.hole_clearance,
        )

    def required_from_hole(self, hole_radius: int) -> int:
        """Centre-to-centre distance to a hole of the given radius."""
        return max(
            self.radius + hole_radius + self.hole_clearance,
            self.drill_radius + hole_radius + self.hole_to_hole,
        )

    @property
    def via_to_via(self) -> int:
        return max(self.required_from_copper(self.radius, self.clearance), self.required_from_hole(self.drill_radius))


def fit_default_via_to_board(via: ViaSpec, rules: DesignRules) -> None:
    via.drill_diameter_mm = max(via.drill_diameter_mm, nm_to_mm(rules.min_through_drill))
    via.copper_diameter_mm = max(
        via.copper_diameter_mm,
        nm_to_mm(rules.min_via_diameter),
        via.drill_diameter_mm + 2 * nm_to_mm(rules.min_via_annular_width),
    )


def check_board_minimums(via: ViaSpec, rules: DesignRules) -> None:
    copper = mm_to_nm(via.copper_diameter_mm)
    drill = mm_to_nm(via.drill_diameter_mm)
    checks = (
        ("Via copper diameter", copper, rules.min_via_diameter),
        ("Via drill diameter", drill, rules.min_through_drill),
        ("Via annular ring", (copper - drill) // 2, rules.min_via_annular_width),
    )
    for label, value, minimum in checks:
        if value < minimum:
            raise ValueError(
                f"{label} is {nm_to_mm(value):g} mm, below the board minimum of "
                f"{nm_to_mm(minimum):g} mm (Board Setup > Constraints)."
            )


def via_rules(snapshot: BoardSnapshot, via: ViaSpec, net_name: str) -> ViaRules:
    rules = snapshot.rules
    return ViaRules(
        radius=mm_to_nm(via.copper_diameter_mm) // 2,
        drill_radius=mm_to_nm(via.drill_diameter_mm) // 2,
        clearance=max(snapshot.net_clearance.get(net_name, 0), rules.min_clearance),
        edge_clearance=rules.copper_edge_clearance,
        hole_to_hole=rules.hole_to_hole,
        hole_clearance=rules.hole_clearance,
    )


def check_spacing(name: str, spacing: int, rules: ViaRules) -> None:
    if spacing < rules.via_to_via:
        raise ValueError(f"The {name} must be at least {nm_to_mm(rules.via_to_via):g} mm: "
                         "the via plus the clearance of the board.")


def via_distance(rules: ViaRules, via: ViaData) -> int:
    """Centre-to-centre distance from a new via to one on the board."""
    return max(
        rules.required_from_copper(via.diameter // 2, max(rules.clearance, via.clearance)),
        rules.required_from_hole(via.drill // 2),
    )


def existing_vias(snapshot: BoardSnapshot, rules: ViaRules, net_name: str, spacing: int) -> ObstacleIndex:
    """The vias the net already has: one closer than the spacing does the work of a new one."""
    index = ObstacleIndex()
    for via in snapshot.vias:
        if via.net == net_name:
            index.add(CircleObstacle(*via.position, max(via_distance(rules, via), spacing)))
    return index


def track_obstacle(track: TrackData, required: int) -> Obstacle:
    """Points within `required` of the centerline of a track."""
    if track.mid is None:
        return SegmentObstacle(*track.start, *track.end, required)
    points = flatten_arc(track.start, track.mid, track.end)
    xs = [p[0] for p in points]
    ys = [p[1] for p in points]
    # The chords cut inside the curve by at most MAX_CHORD_ERROR_NM.
    e = MAX_CHORD_ERROR_NM + 1
    box = (min(xs) - e, min(ys) - e, max(xs) + e, max(ys) + e)
    return ArcObstacle(track.start, track.mid, track.end, box, required)


def build_obstacles(snapshot: BoardSnapshot, rules: ViaRules, own_net: str = "", extra: int = 0,
                    near_nets: frozenset[str] = frozenset()) -> ObstacleIndex:
    """Everything a new via must keep away from.

    Copper of own_net needs no clearance: its tracks do not block, and its pads
    only must not be touched. Without own_net, every net blocks the same.
    `extra` is added to the distance to copper, except the one of near_nets.
    Zones are apart, in build_zone_obstacles.
    """
    def same_net(net: str) -> bool:
        return bool(net) and net == own_net

    index = ObstacleIndex()
    for pad in snapshot.pads:
        if same_net(pad.net):
            copper_required = rules.radius
            hole_required = rules.drill_radius + pad.hole_radius + rules.hole_to_hole
        else:
            added = 0 if pad.net in near_nets else extra
            copper_required = rules.required_from_copper(0, max(rules.clearance, pad.clearance)) + added
            hole_required = rules.required_from_hole(pad.hole_radius) + added
        hole = CircleObstacle(*pad.position, hole_required) if pad.hole_radius > 0 else None
        if not pad.copper.is_empty:
            index.add(ShapeObstacle(pad.copper, copper_required, hole))
        elif hole is not None:
            index.add(hole)

    # Vias of any net: two holes must not be stacked.
    for via in snapshot.vias:
        index.add(CircleObstacle(*via.position, via_distance(rules, via) + extra))

    for track in snapshot.tracks:
        if same_net(track.net):
            continue
        required = rules.required_from_copper(track.width // 2, max(rules.clearance, track.clearance))
        if track.net not in near_nets:
            required += extra
        index.add(track_obstacle(track, required))

    for keepout in snapshot.via_keepouts:
        index.add(ShapeObstacle(keepout, rules.radius))

    edge_required = rules.radius + rules.edge_clearance
    for edge in snapshot.edges:
        index.add(ShapeObstacle(edge, edge_required))

    graphic_required = rules.required_from_copper(0, rules.clearance) + extra
    for graphic in snapshot.copper_graphics:
        index.add(ShapeObstacle(graphic, graphic_required))
    return index


def build_zone_obstacles(snapshot: BoardSnapshot, rules: ViaRules, own_net: str, extra: int = 0) -> ObstacleIndex:
    """The zones of other nets."""
    own_fills: dict[int, list] = {}
    for zone in snapshot.zones:
        if zone.net == own_net:
            for layer, fill in zone.fills.items():
                own_fills.setdefault(layer, []).append(fill)

    index = ObstacleIndex()
    for zone in snapshot.zones:
        if zone.net == own_net or zone.outline.is_empty:
            continue
        required = rules.required_from_copper(0, max(rules.clearance, zone.clearance)) + extra
        for layer in zone.layers:
            index.add(ZoneObstacle(
                zone.id, zone.outline, zone.fills.get(layer, Polygon()), own_fills.get(layer, []), required,
            ))
    return index
