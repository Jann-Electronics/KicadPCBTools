"""Draws the background board and places the labels."""
import shapely
from kipy.proto.board.board_types_pb2 import BoardGraphicShape, BoardLayer, BoardText, Field, FootprintInstance
from kipy.proto.common.types import KIID

from host.errors import UserError
from pcb.board_reader import copper_geometry
from pcb.commits import commit
from pcb.footprints import read_footprints, read_selected_footprints, select_footprints, update_footprints
from pcb.geometry import nm_to_mm
from pcb.items import create_items
from pcb.outline import bounds_mm, read_edges, svg_path
from pcb.pads import draw_pad, pads_in
from pcb.silkscreen import BACK, FRONT, draw_items, graphics_in, read_loose, side_strokes, straighten

from . import label, lettering
from .artwork import compose
from .collisions import Obstacles
from .design import check_items


class LabelManager:
    def __init__(self, get_board):
        """get_board returns the board open now; it is requested again on each operation."""
        self._get_board = get_board
        self._obstacles: Obstacles | None = None

    def read_drawing(self) -> dict:
        board = self._get_board()
        footprints = read_footprints(board)
        edges = read_edges(board, footprints)
        groups = [_silk_of(fp) for fp in footprints]
        *drawn, loose = draw_items(board, [*groups, _visible(read_loose(board))])
        self._obstacles = Obstacles(board, footprints, drawn, loose, edges)
        return {
            "parts": [self._part(fp, silk, side_strokes(items)) for fp, silk, items in zip(footprints, groups, drawn)],
            "loose": side_strokes(loose),
            "outline": svg_path(edges),
            "bounds": bounds_mm(edges),
        }

    def measure(self, texts: list[dict]) -> list[dict]:
        return [
            {
                "path": lettering.svg_path(t.shape),
                "bounds": None if t.shape.is_empty else list(t.shape.bounds),
                "cap": t.cap_height,
            }
            for t in lettering.letter(self._get_board(), texts)
        ]

    def check(self, steps: list[dict], origin: list[float], back: bool, own: str) -> dict:
        """What the label would run into where it is now, as of the last read_drawing. 'own' is as in 'replace'."""
        if self._obstacles is None:
            self.read_drawing()
        return self._obstacles.check(self._compose(self._get_board(), steps), origin, back, own)

    @staticmethod
    def _compose(board, steps: list[dict]) -> list:
        texts = lettering.letter(board, [s for s in steps if s["kind"] == "text"])
        return compose(steps, [t.shape for t in texts])

    def place(
        self, steps: list[dict], items: list[dict], origin: list[float], back: bool, replace: str, select: bool = True
    ) -> dict:
        """'replace' is the id of the label being edited, or ''."""
        board = self._get_board()
        art = self._compose(board, steps)
        if not art:
            raise UserError("There is nothing to print. What you cut out needs a filled shape behind it.")
        footprint = label.build(art, check_items(items), origin, back)
        current = next((fp for fp in read_footprints(board) if fp.id.value == replace), None) if replace else None
        with commit(board, "Label Editor"):
            if current is None:
                footprint = self._create(board, footprint)
            else:
                footprint.id.CopyFrom(current.id)
                footprint.locked = current.locked
                update_footprints(board, [footprint])
        if select:
            board.clear_selection()
            select_footprints(board, [footprint])
        return {"id": footprint.id.value, "updated": current is not None}

    def remove(self, label_id: str) -> None:
        board = self._get_board()
        if any(fp.id.value == label_id for fp in read_footprints(board)):
            with commit(board, "Label Editor"):
                board.remove_items_by_id([KIID(value=label_id)])

    def selection(self) -> list[str]:
        return sorted(fp.id.value for fp in read_selected_footprints(self._get_board()))

    @staticmethod
    def _part(footprint: FootprintInstance, silk: list, strokes: dict) -> dict:
        return {
            "id": footprint.id.value,
            "reference": footprint.reference_field.text.text.text,
            "value": footprint.value_field.text.text.text,
            "back": footprint.layer == BoardLayer.BL_B_Cu,
            "pads": [
                {**draw_pad(pad), "number": pad.number, "net": pad.net.name}
                for pad in pads_in(footprint.definition.items)
            ],
            "silk": strokes,
            "silkBounds": _bounds(silk),
            "label": label.read(footprint),
        }

    @staticmethod
    def _create(board, footprint: FootprintInstance) -> FootprintInstance:
        refused = "KiCad did not accept the label, so nothing was changed."
        created = FootprintInstance()
        if not create_items(board, [footprint], refused)[0].Unpack(created):
            raise RuntimeError(refused)
        return created


def _visible(graphics: list) -> list:
    return [
        g for g in graphics
        if g.layer in (FRONT, BACK) and not (isinstance(g, BoardText) and not g.text.attributes.visible)
    ]


def _silk_of(footprint: FootprintInstance) -> list:
    # ${REFERENCE} and ${VALUE} only resolve inside the component.
    graphics = [
        g for g in _visible(graphics_in(footprint.definition.items))
        if not (isinstance(g, BoardText) and "${" in g.text.text)
    ]
    graphics += [f.text for f in _fields_of(footprint) if f.visible and f.text.layer in (FRONT, BACK)]
    for graphic in graphics:
        straighten(graphic)
    return graphics


def _fields_of(footprint: FootprintInstance) -> list[Field]:
    """The reference, the value and those added by the user."""
    fields = [footprint.reference_field, footprint.value_field]
    for item in footprint.definition.items:
        field = Field()
        if item.Unpack(field):
            fields.append(field)
    return fields


def _bounds(graphics: list) -> list[float] | None:
    shapes = [copper_geometry(g.shape) for g in graphics if isinstance(g, BoardGraphicShape)]
    shapes = [s for s in shapes if s is not None and not s.is_empty]
    return [nm_to_mm(v) for v in shapely.total_bounds(shapes)] if shapes else None
