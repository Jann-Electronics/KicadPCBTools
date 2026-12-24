"""Turns what the interface reads from an SVG into the rings of a single drawing.

Overlapping pieces are joined and the white ones are cut, so the rings follow the even-odd rule.
"""
from itertools import groupby

import numpy as np
import shapely
from shapely.geometry import LinearRing, LineString, Point, Polygon
from shapely.geometry.base import BaseGeometry

from host.errors import UserError
from pcb.geometry import areas_only

# Parts of the longest side. A 20 mm drawing changes less than 0.004 mm.
FINEST = 1 / 5000
COARSEST = 1 / 1000
# Under what the editor already loses in a curve.
MERGED_MM = 0.002
MANY_POINTS = 8000
MOST_POINTS = 30000
DECIMALS = 5

CAPS = {"butt": "flat", "square": "square", "round": "round"}
JOINS = {"miter": "mitre", "bevel": "bevel", "round": "round"}


def trace(shapes: list[dict]) -> dict:
    """The rings go from -0.5 to 0.5 in each direction. The size is in the units of 'shapes'."""
    art = _paint(shapes)
    if art.is_empty:
        raise UserError("That file has nothing to print.")
    x0, y0, x1, y1 = art.bounds
    return _to_rings(art, max(x1 - x0, y1 - y0) * FINEST)


def merge(pieces: list[list[dict]]) -> dict:
    """
    As 'trace', in mm and with its center. Each piece has its shapes from back to front, that add ink or cut
    what is behind them in the same piece. One with a width is a line.
    """
    inks, art = [], Polygon()
    for piece in pieces:
        own = Polygon()
        for shape in piece:
            is_line = shape["width"] is not None
            area = LineString(shape["rings"][0]).buffer(shape["width"] / 2) if is_line else fill_rings(shape["rings"], evenodd=True)
            if shape["add"]:
                inks.append(area)
            own = own.union(area) if shape["add"] else own.difference(area)
        art = art.union(own)
    if not _are_together(inks):
        raise UserError("Some of them do not touch the others, so they cannot be merged. Group them instead.")
    art = areas_only(art)
    if art.is_empty:
        raise UserError("Nothing would be left after cutting it, so it was not merged.")
    x0, y0, x1, y1 = art.bounds
    return {**_to_rings(art, min(MERGED_MM, max(x1 - x0, y1 - y0) * FINEST)), "x": (x0 + x1) / 2, "y": (y0 + y1) / 2}


def _are_together(areas: list[BaseGeometry]) -> bool:
    """One drawing can already come in several parts, so the parts of the result do not say it."""
    pending, reached = areas[1:], areas[:1]
    while reached:
        area = reached.pop()
        reached += [other for other in pending if other.intersects(area)]
        pending = [other for other in pending if not other.intersects(area)]
    return not pending


def _to_rings(art: BaseGeometry, tolerance: float) -> dict:
    x0, y0, x1, y1 = art.bounds
    width, height = x1 - x0, y1 - y0
    longest = max(width, height)
    simple = _simplify(art, tolerance)
    while shapely.get_num_coordinates(simple) > MANY_POINTS and tolerance < longest * COARSEST:
        tolerance *= 2
        simple = _simplify(art, tolerance)
    count = int(shapely.get_num_coordinates(simple))
    if simple.is_empty or min(width, height) < longest / 1000:
        raise UserError("That drawing has nothing to print.")
    if count > MOST_POINTS:
        raise UserError("That drawing has too much detail for a silkscreen. Use one with fewer points.")
    middle, size = np.array([(x0 + x1) / 2, (y0 + y1) / 2]), np.array([width, height])
    rings = [
        np.round((shapely.get_coordinates(ring)[:-1] - middle) / size, DECIMALS).tolist()
        for part in shapely.get_parts(simple) for ring in (part.exterior, *part.interiors)
    ]
    return {"rings": rings, "width": width, "height": height, "heavy": count > MANY_POINTS}


