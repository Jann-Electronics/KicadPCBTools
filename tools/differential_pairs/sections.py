"""The pairs that are already routed, in sections: what goes from the pads of one end to those of the next. In mm."""
from collections import defaultdict
from dataclasses import dataclass, field, replace
from hashlib import md5
from math import dist, hypot

from shapely import STRtree
from shapely.geometry import LineString, Point

from pcb.geometry import nm_to_mm
from pcb.scene import track_line
from pcb.snapshot import BoardSnapshot

from .connection import TOUCHING_MM, Net, Place, name_places, nets_of_pairs, places_of
from .surroundings import disc, in_mm

# Ends of N and P this close, or closer than half of the way, can be of the same section.
CLOSE_MM = 3
# Tracks count as parallel up to this sine.
PARALLEL = 0.02
SHORTEST_MM = 0.02
# How many tracks before a via the way can already graze it.
NEAR = 3
# Up to this length, N and P can go on their own because together would be a detour.
SHORT_MM = 15
# How far a ground via can be from those of the pair to be one of theirs.
BESIDE_MM = 1

BRANCHES = "Its tracks branch"
OTHER_ENDS = "N and P do not go between the same ends"
OTHER_LAYERS = "N and P do not change layer together"
NOT_TOGETHER = "N and P do not go side by side"
MEETING = "Several tracks meet at these vias"


@dataclass
class Leg:
    layer: int
    width: float
    gap: float | None  # None if N and P are never side by side in it.
    paths: list  # Of N and P.
    corners: list  # Of the line in the middle.
    first: list  # Where they start and stop being side by side, in the middle.
    last: list


@dataclass
class Route:
    """What is needed to draw it again."""
    legs: list[Leg]
    vias: list  # The points of N and P.
    via: float
    drill: float
    is_curved: bool = False
    is_uneven: bool = False  # Several widths or gaps on a layer.


@dataclass
class Section:
    nets: tuple[str, str]
    items: list[str]
    tracks: list[dict] = field(default_factory=list)  # 'net' is 0 for N and 1 for P.
    vias: list[dict] = field(default_factory=list)
    lengths: list[float] = field(default_factory=lambda: [0, 0])
    ends: list[str] = field(default_factory=list)  # The keys of N and P at each end, joined. The second is empty if it is loose.
    tip: str = ""  # The place that its loose end is.
    label: str = ""
    route: Route | None = None
    reason: str = ""  # Why it can only be deleted.
    locked: bool = False
    grounds: int = 0  # Ground vias beside its own.
    id: str = ""  # Another one as soon as something changes in KiCad.


@dataclass
class _Run:
    """What a chain has on one layer."""
    layer: int
    path: list = field(default_factory=list)
    straight: list = field(default_factory=list)
    widths: dict = field(default_factory=lambda: defaultdict(float))
    is_curved: bool = False

    def add(self, line: list, width: float, is_arc: bool) -> None:
        self.path += line[1:] if self.path else line
        self.widths[width] += LineString(line).length
        self.is_curved |= is_arc
        if not is_arc:
            self.straight.append((line[0], line[-1]))

    def turned(self) -> "_Run":
        return replace(self, path=self.path[::-1], straight=[(b, a) for a, b in self.straight[::-1]])

    @property
    def width(self) -> float:
        return max(self.widths, key=self.widths.get)


@dataclass
class _Chain:
    """The tracks of a net from one end to the next, without branches. 'end' is None if it is loose."""
    start: int
    end: int | None
    runs: list[_Run]
    tracks: list[int]
    vias: list[int]  # As hubs. If it ends in vias, they are the last ones.
    tip: str = ""

    def turned(self) -> "_Chain":
        return replace(self, start=self.end, end=self.start, runs=[run.turned() for run in self.runs[::-1]], vias=self.vias[::-1])

    @property
    def length(self) -> float:
        return sum(LineString(run.path).length for run in self.runs)


