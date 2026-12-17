"""The board as SVG drawing data in mm, for the preview of the tools that place vias."""
from collections import defaultdict

import shapely
from shapely.geometry import LineString
from shapely.geometry.base import BaseGeometry

from .board_reader import FIRST_COPPER, LAST_COPPER
from .geometry import XY, flatten_arc, mm_to_nm, nm_to_mm
from .outline import bounds_mm, svg_path
from .snapshot import BoardSnapshot, TrackData, ZoneData

# Less than a pixel with the whole board in view; filled zones have thousands of points.
_TOLERANCE_NM = mm_to_nm(0.01)


def _side(layers) -> str:
    front, back = FIRST_COPPER in layers, LAST_COPPER in layers
    if front and back:
        return "through"
    return "front" if front else "back" if back else "inner"


def _point(point: XY) -> str:
    return f"{nm_to_mm(point[0]):.3f} {nm_to_mm(point[1]):.3f}"


def line_path(points) -> str:
    return "M" + "L".join(_point(p) for p in points)


def dot(point: XY) -> str:
    """A round cap draws it as a disc, so one path can hold every disc of the same size."""
    return f"M{_point(point)}h0"


def area_path(area: BaseGeometry) -> str:
    """For fill-rule evenodd: the holes are just more rings."""
    parts = []
    # Keeping the topology takes ten times longer and cannot be seen in a drawing.
    for polygon in shapely.get_parts(area.simplify(_TOLERANCE_NM, preserve_topology=False)):
        for ring in (polygon.exterior, *polygon.interiors):
            parts.append(line_path(ring.coords[:-1]) + "Z")
    return "".join(parts)


def track_line(track: TrackData) -> LineString:
    return LineString([track.start, track.end] if track.mid is None else flatten_arc(track.start, track.mid, track.end))


def track_paths(tracks: list[TrackData]) -> list[dict]:
    paths = defaultdict(list)
    for t in tracks:
        paths[_side([t.layer]), t.width].append(line_path(track_line(t).coords))
    return [{"side": side, "width": nm_to_mm(width), "d": "".join(d)} for (side, width), d in paths.items()]


def _dots(items) -> list[dict]:
    """items: pairs of position and diameter."""
    paths = defaultdict(list)
    for position, diameter in items:
        if diameter > 0:
            paths[diameter].append(dot(position))
    return [{"width": nm_to_mm(diameter), "d": "".join(d)} for diameter, d in paths.items()]


def _zone(zone: ZoneData) -> dict:
    """Only the first layer: stacked, the fills of a board with many layers hide everything else."""
    fill = zone.fills.get(zone.first_layer)
    return {
        "id": zone.id,
        "outline": area_path(zone.outline),
        "side": _side([zone.first_layer]),
        "fill": area_path(fill) if fill is not None else "",
    }


def draw_board(snapshot: BoardSnapshot) -> dict:
    pads = defaultdict(list)
    for pad in snapshot.pads:
        if not pad.copper.is_empty:
            pads[_side(pad.layers)].append(area_path(pad.copper))
    shapes = snapshot.edges or [p.copper for p in snapshot.pads] + [track_line(t) for t in snapshot.tracks]
    return {
        "outline": svg_path(snapshot.edges),
        "bounds": bounds_mm(shapes),
        "zones": [_zone(z) for z in snapshot.zones],
        "tracks": track_paths(snapshot.tracks),
        "pads": [{"side": side, "d": "".join(d)} for side, d in pads.items()],
        "vias": _dots((v.position, v.diameter) for v in snapshot.vias),
        "holes": _dots([(v.position, v.drill) for v in snapshot.vias]
                       + [(p.position, 2 * p.hole_radius) for p in snapshot.pads]),
    }
