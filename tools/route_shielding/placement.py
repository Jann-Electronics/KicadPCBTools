"""Decides where the shielding vias go. Works on a BoardSnapshot and never talks to KiCad."""
from dataclasses import dataclass

import shapely
from shapely.geometry import Point

from pcb.geometry import XY, board_area, mm_to_nm
from pcb.obstacles import CircleObstacle
from pcb.placement import (
    PROGRESS_EVERY, ProgressCallback, build_obstacles, build_zone_obstacles, check_board_minimums, via_rules,
)
from pcb.snapshot import BoardSnapshot, TrackData

from .route import PathPiece, build_chains, iter_shielding_points
from .types import ShieldingOptions, ShieldingResult, Side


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


def route_chains(tracks: list[TrackData]) -> list[list[PathPiece]]:
    return build_chains([PathPiece(t.start, t.end, t.width // 2, t.mid) for t in tracks])


def plan_vias(snapshot: BoardSnapshot, options: ShieldingOptions,
              progress: ProgressCallback | None = None) -> Plan:
    options.validate()
    check_board_minimums(options.via, snapshot.rules)
    if options.net_name not in snapshot.net_names:
        raise ValueError(f"Net '{options.net_name}' not found")

    tracks = snapshot.selected_tracks
    if not tracks:
        raise RuntimeError("No tracks selected. Select one or more tracks before running the plugin.")

    rules = via_rules(snapshot, options.via, options.net_name)
    obstacles = build_obstacles(snapshot, rules, options.net_name)
    outer_zones, inner_zones = build_zone_obstacles(snapshot, rules, options.net_name)
    outline = board_area(snapshot.edges)
    if outline is not None:
        shapely.prepare(outline)
    via_to_via = rules.via_to_via
    pitch_nm = mm_to_nm(options.pitch_mm)
    gap_nm = mm_to_nm(options.offset_mm) + rules.radius

    result = ShieldingResult(tracks_processed=len(tracks))
    positions: list[XY] = []
    examined = 0
    for chain in route_chains(tracks):
        for left in sides_for(options.side):
            for x, y in iter_shielding_points(chain, pitch_nm, gap_nm, left):
                examined += 1
                if progress and examined % PROGRESS_EVERY == 0 and not progress("Placing vias..."):
                    result.cancelled = True
                    result.placed = 0
                    return Plan([], result)
                outside = outline is not None and not outline.contains(Point(x, y))
                if outside or obstacles.collides(x, y) or outer_zones.collides(x, y):
                    result.skipped += 1
                    continue
                if not options.cross_inner_zones and inner_zones.collides(x, y):
                    result.skipped += 1
                    result.skipped_inner_zones += 1
                    continue
                positions.append((x, y))
                obstacles.add(CircleObstacle(x, y, via_to_via))
    result.placed = len(positions)
    return Plan(positions, result)
