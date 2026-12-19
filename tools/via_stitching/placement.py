"""Decides where the stitching vias go. Works on a BoardSnapshot and never talks to KiCad."""
from dataclasses import dataclass

import shapely
from shapely.geometry import Point
from shapely.geometry.base import BaseGeometry

from pcb.geometry import XY, mm_to_nm
from pcb.obstacles import CircleObstacle
from pcb.placement import (
    PROGRESS_EVERY, ProgressCallback, build_obstacles, build_zone_obstacles, check_board_minimums, via_rules,
)
from pcb.snapshot import BoardSnapshot, ZoneData

from .patterns import get_pattern
from .patterns.points import BBoxNm
from .types import StitchingOptions, StitchingResult


_DOES_NOT_FIT = -1


@dataclass(frozen=True)
class _TargetFill:
    layer: int
    outline: BaseGeometry
    fill: BaseGeometry
    boundary: BaseGeometry
    gap: int


@dataclass
class Plan:
    positions: list[XY]
    result: StitchingResult


def target_zones(snapshot: BoardSnapshot, net_name: str) -> tuple[list[ZoneData], bool]:
    """Selected copper zones of the net, or all of them when none is selected."""
    selected = [z for z in snapshot.zones if z.selected]
    if selected:
        matching = [z for z in selected if z.net == net_name]
        if not matching:
            nets = ", ".join(sorted({z.net or "(no net)" for z in selected}))
            raise RuntimeError(
                f"The selected zones belong to {nets}, not to '{net_name}'. "
                "Change the net name or the selection."
            )
        return matching, True
    return [z for z in snapshot.zones if z.net == net_name], False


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
            out.append(_TargetFill(layer, zone.outline, fill, boundary, gap))
    return out


def _connected_layers(point: Point, fills: list[_TargetFill], radius: int) -> int:
    """Layers where a via here would sit fully in the net's copper, or _DOES_NOT_FIT.

    The via goes through every layer. On each layer where a zone of the net
    covers the point:
     - If the centre is in the fill, the whole via must be in the fill.
     - If not, there can be no fill within radius + gap: otherwise the via is in
       a clearance or thermal relief gap, not in a region without copper.
    """
    connected = set()
    for entry in fills:
        if not entry.outline.contains(point):
            continue
        if entry.fill.contains(point):
            if shapely.dwithin(entry.boundary, point, radius):
                return _DOES_NOT_FIT
            connected.add(entry.layer)
        elif shapely.dwithin(entry.fill, point, radius + entry.gap):
            return _DOES_NOT_FIT
    return len(connected)


def plan_vias(snapshot: BoardSnapshot, options: StitchingOptions,
              progress: ProgressCallback | None = None) -> Plan:
    options.validate()
    check_board_minimums(options.via, snapshot.rules)
    if options.net_name not in snapshot.net_names:
        raise ValueError(f"Net '{options.net_name}' not found")

    zones, used_selection = target_zones(snapshot, options.net_name)
    if not zones:
        raise RuntimeError(f"No copper zones found for net '{options.net_name}'.")
    unfilled = sum(1 for z in zones if not z.is_filled)
    if unfilled == len(zones):
        raise RuntimeError(
            f"The zones of net '{options.net_name}' are not filled. "
            "Fill them (B key) and run again."
        )

    rules = via_rules(snapshot, options.via, options.net_name)
    obstacles = build_obstacles(snapshot, rules)
    outer_zones, inner_zones = build_zone_obstacles(snapshot, rules, options.net_name)
    fills = _target_fills(snapshot, options.net_name, mm_to_nm(options.via.clearance_mm))
    pattern = get_pattern(options.pattern)
    step_nm = mm_to_nm(options.grid_mm)
    # A via of the net closer than half the grid already does the work of a new one.
    for via in snapshot.vias:
        if via.net == options.net_name:
            obstacles.add(CircleObstacle(*via.position, step_nm // 2))
    spacing = max(rules.via_to_via, step_nm // 2)

    result = StitchingResult(zones_processed=len(zones), zones_unfilled=unfilled, used_selection=used_selection)
    positions: list[XY] = []
    examined = 0
    for zone in zones:
        own_fill = zone.fills.get(zone.first_layer)
        if own_fill is None or own_fill.is_empty:
            continue
        shapely.prepare(own_fill)
        for x, y in pattern.points(BBoxNm.of(zone.outline), step_nm):
            examined += 1
            if progress and examined % PROGRESS_EVERY == 0 and not progress("Placing vias..."):
                result.cancelled = True
                break
            point = Point(x, y)
            if not own_fill.contains(point) or obstacles.collides(x, y) or outer_zones.collides(x, y):
                result.skipped += 1
                continue
            connected = _connected_layers(point, fills, rules.radius)
            if connected < 2:
                result.skipped += 1
                if connected == 1:
                    result.skipped_single_layer += 1
                continue
            if not options.cross_inner_zones and inner_zones.collides(x, y):
                result.skipped += 1
                result.skipped_inner_zones += 1
                continue
            positions.append((x, y))
            obstacles.add(CircleObstacle(x, y, spacing))
        if result.cancelled:
            break
    result.placed = len(positions)
    return Plan(positions, result)
