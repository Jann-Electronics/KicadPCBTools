"""What the tracks of a pair have to keep away from on one layer, in mm."""
from math import cos, pi

import numpy as np
import shapely
from shapely.geometry import LineString
from shapely.affinity import scale
from shapely.geometry import Point
from shapely.geometry.base import BaseGeometry

from kipy.util.board_layer import canonical_name

from pcb.custom_rules import CustomRules, Item
from pcb.geometry import nm_to_mm
from pcb.scene import track_line
from pcb.snapshot import BoardSnapshot

ROUND = 32  # Segments in a quarter of a circle.
# The areas without tracks ask for no clearance, but the DRC does not let a track touch their edge.
OFF_THE_EDGE_MM = 0.002
# KiCad rounds to 1 nm, and the obstacles are polygons.
TOLERANCE_MM = 4e-4


def in_mm(geometry: BaseGeometry) -> BaseGeometry:
    return scale(geometry, 1e-6, 1e-6, origin=(0, 0))


def disc(position, radius_nm: float) -> BaseGeometry:
    return rounded(Point(nm_to_mm(position[0]), nm_to_mm(position[1])), nm_to_mm(radius_nm))


def rounded(shape: BaseGeometry, radius: float) -> BaseGeometry:
    """The polygon goes around the curves, not inside: a shorter distance would break the clearance."""
    return shape.buffer(radius / cos(pi / 4 / ROUND), quad_segs=ROUND)


def net_clearance(snapshot: BoardSnapshot, *nets: str) -> int:
    """In nm, as the next one."""
    return max(snapshot.rules.min_clearance, *(snapshot.net_clearance.get(net, 0) for net in nets))


def pair_clearance(snapshot: BoardSnapshot, nets: tuple[str, str]) -> int:
    """Between N and P: KiCad takes the gap of the net class when it is below its clearance."""
    usual, gaps = net_clearance(snapshot, *nets), [snapshot.pair_gap.get(net, 0) for net in nets]
    return min(usual, max(snapshot.rules.min_clearance, *gaps)) if all(gaps) else usual


def _net_values(snapshot: BoardSnapshot, net: str) -> dict[str, tuple[str, ...]]:
    return {"NetName": (net,), "NetClass": tuple(snapshot.net_classes.get(net, ()))}