class _Tracks:
    """The tracks of a net by where they meet. A hub is a pad or a via, numbered as in the net."""

    def __init__(self, net: Net):
        self.net = net
        self.pads, self.hubs = len(net.pads), len(net.pads) + len(net.vias)
        self.lines = [[(nm_to_mm(x), nm_to_mm(y)) for x, y in track_line(track).coords] for track in net.tracks]
        self.hub = [[self._hub_at(line[side], track.layer) for side in (0, -1)] for line, track in zip(self.lines, net.tracks)]
        self.exits: dict[int, list[tuple[int, int]]] = defaultdict(list)
        self.inner: dict[int, list[int]] = defaultdict(list)
        for i, (a, b) in enumerate(self.hub):
            if a is not None and a == b:
                self.inner[a].append(i)
                continue
            for side, hub in enumerate((a, b)):
                if hub is not None:
                    self.exits[hub].append((i, side))
        self.inside = {i for tracks in self.inner.values() for i in tracks}
        self.in_pad = {i for i in range(self.pads, self.hubs) if any(j < self.pads for j in net.touching(net.shapes[i], net.everywhere))}
        self.branched = self._find_branches()

    def _hub_at(self, point, layer: int) -> int | None:
        return min((i for i in self.net.touching(Point(point), frozenset({layer})) if i < self.hubs), default=None)

    def is_end(self, hub: int) -> bool:
        """Pads, and the vias where a route does not simply go through."""
        exits = self.exits[hub]
        layers = {self.net.tracks[i].layer for i, _ in exits}
        return hub < self.pads or hub in self.in_pad or len(exits) > 2 or (len(exits) == 2 and len(layers) == 1)

    def _find_branches(self) -> set[int]:
        found = set()
        lines = [LineString(line) for line in self.lines]
        if not lines:
            return found
        for i, j in self.net.tree.query(lines, predicate="intersects").T.tolist():
            line, layer = lines[i], self.net.tracks[i].layer
            if j < self.hubs:
                if j not in self.hub[i] and layer in self.net.layers[j] and not self._leads_to(i, j):
                    found.add(i)
                continue
            j -= self.hubs
            if j > i and layer == self.net.tracks[j].layer and line.dwithin(lines[j], TOUCHING_MM):
                shared = [a for a in (self.lines[i][0], self.lines[i][-1]) for b in (self.lines[j][0], self.lines[j][-1]) if dist(a, b) <= TOUCHING_MM]
                common = {*self.hub[i]} & {*self.hub[j]} - {None}
                over = line.intersection(lines[j])
                if common and all(over.difference(self.net.shapes[hub].buffer(TOUCHING_MM)).is_empty for hub in common):
                    continue
                if not shared or over.length > TOUCHING_MM:
                    found |= {i, j}
        return found

    def _leads_to(self, i: int, hub: int) -> bool:
        """Whether the next tracks end there: grazing it on the way is not a branch."""
        used, pending = {i}, [i]
        for _ in range(NEAR):
            tips = [(self.lines[one][side], self.net.tracks[one].layer) for one in pending for side in (0, -1)]
            pending = [other for point, layer in tips for other, _ in self._tips_at(point, layer, used)]
            if any(hub in self.hub[other] for other in pending):
                return True
            used.update(pending)
        return False

    def _tips_at(self, point, layer: int, but: set[int]) -> list[tuple[int, int]]:
        near = (i - self.hubs for i in self.net.touching(Point(point), frozenset({layer})) if i >= self.hubs)
        return [(i, side) for i in near if i not in but for side in (0, 1) if dist(self.lines[i][-side], point) <= TOUCHING_MM]

    def _go_in(self, hub: int, point, layer: int) -> list[tuple[int, int]]:
        """The tracks that go on inside a pad or via from its edge."""
        found, used = [], set()
        while True:
            tips = [tip for tip in self._tips_at(point, layer, used) if tip[0] in self.inner[hub]]
            if not tips:
                return found
            found.append(tips[0])
            used.add(tips[0][0])
            point = self.lines[tips[0][0]][-(1 - tips[0][1])]

    def chains(self) -> list[_Chain]:
        found, known = [], set()
        for hub, exits in list(self.exits.items()):
            for tip in exits if self.is_end(hub) else ():
                chain = self._walk(hub, tip) if tip[0] not in known else None
                if chain:
                    known |= set(chain.tracks) - self.inside
                    found.append(chain)
        return found

    def _walk(self, start: int, tip: tuple[int, int]) -> _Chain | None:
        run = _Run(self.net.tracks[tip[0]].layer)
        chain = _Chain(start, None, [run], [], [])

        def add(i: int, side: int) -> None:
            track = self.net.tracks[i]
            run.add(self.lines[i][::-1] if side else self.lines[i], nm_to_mm(track.width), track.mid is not None)
            chain.tracks.append(i)

        def come_out(hub: int, i: int, side: int) -> None:
            for inside, end in reversed(self._go_in(hub, self.lines[i][-side], run.layer)):
                add(inside, 1 - end)

        come_out(start, *tip)
        while True:
            i, side = tip
            if i in self.branched or i in chain.tracks:
                return None
            add(i, side)
            point, hub = self.lines[i][-(1 - side)], self.hub[i][1 - side]
            if hub is None:
                tips = self._tips_at(point, run.layer, {i})
                # KiCad can leave tracks of almost no length where two others meet.
                specks = {other for other, _ in tips if dist(self.lines[other][0], self.lines[other][-1]) <= TOUCHING_MM}
                chain.tracks += specks
                tips = [tip for tip in tips if tip[0] not in specks]
                if not tips and len(self.net.touching(Point(point), frozenset({run.layer}))) == 1 + len(specks):
                    chain.tip = f"{self.net.tracks[i].id}@{1 - side}"
                    return chain
                if len(tips) != 1:
                    return None
                tip = tips[0]
                continue
            for inside in self._go_in(hub, point, run.layer):
                add(*inside)
            if self.is_end(hub):
                chain.end = hub
                return chain if hub != start else None
            chain.vias.append(hub)
            others = [other for other in self.exits[hub] if other != (i, 1 - side)]
            if not others:
                chain.tip = self.id_of(hub)
                return chain
            tip = others[0]
            run = _Run(self.net.tracks[tip[0]].layer)
            chain.runs.append(run)
            come_out(hub, *tip)

    def id_of(self, hub: int) -> str:
        return self.net.pads[hub].id if hub < self.pads else self.net.vias[hub - self.pads].id

    def point_of(self, hub: int) -> tuple[float, float]:
        item = self.net.pads[hub] if hub < self.pads else self.net.vias[hub - self.pads]
        return nm_to_mm(item.position[0]), nm_to_mm(item.position[1])

    def end_of(self, chain: _Chain) -> tuple[float, float]:
        return chain.runs[-1].path[-1] if chain.end is None else self.point_of(chain.end)

    def rest(self, used: set[int], used_vias: set[int]) -> list[tuple[set[int], set[int], set[int]]]:
        """What is left once some tracks and vias are taken, by what is together: tracks, vias and the pads they reach."""
        items = {self.hubs + i for i in range(len(self.lines)) if i not in used}
        items |= {i for i in range(self.pads, self.hubs) if i not in used_vias and i not in self.in_pad}
        found = []
        while items:
            pending, together, pads = [items.pop()], set(), set()
            while pending:
                i = pending.pop()
                together.add(i)
                near = set(self.net.touching(self.net.shapes[i], self.net.layers[i]))
                pads |= {j for j in near if j < self.pads or j in self.in_pad}
                pending += near & items
                items -= near
            found.append(({i - self.hubs for i in together if i >= self.hubs}, {i for i in together if i < self.hubs}, pads))
        return found


