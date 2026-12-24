"""The pairs of the board: where each one has ends, what is not joined yet, and which ends to join."""
from collections import defaultdict
from dataclasses import dataclass, field
from itertools import combinations, product
from math import dist

import shapely
from shapely.geometry import Point

from host.errors import UserError
from pcb.geometry import nm_to_mm
from pcb.scene import track_line
from pcb.snapshot import BoardSnapshot
from tools.impedance_profiles.pairs import complement

from .router import End
from .surroundings import disc, in_mm, rounded

TOUCHING_MM = 1e-3
# With whole components selected there can be many pads; only the closest ones matter.
MAX_ENDS = 16
# In mm. Joining ends without a common layer needs vias, so any other option goes first.
NO_LAYER = 1e4


class Incomplete(UserError):
    """The selection does not say both ends of a pair."""


@dataclass
class Candidate:
    key: str  # The id of the item, with '@0' or '@1' for the tips of a track.
    end: End
    layers: frozenset[int]
    owner: str  # The component of a pad, or the id of the item.
    name: str = ""
    number: str = ""
    part: int = -1  # Those of a net with the same one are already joined.


@dataclass
class Place:
    """An end of N and one of P that go together."""
    n: Candidate
    p: Candidate
    label: str = ""

    @property
    def layers(self) -> frozenset[int]:
        return self.n.layers & self.p.layers

    @property
    def width(self) -> float:
        return dist(self.n.end.point, self.p.end.point)

    @property
    def middle(self) -> tuple[float, float]:
        (ax, ay), (bx, by) = self.n.end.point, self.p.end.point
        return (ax + bx) / 2, (ay + by) / 2


@dataclass
class Pair:
    nets: tuple[str, str]  # N and P.
    places: list[Place]
    missing: list[tuple[int, int]] = field(default_factory=list)  # Places to join, by index.
    alone: list[str] = field(default_factory=list)  # Nets that miss a track the other one has.


@dataclass
class Connection:
    nets: tuple[str, str]  # N and P.
    first: tuple[End, End]
    second: tuple[End, End]
    layers: list[int]  # Where all the ends are, front to back.
    keys: list[str]  # Of N and P at the first end, and then at the second.


class Net:
    """What there is of a net, and what of it is joined. Zones do not count."""

    def __init__(self, snapshot: BoardSnapshot, net: str):
        self.net = net
        self.references = snapshot.references
        self.everywhere = frozenset(snapshot.copper_layers)
        self.pads = [p for p in snapshot.pads if p.net == net and p.layers]
        self.vias = [v for v in snapshot.vias if v.net == net]
        self.tracks = [t for t in snapshot.tracks if t.net == net]
        lines = [in_mm(track_line(t)) for t in self.tracks]
        self.shapes = [in_mm(p.copper) for p in self.pads] + [disc(v.position, v.diameter / 2) for v in self.vias]
        self.shapes += [rounded(line, nm_to_mm(t.width) / 2) for line, t in zip(lines, self.tracks)]
        self.layers = [self.everywhere & frozenset(p.layers) for p in self.pads] + [self.everywhere] * len(self.vias)
        self.layers += [frozenset({t.layer}) for t in self.tracks]
        self.tree = shapely.STRtree(self.shapes)
        self._parts = self._join()

    def _join(self) -> list[int]:
        parts = [-1] * len(self.shapes)
        for start in range(len(parts)):
            pending = [start] if parts[start] < 0 else []
            while pending:
                i = pending.pop()
                if parts[i] < 0:
                    parts[i] = start
                    pending += [j for j in self.touching(self.shapes[i], self.layers[i]) if parts[j] < 0]
        return parts

    def touching(self, shape, layers) -> list[int]:
        near = self.tree.query(shape, predicate="dwithin", distance=TOUCHING_MM)
        return [int(i) for i in near if self.layers[i] & layers]

    def candidates(self, selected: set[str] | None = None) -> list[Candidate]:
        """Pads, vias and loose tips. With 'selected', only those of these ids."""
        def is_in(item) -> bool:
            return selected is None or item.id in selected

        found = [Candidate(p.id, End(_mm(p.position)), self.everywhere & frozenset(p.layers), p.owner,
                           self.references.get(p.owner, "") or "pads", p.number) for p in self.pads if is_in(p)]
        found += [Candidate(v.id, End(_mm(v.position)), self.everywhere, v.id, "vias") for v in self.vias if is_in(v)]
        for at, track in enumerate(self.tracks, len(self.pads) + len(self.vias)):
            if not is_in(track):
                continue
            line = track_line(track).coords
            for side, tip, inside in ((0, line[0], line[1]), (1, line[-1], line[-2])):
                if self.touching(Point(_mm(tip)), frozenset({track.layer})) == [at]:
                    size = dist(tip, inside) or 1
                    heading = (tip[0] - inside[0]) / size, (tip[1] - inside[1]) / size
                    found.append(Candidate(f"{track.id}@{side}", End(_mm(tip), heading), frozenset({track.layer}), track.id, "loose tracks"))
        for candidate in found:
            candidate.part = min((self._parts[i] for i in self.touching(Point(candidate.end.point), candidate.layers)), default=-1)
        return found


