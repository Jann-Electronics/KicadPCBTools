"""Texts as KiCad draws them, centred on the origin."""
from dataclasses import dataclass

import shapely
from kipy.proto.common.types.base_types_pb2 import Text
from shapely.affinity import translate
from shapely.geometry import Polygon
from shapely.geometry.base import BaseGeometry

from pcb.board_reader import copper_geometry, polyset_area
from pcb.geometry import MM_TO_NM, areas_only, mm_to_nm
from pcb.silkscreen import text_shapes

# Thickness of the KiCad stroke font, as a fraction of the size.
STROKE, BOLD_STROKE = 1 / 8, 1 / 5


@dataclass
class Lettering:
    shape: BaseGeometry  # In mm. The vertical 0 is half of a capital letter.
    cap_height: float


def letter(board, specs: list[dict]) -> list[Lettering]:
    """Each spec has text, font, size and bold."""
    texts = [_text(spec, content) for spec in specs for content in (spec["text"], "H")]
    shapes = [_geometry(s) for s in text_shapes(board, texts)]
    result = []
    for shape, capital in zip(shapes[::2], shapes[1::2]):
        _, top, _, bottom = capital.bounds
        if not shape.is_empty:
            left, _, right, _ = shape.bounds
            shape = translate(shape, -(left + right) / 2, -(top + bottom) / 2)
        result.append(Lettering(shape, bottom - top))
    return result


def svg_path(shape: BaseGeometry) -> str:
    """For a <path> with fill-rule evenodd."""
    parts = [p for p in shapely.get_parts(shape) if not p.is_empty]
    rings = [ring for p in parts for ring in (p.exterior, *p.interiors)]
    return "".join("M" + "L".join(f"{x:.4f} {y:.4f}" for x, y in ring.coords[:-1]) + "Z" for ring in rings)


def _text(spec: dict, content: str) -> Text:
    text = Text(text=content)
    attributes = text.attributes
    attributes.font_name = spec["font"]
    attributes.bold = spec["bold"]
    attributes.visible = True
    attributes.size.x_nm = attributes.size.y_nm = mm_to_nm(spec["size"])
    attributes.stroke_width.value_nm = mm_to_nm(spec["size"] * (BOLD_STROKE if spec["bold"] else STROKE))
    return text


def _geometry(shapes) -> BaseGeometry:
    return shapely.transform(letters_area(shapes), lambda xy: xy / MM_TO_NM)


def letters_area(shapes) -> BaseGeometry:
    """Area of what KiCad answers for a text, in nm."""
    # KiCad gives the letters of a normal font as unfilled polygons, and its own as strokes.
    parts = [polyset_area(s.polygon) if s.HasField("polygon") else copper_geometry(s) for s in shapes]
    parts = [p for p in parts if p is not None]
    return areas_only(shapely.union_all(parts)) if parts else Polygon()
