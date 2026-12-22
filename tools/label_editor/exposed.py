"""What a label is cut around: places without solder mask, where nothing is printed, and silkscreen of components."""
from typing import NamedTuple

import shapely
from kipy.proto.board.board_types_pb2 import BoardLayer
from shapely.affinity import translate
from shapely.geometry import Point
from shapely.geometry.base import BaseGeometry

from pcb.board_reader import copper_geometry, footprint_items, pad_shapes, polyset_area
from pcb.geometry import MM_TO_NM, areas_only
from pcb.pads import pads_in

from .artwork import printable
from .lettering import svg_path


PREVIEW_ERROR_MM = 0.005


class Opening(NamedTuple):
    reference: str | None  # Of its component, or None if it is not in one.
    shape: BaseGeometry  # In mm, seen from its side.


def read_openings(board, footprints: list, back: bool) -> list[Opening]:
    """Pads and vias not covered with solder mask, and what is drawn on the mask layer. Texts there are left out."""
    mask = BoardLayer.BL_B_Mask if back else BoardLayer.BL_F_Mask
    pads = [(pad, fp) for fp in footprints for pad in pads_in(fp.definition.items) if mask in pad.pad_stack.layers]
    copper = pad_shapes(board, [pad.id for pad, _ in pads], mask)
    openings = [(fp.reference_field.text.text.text, copper.get(pad.id.value) or _hole(pad)) for pad, fp in pads]
    # KiCad only lists the mask layer in a via that is not tented, also when the board decides it.
    vias = [via.proto for via in board.get_vias()]
    openings += [(None, _via(via)) for via in vias if mask in via.pad_stack.layers]
    inside = footprint_items(footprints)
    shapes = [s.proto for s in board.get_shapes()] + inside["BoardGraphicShape"]
    openings += [(None, copper_geometry(s.shape)) for s in shapes if s.layer == mask]
    zones = [z.proto for z in board.get_zones()] + inside["Zone"]
    openings += [(None, polyset_area(f.shapes)) for zone in zones for f in zone.filled_polygons if f.layer == mask]
    solid = [(name, areas_only(shape)) for name, shape in openings if shape is not None]
    return [Opening(name, seen(shape, back)) for name, shape in solid if not shape.is_empty]


def cut_around(art: list, openings: list[Opening], origin: list[float], clearance: float) -> tuple[list, list[Opening]]:
    """The label without what is closer than 'clearance' to an opening, and the openings it was cut around."""
    if not art or not openings:
        return art, []
    x, y = origin
    around = [translate(opening.shape, -x, -y).buffer(clearance) for opening in openings]
    pairs = shapely.STRtree(around).query(art, predicate="intersects").T
    near = sorted({i for piece, i in pairs if art[piece].intersection(around[i]).area > 0})
    if not near:
        return art, []
    return printable(shapely.difference(art, shapely.union_all([around[i] for i in near]))), [openings[i] for i in near]


def draw(openings: list[Opening]) -> list[dict]:
    """For the preview, seen from the side of the openings."""
    return [{"d": svg_path(o.shape.simplify(PREVIEW_ERROR_MM)), "box": list(o.shape.bounds)} for o in openings]


def seen(shape: BaseGeometry, back: bool) -> BaseGeometry:
    """From nm on the board to mm from the side being edited: the back is seen mirrored."""
    return shapely.transform(shape, lambda xy: xy * ((-1 if back else 1) / MM_TO_NM, 1 / MM_TO_NM))


def _hole(pad) -> BaseGeometry | None:
    size = pad.pad_stack.drill.diameter
    return _circle(pad.position, max(size.x_nm, size.y_nm))


def _via(via) -> BaseGeometry | None:
    layers = via.pad_stack.copper_layers
    return _circle(via.position, max((layer.size.x_nm for layer in layers), default=0))


def _circle(position, diameter: int) -> BaseGeometry | None:
    return Point(position.x_nm, position.y_nm).buffer(diameter / 2) if diameter else None