def nets_of_pairs(snapshot: BoardSnapshot) -> list[tuple[str, str]]:
    present = {p.net for p in snapshot.pads if p.net}
    return sorted({_ordered(net, complement(net)) for net in present if complement(net) in present})


def find_pairs(snapshot: BoardSnapshot, couples: dict[tuple[str, str], set[tuple[str, str]]] | None = None,
               only: set[tuple[str, str]] | None = None) -> list[Pair]:
    """The pairs with at least two places to join, those with something missing first. 'couples' has the keys that are known to go together."""
    found = []
    for nets in nets_of_pairs(snapshot) if only is None else sorted(only):
        known = (couples or {}).get(nets, set())
        places = places_of(*(Net(snapshot, net).candidates() for net in nets), known)
        if len(places) > 1 or (known and places):
            name_places(places)
            pair = Pair(nets, places)
            _find_missing(pair)
            found.append(pair)
    return sorted(found, key=lambda pair: not pair.missing)


def places_of(n_ends: list[Candidate], p_ends: list[Candidate], known: set[tuple[str, str]] = frozenset()) -> list[Place]:
    """Those known to go together, and then the closest ones, each one once. A routed pad can have a different partner in each section."""
    places, used = [], set()
    for place in sorted((Place(n, p) for n, p in product(n_ends, p_ends)), key=lambda place: ((place.n.key, place.p.key) not in known, place.width)):
        keys = place.n.key, place.p.key
        if keys in known or not used & {*keys}:
            used |= {*keys}
            places.append(place)
    return places


def name_places(places: list[Place]) -> None:
    by_label = defaultdict(list)
    for place in places:
        place.label = "/".join(sorted({place.n.name, place.p.name}))
        by_label[place.label].append(place)
    for same in by_label.values():
        if len(same) > 1:
            for count, place in enumerate(same, 1):
                numbers = [c.number for c in (place.n, place.p) if c.number]
                place.label += f" pads {' and '.join(numbers)}" if len(numbers) == 2 else f" {count}"


def _find_missing(pair: Pair) -> None:
    """The shortest set of joints that leaves each net in one part."""
    roots = [{}, {}]

    def root(net: int, part: int) -> int:
        while part in roots[net]:
            part = roots[net][part]
        return part

    def cost(option) -> float:
        a, b = (pair.places[i] for i in option)
        return dist(a.middle, b.middle) + (0 if a.layers & b.layers else NO_LAYER)

    for a, b in sorted(combinations(range(len(pair.places)), 2), key=cost):
        ends = [(root(net, one), root(net, other)) for net, (one, other) in enumerate(
            ((pair.places[a].n.part, pair.places[b].n.part), (pair.places[a].p.part, pair.places[b].p.part)))]
        if all(one != other for one, other in ends):
            pair.missing.append((a, b))
            for net, (one, other) in enumerate(ends):
                roots[net][one] = other
    for net, name in enumerate(pair.nets):
        if len({root(net, (place.n, place.p)[net].part) for place in pair.places}) > 1:
            pair.alone.append(name)


