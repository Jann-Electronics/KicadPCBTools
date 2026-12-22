"""What a label runs into on the board: pads, other silkscreen and the board's edge."""
import shapely
from kipy.proto.board.board_types_pb2 import BoardLayer, BoardText
from shapely.affinity import translate
from shapely.geometry import Point
from shapely.geometry.base import BaseGeometry

from pcb.board_reader import copper_geometry, pad_shapes
from pcb.geometry import MM_TO_NM, board_area
from pcb.pads import pads_in
from pcb.silkscreen import BACK, FRONT

from . import label
from .lettering import letters_area, svg_path

# Below this, two things only touch.
SMALLEST_MM2 = 0.01
PADS, SILK, LABEL, LOOSE = "pads", "silk", "label", "loose"


class Obstacles:
    """A reading of the board. Each side is prepared the first time it is checked."""

    def __init__(self, board, footprints: list, silk: list[list], loose: list, edges: list):
        """'silk' and 'loose' come from silkscreen.draw_items, in nm."""
        self._board = board
        self._footprints = footprints
        self._silk = silk
        self._loose = loose
        self._sides: dict[bool, tuple] = {}
        self.has_edges = bool(edges)
        self._area = board_area(edges)

    def check(self, art: list, origin: list[float], back: bool, own: str) -> dict:
        """'art' as compose gives it. 'own' is the id of the label being edited, or ''."""
        if back not in self._sides:
            self._sides[back] = self._read_side(back)
        tree, owners = self._sides[back]
        ink = translate(shapely.union_all(art), *origin)
        found: dict[tuple, list] = {}
        for i in tree.query(ink, predicate="intersects"):
            kind, uid, reference = owners[i]
            if not own or uid != own:
                found.setdefault((kind, uid, reference), []).append(ink.intersection(tree.geometries[i]))
        hits = {key: shapely.union_all(parts) for key, parts in found.items()}
        hits = {key: hit for key, hit in hits.items() if hit.area > SMALLEST_MM2}
        area = None if self._area is None else _seen(self._area, back)
        outside = ink.difference(area) if area is not None else shapely.Polygon()
        is_outside = outside.area > SMALLEST_MM2
        marks = shapely.union_all([*hits.values(), *([outside] if is_outside else [])])
        kinds = {kind for kind, *_ in hits}
        return {
            "pads": sorted(reference for kind, _, reference in hits if kind == PADS),
            "silk": sorted(reference for kind, _, reference in hits if kind == SILK),
            "label": LABEL in kinds,
            "loose": LOOSE in kinds,
            "outside": is_outside,
            "openEdge": self.has_edges and self._area is None,
            "mark": svg_path(_areas(marks)),
        }

    def _read_side(self, back: bool) -> tuple:
        shapes, owners = [], []

        def add(owner: tuple, shape: BaseGeometry | None) -> None:
            if shape is not None and not shape.is_empty:
                shapes.append(_seen(shape, back))
                owners.append(owner)

        mask = BoardLayer.BL_B_Mask if back else BoardLayer.BL_F_Mask
        # Without an opening in the solder mask the silkscreen is printed over the pad.
        pads = [
            (pad, fp) for fp in self._footprints for pad in pads_in(fp.definition.items) if mask in pad.pad_stack.layers
        ]
        copper = pad_shapes(self._board, [pad.id for pad, _ in pads], mask)
        for pad, fp in pads:
            shape = copper.get(pad.id.value)
            owner = PADS, fp.id.value, _reference(fp)
            add(owner, _hole(pad) if shape is None else shape)
        silk_layer = BACK if back else FRONT
        for fp, items in zip(self._footprints, self._silk):
            owner = LABEL if label.read(fp) else SILK, fp.id.value, _reference(fp)
            for item, drawn in items:
                if item.layer == silk_layer:
                    add(owner, _ink(item, drawn))
        for item, drawn in self._loose:
            if item.layer == silk_layer:
                add((LOOSE, "", ""), _ink(item, drawn))
        return shapely.STRtree(shapes), owners


def _reference(footprint) -> str:
    return footprint.reference_field.text.text.text


def _ink(item, drawn) -> BaseGeometry | None:
    return letters_area(drawn) if isinstance(item, BoardText) else copper_geometry(item.shape)


def _hole(pad) -> BaseGeometry | None:
    size = pad.pad_stack.drill.diameter
    radius = max(size.x_nm, size.y_nm) / 2
    return Point(pad.position.x_nm, pad.position.y_nm).buffer(radius) if radius else None


def _seen(shape: BaseGeometry, back: bool) -> BaseGeometry:
    """In mm, from the side being edited: the back is seen mirrored."""
    return shapely.transform(shape, lambda xy: xy * ((-1 if back else 1) / MM_TO_NM, 1 / MM_TO_NM))


def _areas(shape: BaseGeometry) -> BaseGeometry:
    return shapely.union_all([g for g in shapely.get_parts(shape) if g.area])
