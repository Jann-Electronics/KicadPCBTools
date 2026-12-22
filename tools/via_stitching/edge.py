"""The row of vias along the edge of a zone. Pure geometry in nm."""
import math
from typing import Callable, Iterator

import shapely
from shapely.geometry import LinearRing, Polygon
from shapely.geometry.base import BaseGeometry

from pcb.geometry import XY

# Sharper turns get a via of their own. The chords of a rounded corner turn less.
_CORNER = math.radians(30)
_SIMPLIFY_NM = 1_000
# Tried when a spot is taken, as parts of the distance between vias.
_SHIFTS = (0, 1 / 8, -1 / 8, 1 / 4, -1 / 4, 3 / 8, -3 / 8)


def edge_rings(outline: BaseGeometry, board: BaseGeometry | None, inset: int) -> list[LinearRing]:
    """The outer edge of a zone inside the board, moved inwards."""
    area = outline.buffer(-inset)
    if board is not None:
        area = area.intersection(board.buffer(-inset))
    parts = [p for p in shapely.get_parts(area.simplify(_SIMPLIFY_NM)) if isinstance(p, Polygon) and not p.is_empty]
    return [part.exterior for part in parts]


def ring_spots(ring: LinearRing, spacing: int, minimum: int, is_free: Callable[[int, int], bool]) -> Iterator[XY]:
    """One spot in each corner and the rest evenly between them, up to `spacing` apart.

    A spot that is not free moves along the edge if that helps.
    """
    for s, step in _stations(ring, spacing, minimum):
        points = (_at(ring, (s + shift * step) % ring.length) for shift in _SHIFTS)
        yield next((p for p in points if is_free(*p)), _at(ring, s))


def _at(ring: LinearRing, s: float) -> XY:
    point = shapely.line_interpolate_point(ring, s)
    return round(point.x), round(point.y)


def _stations(ring: LinearRing, spacing: int, minimum: int) -> Iterator[tuple[float, float]]:
    """Distances along the ring, and how far the next one is."""
    corners = _corners(ring, minimum) or [0.0]
    for start, end in zip(corners, corners[1:] + [corners[0] + ring.length]):
        length = end - start
        count = math.ceil(length / spacing - 1e-6)
        if length / count < minimum:
            count = max(1, int(length // minimum))
        for i in range(count):
            yield start + i * length / count, length / count


def _corners(ring: LinearRing, minimum: int) -> list[float]:
    points = list(ring.coords)[:-1]
    found, s = [], 0.0
    for i, (x, y) in enumerate(points):
        (ax, ay), (bx, by) = points[i - 1], points[(i + 1) % len(points)]
        turn = math.atan2((x - ax) * (by - y) - (y - ay) * (bx - x), (x - ax) * (bx - x) + (y - ay) * (by - y))
        near = found and (s - found[-1] < minimum or found[0] + ring.length - s < minimum)
        if abs(turn) > _CORNER and not near:
            found.append(s)
        s += math.hypot(bx - x, by - y)
    return found
