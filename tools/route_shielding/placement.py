"""Decides where the shielding vias go. Works on a BoardSnapshot and never talks to KiCad."""
from collections import Counter
from dataclasses import dataclass, replace

import shapely
from shapely.geometry import LineString, MultiLineString, Point

from pcb.geometry import XY, board_area, flatten_arc, mm_to_nm, nm_to_mm
from pcb.obstacles import CircleObstacle, ObstacleIndex, ShapeObstacle
from pcb.placement import (
    PROGRESS_EVERY, ProgressCallback, build_obstacles, build_zone_obstacles, check_board_minimums, existing_vias,
    track_obstacle, via_rules,
)
from pcb.snapshot import BoardSnapshot, TrackData
from tools.via_skips import Skip

from .route import ROUNDING_NM, PathPiece, build_chains, iter_shielding_points
from .types import ShieldingOptions, ShieldingResult, Side

# How KiCad names the two nets of a differential pair.
_PAIR_ENDINGS = (("+", "-"), ("_P", "_N"))


@dataclass
class Plan:
    positions: list[XY]
    result: ShieldingResult


def sides_for(side: Side) -> list[bool]:
    """Values of `left` to walk for each side setting."""
    if side == Side.LEFT:
        return [True]
    if side == Side.RIGHT:
        return [False]
    return [True, False]


def route_tracks(snapshot: BoardSnapshot, options: ShieldingOptions) -> list[TrackData]:
    """The tracks of the options, or the selected ones if there are none."""
    if not options.tracks:
        return snapshot.selected_tracks
    wanted = set(options.tracks)
    return [t for t in snapshot.tracks if t.id in wanted]


def gap_minimum(snapshot: BoardSnapshot, options: ShieldingOptions) -> int:
    """The smallest gap from the edge of the tracks to the edge of the vias the board allows."""
    rules = via_rules(snapshot, options.via, options.net_name)
    clearance = max([rules.clearance, *(t.clearance for t in route_tracks(snapshot, options))])
    return rules.required_from_copper(0, clearance) - rules.radius


def route_chains(tracks: list[TrackData]) -> list[list[PathPiece]]:
    return [chain for of_net in _by_net(tracks).values() for chain in _chains(of_net)]


def _by_net(tracks: list[TrackData]) -> dict[str, list[TrackData]]:
    nets: dict[str, list[TrackData]] = {}
    for track in tracks:
        nets.setdefault(track.net, []).append(track)
    return nets