def connect(pairs: list[Pair], keys: list[str]) -> Connection:
    """Joins two places: the keys of N and P at each one."""
    ends = {c.key: (pair, c) for pair in pairs for place in pair.places for c in (place.n, place.p)}
    if len(keys) != 4 or any(key not in ends for key in keys):
        raise UserError("That end of the pair is no longer on the board. Choose another one.")
    n1, p1, n2, p2 = (ends[key][1] for key in keys)
    return _connection(ends[keys[0]][0].nets, Place(n1, p1), Place(n2, p2))


def pick(snapshot: BoardSnapshot, pairs: list[Pair], selected: set[str]) -> Connection:
    """What the selection asks to join. With less than both ends, the closest joint that is missing there."""
    try:
        return find_connection(snapshot, selected)
    except Incomplete as problem:
        def touched(place: Place) -> int:
            return sum(c.key.split("@")[0] in selected for c in (place.n, place.p))

        options = [(touched(pair.places[a]) + touched(pair.places[b]), pair, a, b) for pair in pairs for a, b in pair.missing]
        options = [option for option in options if option[0]]
        if not options:
            here = [pair for pair in pairs if any(map(touched, pair.places))]
            raise UserError("What is selected is already joined. Choose another part of the pair." if here else str(problem))
        if len({pair.nets for _, pair, *_ in options}) > 1:
            raise UserError("The selection has several pairs. Choose one in the list or on the board.")
        _, pair, a, b = max(options, key=lambda option: option[0])
        return _connection(pair.nets, pair.places[a], pair.places[b])


def find_connection(snapshot: BoardSnapshot, selected: set[str]) -> Connection:
    """'selected' has the ids of pads, vias and tracks, with both ends of a pair."""
    items = [i for i in (*snapshot.pads, *snapshot.vias, *snapshot.tracks) if i.id in selected]
    present = {item.net for item in items if item.net}
    pairs = sorted({_ordered(net, complement(net)) for net in present if complement(net) in present})
    if not pairs:
        raise Incomplete("The selection is not part of a differential pair. The nets of a pair end in + and -, or in P and N.")
    if len(pairs) > 1:
        raise UserError("The selection has several pairs. Choose one in the list or on the board.")
    ends = [Net(snapshot, net).candidates(selected) for net in pairs[0]]
    if min(map(len, ends)) < 2:
        raise Incomplete("The selection has only one end of the pair.")
    return _connection(pairs[0], *_couples(*ends))


def _connection(nets: tuple[str, str], first: Place, second: Place) -> Connection:
    joined = [net for net, a, b in zip(nets, (first.n, first.p), (second.n, second.p)) if a.part == b.part]
    if joined:
        raise UserError(f"{' and '.join(joined)} {'is' if len(joined) == 1 else 'are'} already routed between these ends. "
                        "Choose the pair in the list to change or delete it.")
    layers = first.layers & second.layers
    if not layers:
        raise UserError("The two ends are on different layers. Place a via in each net first, and choose the vias.")
    return Connection(nets, (first.n.end, first.p.end), (second.n.end, second.p.end), sorted(layers),
                      [first.n.key, first.p.key, second.n.key, second.p.key])


def _ordered(net: str, other: str) -> tuple[str, str]:
    at = next(i for i, (a, b) in enumerate(zip(net, other)) if a != b)
    return (net, other) if net[at] in "N-" else (other, net)


def _mm(position) -> tuple[float, float]:
    return nm_to_mm(position[0]), nm_to_mm(position[1])


def _couples(n_ends: list[Candidate], p_ends: list[Candidate]) -> tuple[Place, Place]:
    """Which N goes with which P at each end: the ones that are closest to each other."""
    couples = sorted((Place(n, p) for n, p in product(n_ends, p_ends)), key=lambda place: place.width)[:MAX_ENDS]
    several = len({c.owner for c in (*n_ends, *p_ends)}) > 1
    apart = [(a, b) for a, b in combinations(couples, 2) if a.n is not b.n and a.p is not b.p]
    options = [(a, b) for a, b in apart if several and not {a.n.owner, a.p.owner} & {b.n.owner, b.p.owner}]
    return min(options or apart, key=lambda pair: pair[0].width + pair[1].width + dist(pair[0].middle, pair[1].middle))
