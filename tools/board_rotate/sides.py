"""The straight sides of the board edge."""
import math
from itertools import pairwise

import shapely
from shapely.geometry import Point

from pcb.geometry import mm_to_nm, nm_to_mm

from .rotation import normalize

MIN_LENGTH = mm_to_nm(1)
PROBE = mm_to_nm(0.01)  # At this distance from the side it checks if it is inside or outside the board.


def straight_sides(shapes, area) -> list[dict]:
    """In mm. 'out' is where the side faces from the board, in counterclockwise degrees.

    'area' may be None if the edge is not closed; then the centre decides what is outside.
    """
    segments = [s for shape in shapes for s in _segments(shape) if math.dist(*s) >= MIN_LENGTH]
    if not segments:
        return []
    middle = area.centroid if area is not None else shapely.multilinestrings(segments).centroid
    return [
        {
            "from": [nm_to_mm(v) for v in a],
            "to": [nm_to_mm(v) for v in b],
            "length": nm_to_mm(math.dist(a, b)),
            "out": _outward(a, b, area, middle),
        }
        for a, b in segments
    ]


def _outward(a, b, area, middle) -> float:
    length = math.dist(a, b)
    nx, ny = (b[1] - a[1]) / length, (a[0] - b[0]) / length
    x, y = (a[0] + b[0]) / 2, (a[1] + b[1]) / 2
    if area is not None:
        inside = area.contains(Point(x + nx * PROBE, y + ny * PROBE))
    else:
        inside = (middle.x - x) * nx + (middle.y - y) * ny > 0
    if inside:
        nx, ny = -nx, -ny
    return normalize(round(math.degrees(math.atan2(-ny, nx)), 6))


def _xy(v) -> tuple[int, int]:
    return v.x_nm, v.y_nm


def _segments(shape) -> list[tuple]:
    kind = shape.WhichOneof("geometry")
    if kind == "segment":
        return [(_xy(shape.segment.start), _xy(shape.segment.end))]
    if kind == "rectangle":
        (x0, y0), (x1, y1) = _xy(shape.rectangle.top_left), _xy(shape.rectangle.bottom_right)
        corners = [(x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0)]
        return list(pairwise(corners))
    if kind == "polygon":
        return [s for p in shape.polygon.polygons for ring in (p.outline, *p.holes) for s in _between_nodes(ring.nodes)]
    return []


def _between_nodes(nodes) -> list[tuple]:
    """The straight segments of a closed outline; its arcs do not count."""
    ends = [(_xy(n.arc.start), _xy(n.arc.end)) if n.HasField("arc") else (_xy(n.point),) * 2 for n in nodes]
    return [(a[1], b[0]) for a, b in pairwise([*ends, *ends[:1]])]