def find_sections(snapshot: BoardSnapshot) -> list[Section]:
    # KiCad does not promise an order, and the ids of the sections would change with it.
    snapshot = replace(snapshot, **{of: sorted(getattr(snapshot, of), key=lambda item: item.id) for of in ("tracks", "vias")})
    grounds = STRtree([disc(via.position, via.diameter / 2) for via in snapshot.vias if "GND" in via.net.rsplit("/", 1)[-1].upper()])
    found = []
    for names in nets_of_pairs(snapshot):
        nets = [Net(snapshot, name) for name in names]
        if any(net.tracks or net.vias for net in nets):
            found += _sections_of(names, nets, grounds)
    return found


def couples_of(sections: list[Section]) -> dict[tuple[str, str], set[tuple[str, str]]]:
    """The keys of N and P that go together at the ends of the sections, by pair."""
    found = defaultdict(set)
    for section in sections:
        found[section.nets] |= {tuple(key.split(",")) for key in section.ends if key}
    return found


def without(snapshot: BoardSnapshot, items: set[str]) -> BoardSnapshot:
    if not items:
        return snapshot
    return replace(snapshot, tracks=[t for t in snapshot.tracks if t.id not in items], vias=[v for v in snapshot.vias if v.id not in items])


def _sections_of(names: tuple[str, str], nets: list[Net], grounds: STRtree) -> list[Section]:
    sides = [_Tracks(net) for net in nets]
    ends = [net.candidates() for net in nets]
    pairs = _paired(sides, {(place.n.key, place.p.key) for place in places_of(*ends)})
    found, taken = [], [set(), set()]
    for couple in pairs:
        # What two of them share inside a pad goes with the first one.
        found.append(_section(names, sides, [set(chain.tracks) - used for chain, used in zip(couple, taken)], [set(chain.vias) for chain in couple], couple))
        for chain, used in zip(couple, taken):
            used |= set(chain.tracks)
    places = places_of(*ends, couples_of(found)[names])
    name_places(places)

    rests = [side.rest({i for pair in pairs for i in pair[net].tracks}, {i for pair in pairs for i in pair[net].vias}) for net, side in enumerate(sides)]
    for group in _grouped(sides, rests, places):
        tracks, vias = ([set().union(*(part[of] for part in parts)) for parts in group] for of in (0, 1))
        section = _section(names, sides, tracks, vias)
        # Vias that only the zones reach are not part of a route.
        if not section.tracks and not any(side.exits[via] for side, some in zip(sides, vias) for via in some):
            continue
        is_branched = any(side.branched & some for side, some in zip(sides, tracks)) or not all(any(parts) for parts in tracks)
        section.reason = MEETING if not section.tracks else BRANCHES if is_branched and all(tracks) else OTHER_ENDS
        reached = {side.id_of(pad) for side, parts in zip(sides, group) for part in parts for pad in part[2]} | set(section.items)
        section.label = " and ".join(dict.fromkeys(place.label for place in places if {place.n.key, place.p.key} & reached)) or "loose tracks"
        found.append(section)
    labels = {f"{place.n.key},{place.p.key}": place.label for place in places}
    for section in found:
        if section.ends:
            start, end = section.ends
            # The nearest pads first, like what is left to route.
            start, end = sorted((start, end), key=list(labels).index) if end else (start, end)
            section.label = f"{labels[start]} to {labels[end]}" if end else f"{labels[start]}, half way"
        section.grounds = len({int(i) for via in section.vias
                               for i in grounds.query(Point(via["at"]), predicate="dwithin", distance=via["diameter"] / 2 + BESIDE_MM)})
    return found


