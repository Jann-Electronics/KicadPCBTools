"""Decides where the stitching vias go. Works on a BoardSnapshot and never talks to KiCad."""
from collections import Counter, defaultdict
from dataclasses import dataclass, replace

import shapely
from shapely.geometry import Point
from shapely.geometry.base import BaseGeometry

from pcb.geometry import XY, mm_to_nm
from pcb.obstacles import CircleObstacle, ObstacleIndex
from pcb.placement import (
    PROGRESS_EVERY, ProgressCallback, ViaRules, build_obstacles, build_zone_obstacles, check_board_minimums, via_distance,
    via_rules,
)
from pcb.snapshot import BoardSnapshot, ZoneData

from .patterns import get_pattern
from .patterns.points import BBoxNm
from .types import PatternKind, Skip, StitchingOptions, StitchingResult


# A grid is moved to fit more vias only in areas with room for this many, because every position is tried.
_MAX_VIAS_TO_MOVE = 400
_MOVES_PER_AXIS = 8


@dataclass(frozen=True)
class _TargetFill:
    zone_id: str
    layer: int
    outline: BaseGeometry
    fill: BaseGeometry
    boundary: BaseGeometry
    gap: int


@dataclass
class Plan:
    positions: list[XY]
    result: StitchingResult


class _Cancelled(Exception):
    pass


def target_zones(snapshot: BoardSnapshot, net_name: str) -> list[ZoneData]:
    """The copper zones of the net that can be stitched."""
    return [z for z in snapshot.zones if z.net == net_name and not z.is_teardrop]


def _target_fills(snapshot: BoardSnapshot, net_name: str, fallback_gap: int) -> list[_TargetFill]:
    """One entry per copper layer of every zone of the net."""
    out = []
    for zone in snapshot.zones:
        if zone.net != net_name:
            continue
        # Largest gap the zone leaves in its fill: clearance or thermal gap.
        gap = max(fallback_gap, zone.clearance, snapshot.net_clearance.get(net_name, 0), zone.thermal_gap)
        for layer in zone.layers:
            fill = zone.fills.get(layer)
            if fill is None or fill.is_empty:
                continue
            boundary = fill.boundary
            shapely.prepare(boundary)
            shapely.prepare(fill)
            out.append(_TargetFill(zone.id, layer, zone.outline, fill, boundary, gap))
    return out


def _connections(point: Point, fills: list[_TargetFill], radius: int) -> list[_TargetFill] | None:
    """The copper of the net that a via here would sit fully in, or None if it does not fit.

    The via goes through every layer. On each layer where a zone of the net
    covers the point:
     - If the centre is in the fill, the whole via must be in the fill.
     - If not, there can be no fill within radius + gap: otherwise the via is in
       a clearance or thermal relief gap, not in a region without copper.
    """
    connected = []
    for entry in fills:
        if not entry.outline.contains(point):
            continue
        if entry.fill.contains(point):
            if shapely.dwithin(entry.boundary, point, radius):
                return None
            connected.append(entry)
        elif shapely.dwithin(entry.fill, point, radius + entry.gap):
            return None
    return connected


def _areas(zones: list[ZoneData]) -> list[tuple[BaseGeometry, list[ZoneData]]]:
    """The zones in sets that overlap, each with its whole outline, so each set shares one grid."""
    areas: list[tuple[BaseGeometry, list[ZoneData]]] = []
    for zone in zones:
        outline, members = zone.outline, [zone]
        for area in [a for a in areas if a[0].intersects(zone.outline)]:
            areas.remove(area)
            outline, members = outline.union(area[0]), area[1] + members
        areas.append((outline, members))
    return areas