def _chains(tracks: list[TrackData]) -> list[list[PathPiece]]:
    return build_chains([PathPiece(t.start, t.end, t.width // 2, t.mid) for t in tracks])


def pair_net(net: str) -> str:
    """The other net of a differential pair, by its name, or ''."""
    for a, b in _PAIR_ENDINGS:
        for ending, other in ((a, b), (b, a)):
            if net.endswith(ending):
                return net[:-len(ending)] + other
    return ""


def _centerlines(tracks: list[TrackData]) -> MultiLineString:
    lines = MultiLineString([
        LineString([t.start, t.end] if t.mid is None else flatten_arc(t.start, t.mid, t.end)) for t in tracks
    ])
    shapely.prepare(lines)
    return lines


def _between(x: int, y: int, one: MultiLineString, other: MultiLineString) -> bool:
    """Whether each line is on a different side of the point."""
    point = Point(x, y)
    (ax, ay), (bx, by) = (shapely.shortest_line(lines, point).coords[0] for lines in (one, other))
    return (ax - x) * (bx - x) + (ay - y) * (by - y) < 0


def _own_copper(snapshot: BoardSnapshot, net_name: str, reach: int) -> list[ObstacleIndex]:
    """For each layer, where a via touches the zones or the tracks of its net."""
    layers: dict[int, ObstacleIndex] = {}
    for zone in snapshot.zones:
        if zone.net == net_name:
            for layer, fill in zone.fills.items():
                if not fill.is_empty:
                    layers.setdefault(layer, ObstacleIndex()).add(ShapeObstacle(fill, reach))
    for track in snapshot.tracks:
        if track.net == net_name:
            layers.setdefault(track.layer, ObstacleIndex()).add(track_obstacle(track, track.width // 2 + reach))
    return list(layers.values())


def plan_vias(snapshot: BoardSnapshot, options: ShieldingOptions,
              progress: ProgressCallback | None = None) -> Plan:
    options.validate()
    check_board_minimums(options.via, snapshot.rules)
    if options.net_name not in snapshot.net_names:
        raise ValueError(f"Net '{options.net_name}' not found")

    tracks = route_tracks(snapshot, options)
    if not tracks:
        raise RuntimeError("The tracks of this group are no longer on the board. Select the route in KiCad."
                           if options.tracks else "No tracks selected. Select one or more tracks in KiCad.")

    rules = via_rules(snapshot, options.via, options.net_name)
    pitch_nm = mm_to_nm(options.pitch_mm)
    if pitch_nm < rules.via_to_via:
        raise ValueError(f"The pitch must be at least {nm_to_mm(rules.via_to_via):g} mm: "
                         "the via plus the clearance of the board.")
    minimum = gap_minimum(snapshot, options)
    if mm_to_nm(options.offset_mm) < minimum:
        raise ValueError(f"The gap must be at least {nm_to_mm(minimum):g} mm, the clearance of the board.")
    # Rounding a position cannot leave the via too close to its own track.
    gap_nm = mm_to_nm(options.offset_mm) + rules.radius + ROUNDING_NM
    extra = mm_to_nm(options.extra_clearance_mm)
    others = [via for via in snapshot.vias if via.net != options.net_name]
    obstacles = build_obstacles(replace(snapshot, vias=others), rules, options.net_name, extra,
                                frozenset(t.net for t in tracks))
    existing, new = existing_vias(snapshot, rules, options.net_name, pitch_nm // 2), ObstacleIndex()
    other_zones = build_zone_obstacles(snapshot, rules, options.net_name, extra)
    own_copper = _own_copper(snapshot, options.net_name, rules.radius // 2)
    outline = board_area(snapshot.edges)
    if outline is not None:
        shapely.prepare(outline)

    result = ShieldingResult(tracks=[t.id for t in tracks])
    blocked, crossed, reasons = Counter(), Counter(), Counter()
    positions: list[XY] = []

    def problem(x: int, y: int, pair) -> Skip | None:
        if (outline is not None and not outline.contains(Point(x, y))) or obstacles.collides(x, y):
            return Skip.ITEM
        if pair and _between(x, y, *pair):
            return Skip.PAIR
        if existing.collides(x, y):
            return Skip.EXISTING_VIA
        if new.collides(x, y):
            return Skip.NEW_VIA
        hit = {obstacle.zone_id for obstacle in other_zones.hitting(x, y)}
        closed = hit - options.cross_zones
        blocked.update(closed)
        if closed:
            return Skip.OTHER_ZONE
        crossed.update(hit)
        return None

    nets = _by_net(tracks)
    lines = {net: _centerlines(of_net) for net, of_net in nets.items() if pair_net(net) in nets}
    examined = 0
    for net, of_net in nets.items():
        pair = (lines[net], lines[pair_net(net)]) if net in lines else None
        for chain in _chains(of_net):
            for left in sides_for(options.side):
                for x, y in iter_shielding_points(chain, pitch_nm, gap_nm, left):
                    examined += 1
                    if progress and examined % PROGRESS_EVERY == 0 and not progress("Placing vias..."):
                        result.cancelled = True
                        return Plan([], result)
                    found = problem(x, y, pair)
                    if found:
                        reasons[found.value] += 1
                        continue
                    positions.append((x, y))
                    result.loose += sum(copper.collides(x, y) for copper in own_copper) < 2
                    new.add(CircleObstacle(x, y, rules.via_to_via - 2 * ROUNDING_NM))
    result.placed, result.skipped = len(positions), reasons.total()
    result.reasons, result.blocked, result.crossed = dict(reasons), dict(blocked), dict(crossed)
    return Plan(positions, result)
