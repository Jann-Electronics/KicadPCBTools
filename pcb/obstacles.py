"""Obstacles a new via must keep away from, stored in a uniform grid.

Simple shapes are kept as plain ints and tested in Python; anything else is a
prepared shapely geometry. The grid and the bounding boxes skip almost every
exact test, which is what keeps large boards fast.
"""
from typing import Iterator

import shapely
from shapely.geometry import Point
from shapely.geometry.base import BaseGeometry

from .geometry import dist_point_arc, dist_point_segment, mm_to_nm


_CELL_NM = mm_to_nm(5.0)


class Obstacle:
    """A shape and the distance a via centre must keep from it.

    `bbox` is (x_min, y_min, x_max, y_max) grown by that distance, so a via centre
    outside the box cannot collide and no exact test is needed.
    """

    __slots__ = ("bbox",)

    def hits(self, x: int, y: int) -> bool:
        raise NotImplementedError


class CircleObstacle(Obstacle):
    __slots__ = ("x", "y", "required")

    def __init__(self, x: int, y: int, required: int):
        self.x, self.y, self.required = x, y, required
        self.bbox = (x - required, y - required, x + required, y + required)

    def hits(self, x, y):
        dx, dy = x - self.x, y - self.y
        return dx * dx + dy * dy < self.required * self.required


class SegmentObstacle(Obstacle):
    __slots__ = ("ax", "ay", "bx", "by", "required")

    def __init__(self, ax: int, ay: int, bx: int, by: int, required: int):
        self.ax, self.ay, self.bx, self.by, self.required = ax, ay, bx, by, required
        self.bbox = (
            min(ax, bx) - required, min(ay, by) - required,
            max(ax, bx) + required, max(ay, by) + required,
        )

    def hits(self, x, y):
        return dist_point_segment(x, y, self.ax, self.ay, self.bx, self.by) < self.required


class ArcObstacle(Obstacle):
    __slots__ = ("start", "mid", "end", "required")

    def __init__(self, start: tuple, mid: tuple, end: tuple, bbox: tuple, required: int):
        self.start, self.mid, self.end, self.required = start, mid, end, required
        self.bbox = (bbox[0] - required, bbox[1] - required, bbox[2] + required, bbox[3] + required)

    def hits(self, x, y):
        return dist_point_arc(x, y, *self.start, *self.mid, *self.end) < self.required


class ShapeObstacle(Obstacle):
    """Points within `required` of a geometry: pads, keepouts, copper graphics, edges.

    An area counts as distance 0 from the points inside it. A pad hole goes in
    `hole`, because it needs a different distance than the copper.
    """

    __slots__ = ("geometry", "required", "hole")

    def __init__(self, geometry: BaseGeometry, required: int, hole: CircleObstacle | None = None):
        shapely.prepare(geometry)
        self.geometry, self.required, self.hole = geometry, required, hole
        x0, y0, x1, y1 = geometry.bounds
        box = (int(x0) - required - 1, int(y0) - required - 1, int(x1) + required + 1, int(y1) + required + 1)
        if hole is not None:
            box = (
                min(box[0], hole.bbox[0]), min(box[1], hole.bbox[1]),
                max(box[2], hole.bbox[2]), max(box[3], hole.bbox[3]),
            )
        self.bbox = box

    def hits(self, x, y):
        if self.hole is not None and self.hole.hits(x, y):
            return True
        # Unlike the obstacles above, the exact limit counts as a hit; it is 1 nm.
        return shapely.dwithin(self.geometry, Point(x, y), self.required)


class ZoneObstacle(Obstacle):
    """A copper zone the vias must stay out of, on one layer.

    Its fill is not enough: a zone can be unfilled, and a deleted via leaves its gap until
    the next refill. So the inside of the outline blocks too, except over `own_fills`,
    the copper that the net of the via has on that layer.
    """

    __slots__ = ("zone_id", "outline", "fill", "own_fills", "required")

    def __init__(self, zone_id: str, outline: BaseGeometry, fill: BaseGeometry,
                 own_fills: list[BaseGeometry], required: int):
        self.zone_id = zone_id
        for geometry in (outline, fill, *own_fills):
            shapely.prepare(geometry)
        self.outline, self.fill, self.own_fills, self.required = outline, fill, own_fills, required
        x0, y0, x1, y1 = outline.bounds
        self.bbox = (int(x0) - required - 1, int(y0) - required - 1, int(x1) + required + 1, int(y1) + required + 1)

    def hits(self, x, y):
        point = Point(x, y)
        if shapely.dwithin(self.fill, point, self.required):
            return True
        return self.outline.contains(point) and not any(fill.contains(point) for fill in self.own_fills)


class ObstacleIndex:

    def __init__(self, cell_nm: int = _CELL_NM):
        self._cell = cell_nm
        self._cells: dict[tuple[int, int], list[Obstacle]] = {}

    def add(self, obstacle: Obstacle) -> None:
        x0, y0, x1, y1 = obstacle.bbox
        c = self._cell
        for cx in range(x0 // c, x1 // c + 1):
            for cy in range(y0 // c, y1 // c + 1):
                self._cells.setdefault((cx, cy), []).append(obstacle)

    def hitting(self, x: int, y: int) -> Iterator[Obstacle]:
        for obstacle in self._cells.get((x // self._cell, y // self._cell), ()):
            x0, y0, x1, y1 = obstacle.bbox
            if x0 <= x <= x1 and y0 <= y <= y1 and obstacle.hits(x, y):
                yield obstacle

    def collides(self, x: int, y: int) -> bool:
        return next(self.hitting(x, y), None) is not None