def _simplify(art: BaseGeometry, tolerance: float) -> BaseGeometry:
    parts = shapely.get_parts(areas_only(art.simplify(tolerance)))
    return shapely.multipolygons([p for p in parts if p.area > tolerance ** 2])


def _paint(shapes: list[dict]) -> BaseGeometry:
    layers = [layer for shape in shapes for layer in _layers(shape)]
    # A white logo made for a dark background.
    is_white = not any(is_ink for is_ink, _ in layers)
    art = Polygon()
    for is_ink, group in groupby(layers, lambda layer: layer[0] or is_white):
        piece = shapely.union_all([area for _, area in group])
        art = art.union(piece) if is_ink else art.difference(piece)
    return areas_only(art)


def _layers(shape: dict) -> list[tuple[bool, BaseGeometry]]:
    """The fill and, over it, the line. Each one with whether it is printed."""
    layers = []
    if shape["fill"] is not None:
        layers.append((shape["fill"], fill_rings([p["points"] for p in shape["paths"]], shape["evenodd"])))
    if shape["line"]:
        layers.append((shape["line"]["ink"], _stroke(shape["paths"], shape["line"])))
    for clip in shape["clips"]:
        window = shapely.union_all([fill_rings(c["rings"], c["evenodd"]) for c in clip])
        layers = [(is_ink, areas_only(area.intersection(window))) for is_ink, area in layers]
    return [(is_ink, area) for is_ink, area in layers if not area.is_empty]


def _stroke(paths: list[dict], line: dict) -> BaseGeometry:
    options = {
        "cap_style": CAPS.get(line["cap"], "flat"), "join_style": JOINS.get(line["join"], "mitre"),
        "mitre_limit": max(1, line["limit"]),
    }
    areas = []
    for path in paths:
        points = _without_repeats(path["points"])
        if len(points) == 1:
            # A line of no length is a dot, and only with these ends.
            if options["cap_style"] != "flat":
                areas.append(Point(points[0]).buffer(line["width"] / 2, cap_style=options["cap_style"]))
            continue
        is_ring = path["closed"] and len(points) > 2
        areas.append((LinearRing if is_ring else LineString)(points).buffer(line["width"] / 2, **options))
    return shapely.union_all(areas)


def fill_rings(rings: list, evenodd: bool) -> BaseGeometry:
    """The area inside the rings, that can cross themselves and each other."""
    rings = [r for r in map(_without_repeats, rings) if len(r) > 2]
    if len(rings) == 1:
        area = Polygon(rings[0])
        if area.is_valid:
            return area
    if not rings:
        return Polygon()
    closed = [np.array([*r, r[0]], dtype=float) for r in rings]
    faces = shapely.get_parts(shapely.polygonize([shapely.union_all([LineString(r) for r in closed])]))
    starts, ends = np.concatenate([r[:-1] for r in closed]), np.concatenate([r[1:] for r in closed])
    inside = [f for f in faces if _is_filled(shapely.get_coordinates(f.representative_point())[0], starts, ends, evenodd)]
    return areas_only(shapely.union_all(inside)) if inside else Polygon()


def _is_filled(point, starts, ends, evenodd: bool) -> bool:
    x, y = point
    up, down = (starts[:, 1] <= y) & (ends[:, 1] > y), (starts[:, 1] > y) & (ends[:, 1] <= y)
    crossing = up | down
    a, b = starts[crossing], ends[crossing]
    is_right = a[:, 0] + (y - a[:, 1]) * (b[:, 0] - a[:, 0]) / (b[:, 1] - a[:, 1]) > x
    turns = np.where(up[crossing], 1, -1)[is_right]
    return bool(len(turns) % 2 if evenodd else turns.sum())


def _without_repeats(points: list) -> list:
    points = [tuple(p) for p in points]
    kept = [p for i, p in enumerate(points) if not i or p != points[i - 1]]
    return kept[:-1] if len(kept) > 1 and kept[0] == kept[-1] else kept