def _paired(sides: list[_Tracks], known: set[tuple[str, str]]) -> list[tuple[_Chain, _Chain]]:
    """Each chain of N with the one of P between the same ends."""
    options = []
    for n in sides[0].chains():
        for other in sides[1].chains():
            for p in (other, other.turned() if other.end is not None else None):
                if p is None or (n.end is None) != (p.end is None):
                    continue
                aparts = [dist(sides[0].point_of(n.start), sides[1].point_of(p.start)), dist(sides[0].end_of(n), sides[1].end_of(p))]
                keys = [(sides[0].id_of(n.start), sides[1].id_of(p.start)), n.end is not None and (sides[0].id_of(n.end), sides[1].id_of(p.end))]
                most = max(CLOSE_MM, min(n.length, p.length) / 2)
                if all(apart <= most or key in known for apart, key in zip(aparts, keys)):
                    options.append((sum(aparts), len(options), n, p))
    found, used = [], [set(), set()]
    for _, _, *couple in sorted(options, key=lambda option: option[:2]):
        own = [set(chain.tracks) - side.inside for chain, side in zip(couple, sides)]
        if not any(taken & tracks for taken, tracks in zip(used, own)):
            for taken, tracks in zip(used, own):
                taken |= tracks
            found.append(tuple(couple))
    return found


