"""Builds the final drawing. Each step adds ink or cuts what is already there, in design order.

The preview does the same with an SVG mask: ui/src/app/tools/label-editor/artwork.ts.
"""
import math

import shapely
from shapely.affinity import rotate, translate
from shapely.geometry import LineString, Polygon, box
from shapely.geometry.base import BaseGeometry

from pcb.geometry import areas_only, make_polygon

from .tracing import fill_rings

MITRE = 5
# Leftovers of a cut that no manufacturer prints.
SMALLEST_MM2 = 0.002
GRID_MM = 1e-6
# What many manufacturers print well.
FINE_MM = 0.15
# Pointed corners always lose something.
FINE_SHARE = 0.02


def compose(steps: list[dict], letterings: list[BaseGeometry]) -> list[Polygon]:
    """'letterings' brings, in order, the shape of each text step. The pieces can overlap."""
    letterings = iter(letterings)
    # Crossed lines go apart: joined, a whole board has tens of thousands of holes and takes seconds.
    art, crossed = Polygon(), Polygon()
    for step in steps:
        shape = _shape(step, letterings)
        if step["add"]:
            art = art.union(shape)
            if step["kind"] == "hatch" and step["crossed"]:
                crossed = crossed.union(_hatch(_area(step), step, step["angle"] + 90))
        else:
            art, crossed = art.difference(shape), crossed.difference(shape)
    return printable([art, crossed])


def printable(art) -> list[Polygon]:
    """The pieces of several shapes, without the ones too small to print."""
    shapes = [areas_only(shape) for shape in shapely.set_precision(art, GRID_MM)]
    return [p for p in shapely.get_parts(shapes) if p.area > SMALLEST_MM2]


def _shape(step: dict, letterings) -> BaseGeometry:
    kind = step["kind"]
    if kind == "text":
        # With Y downward, a positive shapely angle rotates the opposite way to KiCad.
        return translate(rotate(next(letterings), -step["angle"], origin=(0, 0)), step["x"], step["y"])
    if kind == "line":
        return LineString(step["points"]).buffer(step["width"] / 2)
    area = _area(step)
    if kind == "area":
        return area
    if kind == "hatch" and not step["outline"]:
        return _hatch(area, step, step["angle"])
    border = area.difference(area.buffer(-step["width"], join_style="mitre", mitre_limit=MITRE))
    return border.union(_hatch(area, step, step["angle"])) if kind == "hatch" else border


def _area(step: dict) -> BaseGeometry:
    if "rings" in step:
        return fill_rings(step["rings"], evenodd=True)
    return make_polygon([tuple(p) for p in step["points"]])


def has_fine_art(steps: list[dict]) -> bool:
    """Does an imported drawing have parts too thin to print well?"""
    areas = [_area(step) for step in steps if step["kind"] == "area" and "rings" in step]
    return any(_is_fine(area) for area in areas)


def _is_fine(area: BaseGeometry) -> bool:
    radius = FINE_MM / 2
    thick = area.buffer(-radius).buffer(radius * 1.5)
    return area.difference(thick).area > area.area * FINE_SHARE


def _hatch(area: BaseGeometry, step: dict, angle: float) -> BaseGeometry:
    """They are measured from the origin, so the hatch continues from one shape to the next."""
    if area.is_empty:
        return area
    lines = _lines(area, math.radians(angle), step["width"], step["gap"])
    return shapely.union_all(lines).intersection(area)


def _lines(area: BaseGeometry, angle: float, width: float, gap: float) -> list[BaseGeometry]:
    """Lines that cover the area, at that angle counterclockwise as seen on screen."""
    along, across = (math.cos(angle), -math.sin(angle)), (math.sin(angle), math.cos(angle))
    corners = list(box(*area.bounds).exterior.coords)
    reach = [x * along[0] + y * along[1] for x, y in corners]
    away = [x * across[0] + y * across[1] for x, y in corners]
    pitch = width + gap

    def at(distance: float, offset: float) -> tuple[float, float]:
        return along[0] * distance + across[0] * offset, along[1] * distance + across[1] * offset

    lines = [
        LineString([at(min(reach) - 1, n * pitch), at(max(reach) + 1, n * pitch)])
        for n in range(math.floor(min(away) / pitch), math.ceil(max(away) / pitch) + 1)
    ]
    return [line.buffer(width / 2, cap_style="flat") for line in lines]
