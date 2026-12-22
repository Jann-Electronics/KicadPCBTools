"""Builds the final drawing. Each step adds ink or cuts what is already there, in design order.

The preview does the same with an SVG mask: ui/src/app/tools/label-editor/artwork.ts.
"""
import math

import shapely
from shapely.affinity import rotate, translate
from shapely.geometry import LineString, Polygon
from shapely.geometry.base import BaseGeometry

from pcb.geometry import areas_only, make_polygon

# Between centres of hatch lines, in line widths.
HATCH_PITCH = 3
MITRE = 5
# Leftovers of a cut that no manufacturer prints.
SMALLEST_MM2 = 0.002
GRID_MM = 1e-6


def compose(steps: list[dict], letterings: list[BaseGeometry]) -> list[Polygon]:
    """'letterings' brings, in order, the shape of each text step."""
    letterings = iter(letterings)
    art = Polygon()
    for step in steps:
        shape = _shape(step, letterings)
        art = art.union(shape) if step["add"] else art.difference(shape)
    return printable(art)


def printable(art: BaseGeometry) -> list[Polygon]:
    """Its pieces, without the ones too small to print."""
    art = areas_only(shapely.set_precision(art, GRID_MM))
    return [p for p in shapely.get_parts(art) if p.area > SMALLEST_MM2]


def _shape(step: dict, letterings) -> BaseGeometry:
    kind = step["kind"]
    if kind == "text":
        # With Y downward, a positive shapely angle rotates the opposite way to KiCad.
        return translate(rotate(next(letterings), -step["angle"], origin=(0, 0)), step["x"], step["y"])
    if kind == "line":
        return LineString(step["points"]).buffer(step["width"] / 2)
    area = make_polygon([tuple(p) for p in step["points"]])
    if kind == "area":
        return area
    border = area.difference(area.buffer(-step["width"], join_style="mitre", mitre_limit=MITRE))
    return border.union(_hatch(area, step["width"])) if kind == "hatch" else border


def _hatch(area: BaseGeometry, width: float) -> BaseGeometry:
    """Lines at 45 degrees. They start at the origin, so the hatch continues from one shape to the next."""
    if area.is_empty:
        return area
    x0, y0, x1, y1 = area.bounds
    step = width * HATCH_PITCH * math.sqrt(2)
    first, last = math.floor((x0 + y0) / step), math.ceil((x1 + y1) / step)
    lines = [LineString([(n * step - y0 + 1, y0 - 1), (n * step - y1 - 1, y1 + 1)]) for n in range(first, last + 1)]
    return shapely.union_all([line.buffer(width / 2, cap_style="flat") for line in lines]).intersection(area)