class _Spots:
    """Says what is wrong with a position, without counting the vias of the net or the zones of other nets."""

    def __init__(self, snapshot: BoardSnapshot, options: StitchingOptions, rules: ViaRules, step: int,
                 progress: ProgressCallback | None):
        others = [via for via in snapshot.vias if via.net != options.net_name]
        self._obstacles = build_obstacles(replace(snapshot, vias=others), rules)
        self._fills = _target_fills(snapshot, options.net_name, mm_to_nm(options.via.clearance_mm))
        self._single = options.single_zones - options.skip_zones
        self._radius, self._step, self._progress = rules.radius, step, progress
        self._examined = 0

    def problem(self, x: int, y: int) -> Skip | None:
        self._examined += 1
        if self._progress and self._examined % PROGRESS_EVERY == 0 and not self._progress("Placing vias..."):
            raise _Cancelled
        if self._obstacles.collides(x, y):
            return Skip.ITEM
        connected = _connections(Point(x, y), self._fills, self._radius)
        if connected is None:
            return Skip.EDGE
        if not connected:
            return Skip.NO_COPPER
        if len({c.layer for c in connected}) < 2 and not any(c.zone_id in self._single for c in connected):
            return Skip.ONE_LAYER
        return None

    def best_grid(self, area: BaseGeometry, points: list[XY]) -> list[XY]:
        """The points, moved up to half a step if that fits clearly more vias, as in a narrow zone."""
        room = area.area / self._step ** 2
        if room > _MAX_VIAS_TO_MOVE:
            return points
        # Moving does not help the spots lost for other reasons than the edge of the copper.
        found = Counter(self.problem(x, y) for x, y in _inside(area, points))
        best, most = points, found[None]
        enough = 0.75 * room - (found.total() - found[None] - found[Skip.EDGE])
        moves = [i * self._step // _MOVES_PER_AXIS for i in range(-_MOVES_PER_AXIS // 2, _MOVES_PER_AXIS // 2)]
        for dx, dy in sorted(((dx, dy) for dx in moves for dy in moves), key=lambda m: abs(m[0]) + abs(m[1])):
            if most >= enough:
                break
            moved = [(x + dx, y + dy) for x, y in points]
            count = sum(self.problem(x, y) is None for x, y in _inside(area, moved))
            if count > most * 1.1:
                best, most = moved, count
        return best


def _inside(area: BaseGeometry, points: list[XY]) -> list[XY]:
    if not points:
        return []
    keep = shapely.contains_xy(area, points)
    return [point for point, inside in zip(points, keep) if inside]


def plan_vias(snapshot: BoardSnapshot, options: StitchingOptions,
              progress: ProgressCallback | None = None) -> Plan:
    options.validate()
    check_board_minimums(options.via, snapshot.rules)
    if options.net_name not in snapshot.net_names:
        raise ValueError(f"Net '{options.net_name}' not found")

    all_zones = target_zones(snapshot, options.net_name)
    if not all_zones:
        raise RuntimeError(f"{options.net_name} has no copper zones. Draw one in KiCad or choose another net.")
    marked = [z for z in all_zones if z.id not in options.skip_zones]
    if not marked:
        raise RuntimeError("Mark at least one zone to stitch.")
    zones = [z for z in marked if z.is_filled]
    if not zones:
        raise RuntimeError(
            f"The zones of {options.net_name} are not filled, so there is no copper to connect. "
            "Press B in KiCad and then Reload board."
        )

    step = mm_to_nm(options.grid_mm)
    rules = via_rules(snapshot, options.via, options.net_name)
    spots = _Spots(snapshot, options, rules, step, progress)
    other_zones = build_zone_obstacles(snapshot, rules, options.net_name)
    pattern = get_pattern(options.pattern)
    # A via of the net closer than half the grid already does the work of a new one.
    existing, new = ObstacleIndex(), ObstacleIndex()
    for via in snapshot.vias:
        if via.net == options.net_name:
            existing.add(CircleObstacle(*via.position, max(via_distance(rules, via), step // 2)))
    spacing = max(rules.via_to_via, step // 2)

    result = StitchingResult(zones_processed=len(zones), zones_unfilled=len(marked) - len(zones))
    blocked, crossed, reasons = Counter(), Counter(), Counter()
    zone_reasons: dict[str, Counter] = defaultdict(Counter)
    positions: list[XY] = []

    def problem(x: int, y: int) -> Skip | None:
        found = spots.problem(x, y)
        if found:
            return found
        if existing.collides(x, y):
            return Skip.EXISTING_VIA
        if new.collides(x, y):
            return Skip.NEW_VIA
        hit = {obstacle.zone_id for index in other_zones for obstacle in index.hitting(x, y)}
        closed = hit - options.cross_zones
        blocked.update(closed)
        if closed:
            return Skip.OTHER_ZONE
        crossed.update(hit)
        return None

    try:
        for area, members in _areas(zones):
            for geometry in (area, *(z.outline for z in members)):
                shapely.prepare(geometry)
            points = list(pattern.points(BBoxNm.of(area).grown(step), step))
            if options.pattern is PatternKind.RECTANGULAR:
                points = spots.best_grid(area, points)
            for x, y in _inside(area, points):
                found = problem(x, y)
                if found is None:
                    positions.append((x, y))
                    new.add(CircleObstacle(x, y, spacing))
                    continue
                reasons[found.value] += 1
                for zone in members:
                    if zone.outline.contains(Point(x, y)):
                        zone_reasons[zone.id][found.value] += 1
    except _Cancelled:
        result.cancelled = True
    result.placed, result.skipped = len(positions), reasons.total()
    result.reasons = dict(reasons)
    result.zone_reasons = {zone_id: dict(counts) for zone_id, counts in zone_reasons.items()}
    result.zone_vias = {z.id: len(_inside(shapely.union_all(list(z.fills.values())), positions)) for z in all_zones}
    result.blocked, result.crossed = dict(blocked), dict(crossed)
    return Plan(positions, result)
