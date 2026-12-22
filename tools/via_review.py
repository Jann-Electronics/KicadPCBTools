"""Which vias of the placed groups no longer do their work, because the board changed after placing them."""
from zlib import crc32

import shapely
from shapely.geometry import Point

from pcb.geometry import mm_to_nm
from pcb.obstacles import ObstacleIndex, ShapeObstacle
from pcb.placement import track_obstacle
from pcb.scene import track_line
from pcb.snapshot import BoardSnapshot, ViaData

# Arcs are measured on their chords, and turning the board rounds the positions.
GAP_TOLERANCE_NM = mm_to_nm(0.01)


def own_copper(snapshot: BoardSnapshot, net_name: str, reach: int) -> list[ObstacleIndex]:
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


def mark_of(*found) -> str:
    """It changes when what was found changes."""
    return format(crc32(repr(found).encode()), "x")


def find_loose(snapshot: BoardSnapshot, vias: list[ViaData], single_zones: frozenset[str]) -> tuple[list[str], list[str]]:
    """The vias with copper of their net on fewer than two layers, and those that only wait for a zone to be filled.

    In single_zones one layer was accepted when they were placed.
    """
    loose, unfilled = [], []
    for net in {via.net for via in vias}:
        own = [via for via in vias if via.net == net]
        layers = own_copper(snapshot, net, own[0].diameter // 4)
        zones = [z for z in snapshot.zones if z.net == net]
        for via in own:
            joined = sum(copper.collides(*via.position) for copper in layers)
            if joined >= 2:
                continue
            around = [z for z in zones if z.outline.contains(Point(via.position))]
            if any(not z.is_filled for z in around):
                unfilled.append(via.id)
            elif not (joined and any(z.id in single_zones for z in around)):
                loose.append(via.id)
    return loose, unfilled


def find_off_track(snapshot: BoardSnapshot, vias: list[ViaData], tracks: list[str], gap_nm: int) -> dict[str, float | None]:
    """The vias of a shield that have no track at the gap they were placed with, and the gap they have, in mm."""
    shielded, nets = set(tracks), {via.net for via in vias}
    # A new route has other ids, and it is fine if the vias are still beside it.
    near = [t for t in snapshot.tracks if t.id in shielded or t.net not in nets]
    if not near:
        return {via.id: None for via in vias}
    tree = shapely.STRtree([track_line(t) for t in near])
    widest = max(t.width for t in near) // 2

    def gap_of(via: ViaData) -> int:
        point, radius = Point(via.position), via.diameter // 2
        found = tree.query(point, predicate="dwithin", distance=gap_nm + radius + widest + GAP_TOLERANCE_NM)
        gaps = [tree.geometries[i].distance(point) - near[i].width // 2 - radius for i in ([*found] or [tree.nearest(point)])]
        return min(gaps, key=lambda gap: abs(gap - gap_nm))

    gaps = {via.id: gap_of(via) for via in vias}
    return {uid: round(gap / 1e6, 2) for uid, gap in gaps.items() if abs(gap - gap_nm) > GAP_TOLERANCE_NM}