def _grouped(sides: list[_Tracks], rests: list, places: list[Place]) -> list[tuple[list, list]]:
    """What is left of N with what is left of P at the same places."""
    parts = [(net, part) for net, rest in enumerate(rests) for part in rest]
    owner = {}
    for at, (net, (_, vias, pads)) in enumerate(parts):
        for hub in vias | pads:
            owner.setdefault(sides[net].id_of(hub), []).append(at)
    group = list(range(len(parts)))
    for place in places:
        together = {group[at] for key in (place.n.key, place.p.key) for at in owner.get(key, ())} if place.p.key in owner and place.n.key in owner else set()
        if together:
            group = [min(together) if one in together else one for one in group]
    found = defaultdict(lambda: ([], []))
    for at, (net, part) in enumerate(parts):
        found[group[at]][net].append(part)
    return list(found.values())


def _section(names, sides: list[_Tracks], tracks: list[set[int]], vias: list[set[int]], chains: tuple[_Chain, _Chain] | None = None) -> Section:
    section, prints = Section(names, []), []
    for net, side in enumerate(sides):
        for i in sorted(tracks[net]):
            track = side.net.tracks[i]
            line = side.lines[i]
            section.items.append(track.id)
            section.tracks.append({"net": net, "layer": track.layer, "width": nm_to_mm(track.width), "path": _rounded(line)})
            section.lengths[net] += LineString(line).length
            section.locked |= track.locked
            prints.append(repr((track.id, track.start, track.mid, track.end, track.width, track.layer)))
        for i in sorted(vias[net]):
            via = side.net.vias[i - side.pads]
            section.items.append(via.id)
            section.vias.append({"net": net, "at": side.point_of(i), "diameter": nm_to_mm(via.diameter), "drill": nm_to_mm(via.drill)})
            section.locked |= via.locked
            prints.append(repr((via.id, via.position, via.diameter, via.drill)))
    if chains:
        n, p = chains
        section.ends = [f"{sides[0].id_of(n.start)},{sides[1].id_of(p.start)}",
                        f"{sides[0].id_of(n.end)},{sides[1].id_of(p.end)}" if n.end is not None else ""]
        section.tip = "" if n.end is not None else f"{n.tip},{p.tip}"
        section.route, section.reason = _route(sides, n, p)
    section.id = md5("\n".join([*sorted(prints), *section.ends]).encode(), usedforsecurity=False).hexdigest()
    return section


def _route(sides: list[_Tracks], n: _Chain, p: _Chain) -> tuple[Route | None, str]:
    if [run.layer for run in n.runs] != [run.layer for run in p.runs] or len(n.vias) != len(p.vias):
        return None, OTHER_LAYERS
    legs = [_leg(*runs) for runs in zip(n.runs, p.runs)]
    ends = [dist(sides[0].point_of(n.start), sides[1].point_of(p.start)), dist(sides[0].end_of(n), sides[1].end_of(p))]
    if all(leg.gap is None for leg in legs) and min(n.length, p.length) > max(SHORT_MM, 3 * max(ends)):
        return None, NOT_TOGETHER
    vias = [[sides[net].net.vias[hub - sides[net].pads] for net, hub in enumerate(couple)] for couple in zip(n.vias, p.vias)]
    sizes = {(nm_to_mm(via.diameter), nm_to_mm(via.drill)) for couple in vias for via in couple}
    via, drill = max(sizes, default=(0, 0))
    route = Route(legs, [_rounded(sides[net].point_of(hub) for net, hub in enumerate(couple)) for couple in zip(n.vias, p.vias)], via, drill)
    route.is_curved = any(run.is_curved for run in (*n.runs, *p.runs))
    by_layer = defaultdict(set)
    for leg in legs:
        by_layer[leg.layer].add((leg.width, leg.gap))
    route.is_uneven = len(sizes) > 1 or any(len(run.widths) > 1 for run in (*n.runs, *p.runs)) or any(map(lambda same: len(same) > 1, by_layer.values()))
    return route, ""