class Surroundings:
    """Each obstacle is grown by what it asks for beyond 'clearance', the one between N and P, so the same distance is enough for all of them."""

    def __init__(self, snapshot: BoardSnapshot, layer: int, nets: tuple[str, str], width: float,
                 custom: CustomRules | None = None):
        rules = snapshot.rules
        usual, self.clearance = nm_to_mm(net_clearance(snapshot, *nets)), nm_to_mm(pair_clearance(snapshot, nets))
        self._beyond = usual - self.clearance  # What the others ask for at least.
        self._nets = nets
        self._custom_holes = [nm_to_mm(max(rules.hole_clearance, custom.minimum("hole_clearance", Item({
            "Type": ("Via",), "Pad_Type": ("",), **_net_values(snapshot, net)}), Item({"Type": ("Track",)}), canonical_name(layer)) or 0
            if custom else 0)) for net in nets]
        # Each obstacle with the net of the pair it belongs to, or None, what it is, and its id.
        self._named: list[tuple[int | None, BaseGeometry, str, str]] = []
        self.removed: set[str] = set()  # The ids of what does not count anymore.
        name = canonical_name(layer)
        tracks = [Item({"Type": ("Track",), "Pad_Type": ("",), "Layer": (name,), **_net_values(snapshot, net)}) for net in nets]
        known: dict[tuple, float] = {}

        def hole_clearance(kind: str, net: str, pad_kind: str = "") -> float:
            key = kind, net, pad_kind
            if key not in known:
                item = Item({"Type": (kind,), "Pad_Type": (pad_kind,), **_net_values(snapshot, net)})
                asked = [custom.minimum("hole_clearance", item, track, name) or 0 for track in tracks] if custom else [0]
                known[key] = nm_to_mm(max(rules.hole_clearance, *asked))
            return known[key]

        def add(net: str | None, shape: BaseGeometry, clearance: float, label: str, uid: str = "") -> None:
            own = nets.index(net) if net in nets else None
            shape = self._grown(shape, clearance if own is not None else max(clearance, usual))
            self._named.append((own, shape, label, uid))

        def own_clearance(item) -> float:
            # One that is not that of its net class was set on the pad or its component.
            is_usual = item.net in nets and item.clearance == snapshot.net_clearance.get(item.net, 0)
            return 0 if is_usual else nm_to_mm(item.clearance)

        for pad in snapshot.pads:
            label = f"pad {pad.number} of {snapshot.references.get(pad.owner) or 'a component'}"
            if layer in pad.layers and not pad.copper.is_empty:
                add(pad.net, in_mm(pad.copper), own_clearance(pad), label)
            if pad.hole_radius:
                add(pad.net, disc(pad.position, pad.hole_radius), hole_clearance("Pad", pad.net, pad.kind),
                    f"the hole of {label}")
        for track in snapshot.tracks:
            if track.layer == layer:
                add(track.net, rounded(in_mm(track_line(track)), nm_to_mm(track.width) / 2), own_clearance(track),
                    f"a track of {track.net or 'no net'}", track.id)
        for via in snapshot.vias:
            label = f"a via of {via.net or 'no net'}"
            add(via.net, disc(via.position, via.diameter / 2), own_clearance(via), label, via.id)
            add(via.net, disc(via.position, via.drill / 2), hole_clearance("Via", via.net), label, via.id)
        for edge in snapshot.edges:
            add(None, rounded(in_mm(edge), 1e-4), nm_to_mm(rules.copper_edge_clearance), "the edge of the board")
        for graphic, on in zip(snapshot.copper_graphics, snapshot.graphic_layers):
            if on == layer:
                add(None, in_mm(graphic), 0, "a drawing or text in copper")
        self._forbidden = [in_mm(area) for area, layers in snapshot.track_keepouts if layer in layers]
        self.width = width
        self._tree: shapely.STRtree | None = None

    def _grown(self, shape: BaseGeometry, clearance: float) -> BaseGeometry:
        extra = clearance - self.clearance
        return rounded(shape, extra) if extra > 1e-9 else shape

    def _index(self) -> shapely.STRtree:
        if self._tree is None:
            self._named += [(None, area, "", "") for area in self._forbidden]
            self._tree = shapely.STRtree([shape for _, shape, *_ in self._named])
            self._owners = np.array([-1 if own is None else own for own, *_ in self._named], int)
            self._are_areas = np.array([not label for _, _, label, _ in self._named], bool)
            self._ids = np.array([uid for *_, uid in self._named], object)
        return self._tree

    def is_on_net(self, at, net: str) -> bool:
        """Whether that point is on copper of this net of the pair."""
        near = (self._named[int(i)] for i in self._index().query(Point(at), predicate="dwithin", distance=5 * TOLERANCE_MM))
        return any(own == self._nets.index(net) and uid not in self.removed for own, _, _, uid in near)

    def around_via(self, at: tuple[float, float], net: str, diameter: float, drill: float) -> list[str]:
        """What the copper and the hole of a new via of this net are too close to on this layer."""
        own, point = self._nets.index(net), Point(at)
        copper, hole = diameter / 2 + self.clearance - TOLERANCE_MM, drill / 2 + self._custom_holes[own] - TOLERANCE_MM
        near = (self._named[int(i)] for i in self._index().query(point, predicate="dwithin", distance=max(copper, hole)))
        # Those of other nets are already grown, and the distance to the hole does not need that.
        return [label for whose, shape, label, uid in near if label and whose != own and uid not in self.removed
                and (whose is not None or shape.dwithin(point, max(copper, hole - self._beyond)))]

    def clashes(self, paths, width: float | None = None) -> list[dict]:
        """What the paths of N and P are too close to: 'what' it is, and the 'parts' of the paths that are."""
        width = self.width if width is None else width
        lines = [LineString(path) for path in paths]
        needed = width / 2 + self.clearance - TOLERANCE_MM
        found: dict[str, list] = {}

        def note(what: str, line: LineString, shape: BaseGeometry, distance: float) -> None:
            if shape.dwithin(line, distance):
                close = line.intersection(shape.buffer(distance + TOLERANCE_MM))
                found.setdefault(what, []).extend(
                    [[round(c, 4) for c in at] for at in part.coords]
                    for part in shapely.get_parts(close) if not part.is_empty and part.geom_type == "LineString")

        for net, line in enumerate(lines):
            for i in self._index().query(line, predicate="dwithin", distance=needed):
                own, shape, label, uid = self._named[int(i)]
                if uid in self.removed:
                    continue
                if not label:
                    note("an area without tracks", line, shape, width / 2 + OFF_THE_EDGE_MM - TOLERANCE_MM)
                elif own != net:
                    note(label, line, shape, needed)
            note("the other track of the pair", line, lines[1 - net], width + self.clearance - TOLERANCE_MM)
            if not line.is_simple:
                found.setdefault("itself", []).append([list(at) for at in line.coords])
        return [{"what": what, "parts": parts} for what, parts in found.items()]

    def are_free(self, ways: list, width: float) -> list[bool]:
        """Whether each couple of paths, of N and P, keeps away from everything on the board. Much faster than 'clashes'."""
        if not ways:
            return []
        lines = np.array([LineString(path) for paths in ways for path in paths])
        tree, needed = self._index(), width / 2 + self.clearance - TOLERANCE_MM
        line, shape = tree.query(lines, predicate="dwithin", distance=needed)
        is_hit = self._owners[shape] != line % 2
        if self.removed:
            is_hit &= np.array([uid not in self.removed for uid in self._ids[shape]], bool)
        line, shape = line[is_hit], shape[is_hit]
        is_area = self._are_areas[shape]
        is_hit = ~is_area
        is_hit[is_area] = shapely.dwithin(lines[line[is_area]], tree.geometries[shape[is_area]], width / 2 + OFF_THE_EDGE_MM - TOLERANCE_MM)
        free = np.ones(len(ways), bool)
        free[line[is_hit] // 2] = False
        return free.tolist()

    def around(self, box: tuple[float, float, float, float]) -> tuple[BaseGeometry, BaseGeometry, BaseGeometry, BaseGeometry]:
        """What there is in the box: the areas without tracks, the copper of other nets, and that of each net of the pair."""
        area = shapely.box(*box)
        groups = [], [], [], []
        for i in self._index().query(area, predicate="intersects"):
            own, shape, label, uid = self._named[int(i)]
            if uid not in self.removed:
                groups[0 if not label else 1 if own is None else 2 + own].append(shape)
        shapes = [shapely.union_all(group) for group in groups]
        for shape in shapes:
            shapely.prepare(shape)
        return tuple(shapes)
