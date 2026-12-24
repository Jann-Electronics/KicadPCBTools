"""What a label runs into on the board: pads, other silkscreen and the board's edge."""
from zlib import crc32

import shapely
from kipy.proto.board.board_types_pb2 import BoardText
from shapely.affinity import translate
from shapely.geometry.base import BaseGeometry

from pcb.board_reader import copper_geometry
from pcb.geometry import areas_only, board_area
from pcb.silkscreen import BACK, FRONT

from . import label
from .artwork import printable
from .exposed import Opening, cut_around, seen
from .lettering import letters_area, svg_path

# Below this, two things only touch.
SMALLEST_MM2 = 0.01
# The DRC of KiCad warns about any overlap of two drawings.
SMALLEST_LABEL_MM2 = 1e-5
# What a cut can differ from the same one made again: a fixed part, and one that grows with the space of its arcs.
SLACK_MM, SLACK_SHARE = 0.02, 0.01
PADS, BARE, SILK, LABEL, LOOSE = "pads", "bare", "silk", "label", "loose"


class Obstacles:
    """A reading of the board. Each side is prepared the first time it is checked."""

    def __init__(self, footprints: list, silk: list[list], loose: list, edges: list, openings: dict[bool, list]):
        """'silk' and 'loose' come from silkscreen.draw_items, in nm. 'openings' has those of the back in True."""
        self.openings = openings
        self._footprints = footprints
        self._silk = silk
        self._loose = loose
        self._sides: dict[bool, tuple] = {}
        self.has_edges = bool(edges)
        # None if the edges do not close.
        self.area = board_area(edges)

    def cut(self, art: list, origin: list[float], back: bool, cut: dict) -> tuple[list, bool]:
        """The label cut as 'cut' says (see CUT in design.py), and whether something was taken out."""
        around = [
            *(self.openings[back] if cut["pads"] else []),
            *(self.component_silk(back) if cut["silk"] else []),
            *(self.loose_silk(back) if cut["loose"] else []),
        ]
        art, found = cut_around(art, around, origin, cut["clearance"])
        if not cut["edge"] or self.area is None or not art:
            return art, bool(found)
        inside = shapely.intersection(art, translate(seen(self.area, back).buffer(-cut["clearance"]), -origin[0], -origin[1]))
        if shapely.area(art).sum() - shapely.area(inside).sum() < SMALLEST_MM2:
            return art, bool(found)
        return printable(inside), True

    def outdated_mark(self, art: list, origin: list[float], back: bool, cut: dict, uid: str) -> str:
        """
        '' if what is printed of that label is cut as it would be now. If something came closer or left a hole, a mark
        that changes with the cut it would have.
        'art' is the whole label, or empty if its letters cannot be drawn again here: then a hole is not looked for.
        """
        tree, owners = self._side(back)
        printed = [shape for (kind, own, _), shape in zip(owners, tree.geometries) if kind == LABEL and own == uid]
        if not printed:
            return ""
        slack = SLACK_MM + SLACK_SHARE * cut["clearance"]
        left, _ = self.cut(printed, [0, 0], back, {**cut, "clearance": max(0, cut["clearance"] - slack)})
        wanted = [translate(piece, *origin) for piece in self.cut(art, origin, back, cut)[0]]
        missing = shapely.difference(shapely.union_all(wanted), shapely.union_all(printed))
        is_closer = shapely.area(printed).sum() - shapely.area(left).sum() > SMALLEST_MM2
        return _mark([*left, *wanted]) if is_closer or missing.buffer(-slack).area > SMALLEST_MM2 else ""

    def component_silk(self, back: bool) -> list[Opening]:
        return self._silk_of(SILK, back)

    def loose_silk(self, back: bool) -> list[Opening]:
        """What was drawn on the board and not inside a component."""
        return self._silk_of(LOOSE, back)

    def _silk_of(self, wanted: str, back: bool) -> list[Opening]:
        tree, owners = self._side(back)
        return [Opening(name, shape) for (kind, _, name), shape in zip(owners, tree.geometries) if kind == wanted]

    def _side(self, back: bool) -> tuple:
        if back not in self._sides:
            self._sides[back] = self._read_side(back)
        return self._sides[back]

    def check(self, art: list, origin: list[float], back: bool, own: list[str]) -> dict:
        """'art' as compose gives it. 'own' has the ids of the labels being edited."""
        tree, owners = self._side(back)
        ink = [translate(piece, *origin) for piece in art]
        found: dict[tuple, list] = {}
        for piece, i in tree.query(ink, predicate="intersects").T if ink else ():
            kind, uid, reference = owners[i]
            if uid not in own:
                found.setdefault((kind, uid, reference), []).append(ink[piece].intersection(tree.geometries[i]))
        hits = {key: shapely.union_all(parts) for key, parts in found.items()}
        hits = {key: hit for key, hit in hits.items() if hit.area > (SMALLEST_LABEL_MM2 if key[0] == LABEL else SMALLEST_MM2)}
        area = None if self.area is None else seen(self.area, back)
        outside = shapely.union_all(shapely.difference(ink, area)) if area is not None and ink else shapely.Polygon()
        is_outside = outside.area > SMALLEST_MM2
        marks = shapely.union_all([*hits.values(), *([outside] if is_outside else [])])
        kinds = {kind for kind, *_ in hits}
        return {
            "pads": sorted(reference for kind, _, reference in hits if kind == PADS),
            "bare": BARE in kinds,
            "silk": sorted(reference for kind, _, reference in hits if kind == SILK),
            "label": sorted(uid for kind, uid, _ in hits if kind == LABEL),
            "loose": LOOSE in kinds,
            "outside": is_outside,
            "openEdge": self.has_edges and self.area is None,
            "mark": svg_path(_areas(marks)),
        }

    def overlaps(self) -> list[list[str]]:
        """The ids of each two labels that print one over the other, and a mark that changes with what they share."""
        found: dict[tuple, list] = {}
        for back in (False, True):
            tree, owners = self._side(back)
            mine = [i for i, (kind, *_) in enumerate(owners) if kind == LABEL]
            shapes = tree.geometries[mine]
            for i, other in tree.query(shapes, predicate="intersects").T:
                pair = owners[mine[i]][1], owners[other][1]
                if owners[other][0] == LABEL and pair[0] < pair[1]:
                    shared = shapes[i].intersection(tree.geometries[other])
                    if shared.area > SMALLEST_LABEL_MM2:
                        found.setdefault(pair, []).append(shared)
        return [[*pair, _mark(found[pair])] for pair in sorted(found)]

    def _read_side(self, back: bool) -> tuple:
        shapes, owners = [], []

        def add(owner: tuple, shape: BaseGeometry | None) -> None:
            # A border of width 0 comes as lines, and only what has area is printed.
            shape = None if shape is None else areas_only(shape)
            if shape is not None and not shape.is_empty:
                shapes.append(seen(shape, back))
                owners.append(owner)

        for opening in self.openings[back]:
            shapes.append(opening.shape)
            owners.append((BARE, "", "") if opening.reference is None else (PADS, "", opening.reference))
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


def _mark(shapes: list) -> str:
    merged = shapely.normalize(shapely.set_precision(shapely.union_all(shapes), 0.01))
    return format(crc32(merged.wkb), "x")


def _areas(shape: BaseGeometry) -> BaseGeometry:
    return shapely.union_all([g for g in shapely.get_parts(shape) if g.area])