def _leg(n: _Run, p: _Run) -> Leg:
    pieces, pitch = _middle(n.straight, p.straight)
    width = n.width
    paths = [_rounded(n.path), _rounded(p.path)]
    if not pieces:
        # The middle of both halves is as good a point as any.
        a, b = (LineString(path).interpolate(0.5, normalized=True) for path in paths)
        at = [round((a.x + b.x) / 2, 4), round((a.y + b.y) / 2, 4)]
        return Leg(n.layer, width, None, paths, [], at, at)
    corners = []
    for (a, b), (c, d) in zip(pieces, pieces[1:]):
        corners += _corner(a, b, c, d, pitch)
    return Leg(n.layer, width, round(pitch - width, 4), paths, _rounded(corners), *_rounded((pieces[0][0], pieces[-1][1])))


def _middle(n: list, p: list) -> tuple[list, float]:
    """The straight pieces in the middle of both tracks while they are side by side, and how far apart they are."""
    found = []
    for a, b in n:
        size = dist(a, b)
        if size < SHORTEST_MM:
            continue
        ux, uy = (b[0] - a[0]) / size, (b[1] - a[1]) / size
        for c, d in p:
            other = dist(c, d)
            if other < SHORTEST_MM or (ux * (d[0] - c[0]) + uy * (d[1] - c[1])) <= 0 or abs(ux * (d[1] - c[1]) - uy * (d[0] - c[0])) > PARALLEL * other:
                continue
            apart = ux * ((c[1] + d[1]) / 2 - a[1]) - uy * ((c[0] + d[0]) / 2 - a[0])
            start, end = (max(0, min(size, ux * (x - a[0]) + uy * (y - a[1]))) for x, y in (c, d))
            if end - start > SHORTEST_MM and abs(apart) > SHORTEST_MM:
                shift = -uy * apart / 2, ux * apart / 2
                found.append((abs(apart), [(a[0] + ux * at + shift[0], a[1] + uy * at + shift[1]) for at in (start, end)], end - start))
    if not found:
        return [], 0
    together = {apart: sum(length for other, _, length in found if abs(other - apart) < 0.01) for apart, *_ in found}
    # The tracks also go parallel straight out of the pads, farther apart.
    pitch = min(apart for apart, length in together.items() if length >= max(together.values()) / 4)
    return [piece for apart, piece, _ in found if abs(apart - pitch) < 0.05 * pitch], pitch


def _corner(a, b, c, d, pitch: float) -> list:
    """Where a piece turns into the next one. Nothing if it goes straight on."""
    (ux, uy), (vx, vy) = (((q[0] - p[0]) / dist(p, q), (q[1] - p[1]) / dist(p, q)) for p, q in ((a, b), (c, d)))
    cross = ux * vy - uy * vx
    if abs(cross) < PARALLEL:
        off = abs(ux * (c[1] - a[1]) - uy * (c[0] - a[0]))
        return [] if off < 0.01 and ux * vx + uy * vy > 0 else [b, c]
    along = ((c[0] - a[0]) * vy - (c[1] - a[1]) * vx) / cross
    at = a[0] + ux * along, a[1] + uy * along
    return [at] if hypot(at[0] - b[0], at[1] - b[1]) + hypot(at[0] - c[0], at[1] - c[1]) <= 3 * (dist(b, c) + pitch) else [b, c]


def _rounded(points) -> list:
    return [[round(x, 4), round(y, 4)] for x, y in points]
