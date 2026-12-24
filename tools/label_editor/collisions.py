"""What a label runs into on the board: pads, other silkscreen and the board's edge."""
from zlib import crc32

import shapely
from kipy.proto.board.board_types_pb2 import BoardText
from shapely.affinity import rotate, translate
from shapely.geometry import Polygon, box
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
# Room for the letters of a text, as a share of its size: the font is not measured.
LETTER_WIDTH, LINE_HEIGHT = 1.2, 1.6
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
        self._labels: dict[bool, list[Opening]] = {}
        self.has_edges = bool(edges)
        # None if the edges do not close.
        self.area = board_area(edges)

    def cut_all(self, arts: list[list], drawings: list[dict], cuts: list[dict], own: list[str]) -> list[tuple[list, bool]]:
        """
        As 'cut', for drawings that are placed together: each one gives way to those that do not, and then to the ones
        before it. 'own' has the ids they had on the board and of those that will be deleted.
        """
        result: list[tuple[list, bool]] = [([], False)] * len(arts)
        placed: dict[bool, list[Opening]] = {False: [], True: []}
        for i in sorted(range(len(arts)), key=lambda i: cuts[i]["drawings"]):
            origin, back = drawings[i]["origin"], drawings[i]["back"]
            result[i] = self.cut(arts[i], origin, back, cuts[i], own, placed[back])
            texts, gap = _text_places(drawings[i]["steps"]), _widest_gap(drawings[i]["steps"])
            placed[back] += [Opening("", translate(_solid(piece, texts, gap), *origin)) for piece in result[i][0]]
        return result

    def cut(self, art: list, origin: list[float], back: bool, cut: dict, own=(), beside=()) -> tuple[list, bool]:
        """
        The label cut as 'cut' says (see CUT in design.py), and whether something was taken out. Of the other labels,
        those in 'own' do not count, and 'beside' has the ones that are not on the board yet.
        """
        around = [
            *(self.openings[back] if cut["pads"] else []),
            *(self.component_silk(back) if cut["silk"] else []),
            *(self.loose_silk(back) if cut["loose"] else []),
        ]
        art, found = cut_around(art, around, origin, cut["clearance"])
        if cut["drawings"]:
            others = [*(o for o in self.label_silk(back) if o.reference not in own), *beside]
            # Only what is clearly closer: two that give way to each other would lose the rounding of their arcs each time.
            _, near = cut_around(art, others, origin, cut["clearance"] * (1 - SLACK_SHARE))
            art, _ = cut_around(art, near, origin, cut["clearance"])
            found = found + near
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
        left, _ = self.cut(printed, [0, 0], back, {**cut, "clearance": max(0, cut["clearance"] - slack)}, [uid])
        wanted = [translate(piece, *origin) for piece in self.cut(art, origin, back, cut, [uid])[0]]
        missing = shapely.difference(shapely.union_all(wanted), shapely.union_all(printed))
        is_closer = shapely.area(printed).sum() - shapely.area(left).sum() > SMALLEST_MM2
        return _mark([*left, *wanted]) if is_closer or missing.buffer(-slack).area > SMALLEST_MM2 else ""

    def component_silk(self, back: bool) -> list[Opening]:
        return self._silk_of(SILK, back)

    def loose_silk(self, back: bool) -> list[Opening]:
        """What was drawn on the board and not inside a component."""
        return self._silk_of(LOOSE, back)

    def label_silk(self, back: bool) -> list[Opening]:
        """The other drawings of this tool, by their id. The inside of their letters counts too, to be able to read them."""
        if back not in self._labels:
            tree, owners = self._side(back)
            inside = {}
            for fp in self._footprints:
                if own := label.read(fp):
                    x, y = own["anchor"]
                    places = [translate(place, -x, -y) for place in _text_places(own["items"])]
                    places = [translate(rotate(place, -own["angle"], origin=(0, 0)), own["x"], own["y"]) for place in places]
                    inside[fp.id.value] = places, _widest_gap(own["items"])
            self._labels[back] = [
                Opening(uid, areas_only(shapely.union_all([_solid(part, *inside[uid]) for part in shapely.get_parts(shape)])))
                for (kind, uid, _), shape in zip(owners, tree.geometries) if kind == LABEL
            ]
        return self._labels[back]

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


def _text_places(parts: list[dict]) -> list[BaseGeometry]:
    """Where the letters of these items or steps can be."""
    places = []
    for part in parts:
        if part["kind"] == "text":
            lines = part["text"].split("\n")
            width, height = LETTER_WIDTH * part["size"] * max(map(len, lines)), LINE_HEIGHT * part["size"] * len(lines)
            place = rotate(box(-width / 2, -height / 2, width / 2, height / 2), -part["angle"], origin=(0, 0))
            places.append(translate(place, part["x"], part["y"]))
    return places


def _widest_gap(parts: list[dict]) -> float:
    """Between the lines of the hatches of these items or steps."""
    items = [(p.get("hatch") or {"gap": 2 * p["stroke"]})["gap"] for p in parts if p.get("fill") == "hatch"]
    return max([*items, *(p["gap"] for p in parts if p["kind"] == "hatch")], default=0)


def _solid(piece: Polygon, texts: list[BaseGeometry], gap: float) -> Polygon:
    """Without the holes of its letters and its hatch. The others stay: a frame, or a cut around something."""
    def is_open(hole: Polygon) -> bool:
        return not any(place.contains(hole) for place in texts) and not (gap and hole.buffer(-gap / 2 - SLACK_MM).is_empty)

    return Polygon(piece.exterior, [ring for ring in piece.interiors if is_open(Polygon(ring))])


def _ink(item, drawn) -> BaseGeometry | None:
    return letters_area(drawn) if isinstance(item, BoardText) else copper_geometry(item.shape)


def _mark(shapes: list) -> str:
    merged = shapely.normalize(shapely.set_precision(shapely.union_all(shapes), 0.01))
    return format(crc32(merged.wkb), "x")


def _areas(shape: BaseGeometry) -> BaseGeometry:
    return shapely.union_all([g for g in shapely.get_parts(shape) if g.area])
