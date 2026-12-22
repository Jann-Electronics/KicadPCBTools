"""Draws the background board and places the drawings."""
import shapely
from kipy.proto.board.board_types_pb2 import BoardGraphicShape, BoardLayer, BoardText, Field, FootprintInstance
from kipy.proto.common.types import KIID

from host.errors import UserError
from pcb.board_reader import copper_geometry
from pcb.commits import commit
from pcb.footprints import add_to_selection, read_footprints, read_selected_footprints, select_footprints, update_footprints
from pcb.geometry import nm_to_mm
from pcb.items import create_items
from pcb.outline import bounds_mm, read_edges, svg_path
from pcb.pads import draw_pad, pads_in
from pcb.silkscreen import BACK, FRONT, draw_items, graphics_in, read_loose, side_strokes, straighten

from . import exposed, label, lettering
from .artwork import compose, has_fine_art
from .collisions import Obstacles
from .design import NO_CUT, check_cut, check_items


# What KiCad shows in its undo list.
TITLE = "Silkscreen Art"
SIDES = (("front", False), ("back", True))


class LabelManager:
    def __init__(self, get_board):
        """get_board returns the board open now; it is requested again on each operation."""
        self._get_board = get_board
        self._obstacles: Obstacles | None = None

    def _read(self, board) -> tuple:
        """The components with their silkscreen, the loose silkscreen, the edges, and all of it as obstacles."""
        footprints = read_footprints(board)
        edges = read_edges(board, footprints)
        groups = [_silk_of(fp) for fp in footprints]
        *drawn, loose = draw_items(board, [*groups, _visible(read_loose(board))])
        openings = {back: exposed.read_openings(board, footprints, back) for back in (False, True)}
        return footprints, groups, drawn, loose, edges, Obstacles(footprints, drawn, loose, edges, openings)

    def read_drawing(self) -> dict:
        footprints, groups, drawn, loose, edges, obstacles = self._read(self._get_board())
        self._obstacles = obstacles
        return {
            "parts": [self._part(fp, silk, side_strokes(items)) for fp, silk, items in zip(footprints, groups, drawn)],
            "loose": side_strokes(loose),
            "exposed": {side: exposed.draw(obstacles.openings[back]) for side, back in SIDES},
            "componentSilk": {side: exposed.draw(obstacles.component_silk(back)) for side, back in SIDES},
            "looseSilk": {side: exposed.draw(obstacles.loose_silk(back)) for side, back in SIDES},
            "outline": svg_path(edges),
            "area": "" if obstacles.area is None else lettering.svg_path(exposed.seen(obstacles.area, False)),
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

    def check(self, steps: list[dict], origin: list[float], back: bool, own: str, cut: dict = NO_CUT) -> dict:
        """What the label would run into where it is now, as of the last read_drawing. 'own' is as in 'replace'."""
        if self._obstacles is None:
            self.read_drawing()
        art, was_cut = self._obstacles.cut(self._compose(self._get_board(), steps), origin, back, check_cut(cut))
        found = self._obstacles.check(art, origin, back, own)
        return {**found, "cut": was_cut, "empty": not art, "fine": has_fine_art(steps)}

    @staticmethod
    def _compose(board, steps: list[dict]) -> list:
        texts = lettering.letter(board, [s for s in steps if s["kind"] == "text"])
        return compose(steps, [t.shape for t in texts])

    def place(
        self, steps: list[dict], items: list[dict], origin: list[float], back: bool, replace: str, select: bool = True,
        cut: dict = NO_CUT,
    ) -> dict:
        """'replace' is the id of the label being edited, or ''."""
        board = self._get_board()
        art = self._compose(board, steps)
        cut = check_cut(cut)
        if art and any(cut[key] for key in ("pads", "silk", "loose", "edge")):
            footprints, *_, obstacles = self._read(board)
            art, _ = obstacles.cut(art, origin, back, cut)
            if not art:
                raise UserError("Nothing is left of the drawing after cutting it. Move it, or turn off one of the cuts.")
        else:
            footprints = read_footprints(board)
        if not art:
            raise UserError("There is nothing to print. What you cut out needs a filled shape behind it.")
        footprint = label.build(art, check_items(items), origin, back, cut)
        current = next((fp for fp in footprints if fp.id.value == replace), None) if replace else None
        with commit(board, TITLE):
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
            with commit(board, TITLE):
                board.remove_items_by_id([KIID(value=label_id)])

    def select(self, label_id: str) -> None:
        """Leaves only that label selected in KiCad, or nothing with ''."""
        board = self._get_board()
        board.clear_selection()
        if label_id:
            add_to_selection(board, [KIID(value=label_id)])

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
        refused = "KiCad did not accept the drawing, so nothing was changed."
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
