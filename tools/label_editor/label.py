"""A drawing is placed as a footprint that has only silkscreen, called label here. Its design goes in a hidden field."""
import json

import shapely
from kipy.proto.board.board_types_pb2 import BoardGraphicShape, BoardLayer, Field, FootprintInstance
from kipy.proto.common.types.base_types_pb2 import GraphicFillType
from shapely.geometry import Polygon

from pcb.geometry import mm_to_nm, nm_to_mm

from .design import NO_CUT, VERSION, check_cut, check_items

NAME = "Silkscreen_Art"
# Changing it would leave the ones already placed without their design.
FIELD = "PCB Tools label"


def build(art: list[Polygon], items: list[dict], origin: list[float], back: bool, cut: dict = NO_CUT) -> FootprintInstance:
    """'origin' is the 0 point of the design, seen from the side being edited: on the back, X is mirrored."""
    x0, y0, x1, y1 = shapely.total_bounds(art)
    anchor = round(float(x0 + x1) / 2, 4), round(float(y0 + y1) / 2, 4)
    side = -1 if back else 1

    def place(point, x: float, y: float) -> None:
        point.x_nm, point.y_nm = mm_to_nm(side * (origin[0] + x)), mm_to_nm(origin[1] + y)

    footprint = FootprintInstance(layer=BoardLayer.BL_B_Cu if back else BoardLayer.BL_F_Cu)
    place(footprint.position, *anchor)
    # For KiCad, a back footprint that reads straight is rotated 180 degrees.
    footprint.orientation.value_degrees = 180 if back else 0
    footprint.definition.id.entry_name = NAME
    for attributes in (footprint.attributes, footprint.definition.attributes):
        attributes.description = "Made with PCB Tools, Silkscreen Art"
        attributes.not_in_schematic = True
        attributes.exclude_from_bill_of_materials = True
        attributes.exclude_from_position_files = True
        attributes.exempt_from_courtyard_requirement = True

    data = Field(name=FIELD)
    data.text.text.text = json.dumps(
        {"version": VERSION, "anchor": anchor, "cut": cut, "items": items}, ensure_ascii=False
    )
    data.text.text.position.CopyFrom(footprint.position)
    data.text.layer = BoardLayer.BL_B_Fab if back else BoardLayer.BL_F_Fab
    footprint.definition.items.add().Pack(data)

    for polygon in art:
        # One polygon per drawing: with several, KiCad saves only the first in the file.
        drawing = BoardGraphicShape(layer=BoardLayer.BL_B_SilkS if back else BoardLayer.BL_F_SilkS)
        drawing.shape.attributes.fill.fill_type = GraphicFillType.GFT_FILLED
        drawing.shape.attributes.stroke.width.value_nm = 0
        rings = drawing.shape.polygon.polygons.add()
        for line, ring in [(rings.outline, polygon.exterior), *((rings.holes.add(), r) for r in polygon.interiors)]:
            line.closed = True
            for x, y in ring.coords[:-1]:
                place(line.nodes.add().point, x, y)
        footprint.definition.items.add().Pack(drawing)
    return footprint


def read(footprint: FootprintInstance) -> dict | None:
    """The design and how it ended up on the board, or None if the footprint is not a label."""
    for item in footprint.definition.items:
        field = Field()
        if not item.Unpack(field) or field.name != FIELD:
            continue
        try:
            data = json.loads(field.text.text.text)
            items = check_items(data["items"])
            cut = check_cut(data.get("cut", NO_CUT))
            x, y = map(float, data["anchor"])
        except (KeyError, TypeError, ValueError):
            return None
        if data.get("version") != VERSION:
            return None
        back = footprint.layer == BoardLayer.BL_B_Cu
        angle = footprint.orientation.value_degrees
        return {
            "items": items,
            "anchor": [x, y],
            # Labels made before there were cuts do not have it.
            "cut": cut,
            "back": back,
            # What was rotated in KiCad since it was created, seen from its side.
            "angle": (180 - angle if back else angle) % 360,
            "x": (-1 if back else 1) * nm_to_mm(footprint.position.x_nm),
            "y": nm_to_mm(footprint.position.y_nm),
        }
    return None
