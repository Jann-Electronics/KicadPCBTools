"""Draws the background board and places the drawings."""
import shapely
from kipy.proto.board.board_types_pb2 import BoardGraphicShape, BoardLayer, BoardText, Field, FootprintInstance
from kipy.proto.common.types import KIID

from pcb.board_reader import copper_geometry
from pcb.commits import commit
from pcb.footprints import add_to_selection, read_footprints, read_selected_footprints, update_footprints
from pcb.geometry import nm_to_mm
from pcb.items import create_items
from pcb.outline import bounds_mm, read_edges, svg_path
from pcb.pads import draw_pad, pads_in
from pcb.silkscreen import BACK, FRONT, draw_items, graphics_in, read_loose, side_strokes, straighten

from . import exposed, label, lettering
from .artwork import compose, has_fine_art
from .collisions import Obstacles
from .design import check_cut, check_items, is_cut
from .fonts import installed_fonts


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
            "labelSilk": {
                side: [{**drawn, "id": o.reference} for o, drawn in zip(found, exposed.draw(found))]
                for side, found in ((side, obstacles.label_silk(back)) for side, back in SIDES)
            },
            "overlaps": [pair for *pair, _ in obstacles.overlaps()],
            "outline": svg_path(edges),
            "area": "" if obstacles.area is None else lettering.svg_path(exposed.seen(obstacles.area, False)),
            "bounds": bounds_mm(edges),
        }

    def read_placed(self) -> dict:
        """Only the drawings of this tool, to look for those that are wrong. It leaves the board read for 'outdated'."""
        footprints, *_, self._obstacles = self._read(self._get_board())
        placed = [(fp.id.value, label.read(fp)) for fp in footprints]
        return {"labels": [{"id": uid, "label": own} for uid, own in placed if own], "overlaps": self._obstacles.overlaps()}

    def measure(self, texts: list[dict]) -> list[dict]:
        return [
            {
                "path": lettering.svg_path(t.shape),
                "bounds": None if t.shape.is_empty else list(t.shape.bounds),
                "cap": t.cap_height,
            }
            for t in lettering.letter(self._get_board(), texts)
        ]

    def check(self, drawings: list[dict], own: list[str]) -> dict:
        """What the drawings would run into where they are now, as of the last read_drawing. See 'save' for both."""
        if self._obstacles is None:
            self.read_drawing()
        found = []
        arts = self._compose(self._get_board(), drawings)
        cut = self._obstacles.cut_all(arts, drawings, [check_cut(d["cut"]) for d in drawings], own)
        for drawing, (art, was_cut) in zip(drawings, cut):
            found.append({
                **self._obstacles.check(art, drawing["origin"], drawing["back"], own),
                "cut": was_cut, "empty": not art, "fine": has_fine_art(drawing["steps"]),
            })
        return _join(found)

    def outdated(self, drawings: list[dict]) -> dict[str, str]:
        """
        The drawings that are not cut as they would be now, as of the last read_drawing, each id with a mark that changes
        with the cut. See 'save' for them: 'replace' has the id of each one.
        """
        if self._obstacles is None:
            self.read_drawing()
        fonts = set(installed_fonts())
        # Another font takes the place of one that is missing, and the letters would always be different.
        is_known = [all(not s["font"] or s["font"] in fonts for s in d["steps"] if s["kind"] == "text") for d in drawings]
        arts = self._compose(self._get_board(), drawings)
        marks = {
            d["replace"]: self._obstacles.outdated_mark(art if known else [], d["origin"], d["back"], check_cut(d["cut"]), d["replace"])
            for d, art, known in zip(drawings, arts, is_known)
        }
        return {uid: mark for uid, mark in marks.items() if mark}

    @staticmethod
    def _compose(board, drawings: list[dict]) -> list[list]:
        """The ink of each drawing. KiCad is asked for all the letters at once."""
        letters = iter(lettering.letter(board, [s for d in drawings for s in d["steps"] if s["kind"] == "text"]))
        return [
            compose(d["steps"], [next(letters).shape for s in d["steps"] if s["kind"] == "text"]) for d in drawings
        ]

    def save(self, drawings: list[dict], remove: list[str]) -> dict:
        """Writes the drawings and deletes those in 'remove', as one undo step.

        A drawing has its steps and items, its origin, back and cut, and in 'replace' the id it has on the board, or ''.
        'ids' has the id of each one, or None if it was not written. 'refused' says why, by position. If something has
        to be deleted, it is all or nothing: what is deleted may be inside the one that was refused.
        """
        board = self._get_board()
        cuts = [check_cut(d["cut"]) for d in drawings]
        arts = self._compose(board, drawings)
        if any(map(is_cut, cuts)):
            footprints, *_, obstacles = self._read(board)
            printed = [art for art, _ in obstacles.cut_all(arts, drawings, cuts, [*remove, *(d["replace"] for d in drawings)])]
        else:
            footprints, printed = read_footprints(board), arts
        known = {fp.id.value: fp for fp in footprints}
        ids, refused = [None] * len(drawings), {}
        created, updated = {}, {}
        for i, (drawing, art, cut, left) in enumerate(zip(drawings, arts, cuts, printed)):
            if not art:
                refused[i] = "There is nothing to print. What you cut out needs a filled shape behind it."
                continue
            if not left:
                refused[i] = "Nothing is left of the drawing after cutting it. Move it, or turn off one of the cuts."
                continue
            footprint = label.build(left, check_items(drawing["items"]), drawing["origin"], drawing["back"], cut)
            current = known.get(drawing["replace"])
            if current is None:
                created[i] = footprint
            else:
                footprint.id.CopyFrom(current.id)
                footprint.locked = current.locked
                updated[i] = footprint
        gone = [uid for uid in remove if uid in known]
        if (refused and gone) or not (created or updated or gone):
            return {"ids": ids, "refused": refused}
        with commit(board, TITLE):
            if created:
                for i, footprint in zip(created, self._create(board, list(created.values()))):
                    ids[i] = footprint.id.value
            if updated:
                update_footprints(board, list(updated.values()))
            if gone:
                board.remove_items_by_id([KIID(value=uid) for uid in gone])
        ids = [updated[i].id.value if i in updated else uid for i, uid in enumerate(ids)]
        return {"ids": ids, "refused": refused}

    def select(self, label_ids: list[str]) -> None:
        """Leaves only those drawings selected in KiCad."""
        board = self._get_board()
        board.clear_selection()
        if label_ids:
            add_to_selection(board, [KIID(value=uid) for uid in label_ids])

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
    def _create(board, footprints: list[FootprintInstance]) -> list[FootprintInstance]:
        refused = "KiCad did not accept the drawing, so nothing was changed."
        created = [FootprintInstance() for _ in footprints]
        if not all(item.Unpack(fp) for item, fp in zip(create_items(board, footprints, refused), created)):
            raise RuntimeError(refused)
        return created


def _join(found: list[dict]) -> dict:
    """The checks of several drawings as one."""
    def join(values: list):
        if isinstance(values[0], list):
            return sorted({name for names in values for name in names})
        return "".join(values) if isinstance(values[0], str) else any(values)

    return {key: join([check[key] for check in found]) for key in found[0]} if found else {}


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
