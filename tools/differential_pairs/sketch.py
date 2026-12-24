"""Everything drawn by hand and not on the board yet: which way of each piece fits best, and what it is too close to. In mm."""
from dataclasses import dataclass, field, replace
from math import cos, dist, pi, sin

import shapely
from shapely.geometry import LineString, Point

from pcb.custom_rules import CustomRules
from pcb.geometry import mm_to_nm, nm_to_mm
from pcb.snapshot import BoardSnapshot, TrackData, ViaData
from tools.impedance_profiles.pairs import complement

from .evening import shortened
from .lines import joined_path
from .router import End
from .surroundings import TOLERANCE_MM, Surroundings, in_mm, net_clearance, pair_clearance
from .walker import WORTH, Walker

# Where a ground via is tried, beside each via of the pair: straight out first.
TURNS = tuple(turn * pi / 12 for turn in (0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6))
STRETCHES = (1, 1.25, 1.5, 2)
MANY = 20_000
# The widest jog that is taken away after a search, in pitches.
JOG = 1.1


@dataclass
class Leg:
    """What goes on one layer. Each option has the paths of N and P."""
    layer: int
    width: float
    options: list
    # To draw it around what is in the middle: its ends, corners, gap and style. Without 'second', it goes to the last corner.
    # The options are for when there is no way.
    around: dict | None = None
    redo: dict | None = None  # The same, for one that is already drawn and only changes to leave room for another one.


@dataclass
class Trace:
    nets: tuple[str, str]  # N and P.
    legs: list[Leg]
    vias: list = field(default_factory=list)  # The points of N and P where it changes layer.
    diameter: float = 0
    drill: float = 0
    ground: str = ""  # The net of the vias beside those of the pair, or none.
    is_joined: bool = False  # Whether it ends on the board too, and not half way.

    @classmethod
    def read(cls, data: dict) -> "Trace":
        return cls(**{**data, "nets": tuple(data["nets"]), "legs": [Leg(**leg) for leg in data["legs"]]})


@dataclass
class Clash:
    what: str
    parts: list = field(default_factory=list)  # Pieces of track.
    spots: list = field(default_factory=list)  # Vias.


@dataclass
class Measured:
    picks: list[int]  # The option of each leg.
    ways: list  # And the paths of each one that goes around something, or None.
    clashes: list[Clash]
    grounds: list[tuple[float, float]]
    without_ground: int = 0  # Ground vias that do not fit.
    is_apart: bool = False  # Whether N and P go on their own somewhere.
    is_far: bool = False  # Whether it only gets closer to its last pads: there is no way without a detour.


@dataclass
class _Wire:
    net: str
    layer: int
    width: float
    line: LineString


@dataclass
class _Hole:
    net: str
    at: tuple[float, float]
    diameter: float
    drill: float


@dataclass
class _Copper:
    """A trace with one option of each leg."""
    name: str
    wires: list[list[_Wire]]  # By leg.
    holes: list[_Hole]


class Sketch:
    """Keeps what it measured against this board, so that only what changes is measured again."""

    def __init__(self, snapshot: BoardSnapshot, custom: CustomRules):
        self.snapshot, self._custom = snapshot, custom
        self._around: dict[tuple, Surroundings] = {}
        self._known: dict[tuple, dict] = {}
        self._walkers: dict[tuple, Walker] = {}
        self._removed: set[str] = set()
        self._holes = [(nm_to_mm(p.position[0]), nm_to_mm(p.position[1]), nm_to_mm(p.hole_radius), "") for p in snapshot.pads if p.hole_radius]
        self._holes += [(nm_to_mm(v.position[0]), nm_to_mm(v.position[1]), nm_to_mm(v.drill) / 2, v.id) for v in snapshot.vias]
        self._hole_tree = shapely.STRtree([Point(x, y).buffer(radius) for x, y, radius, _ in self._holes])
        self._no_vias = [in_mm(area) for area in snapshot.via_keepouts]

    def remove(self, items: set[str]) -> None:
        """What is going to be deleted does not count."""
        if items != self._removed:
            self._removed = items
            self._known.clear()
            self._walkers.clear()
            for around in self._around.values():
                around.removed = items

    def measure(self, traces: list[Trace]) -> list[Measured]:
        picks = [[0] * len(trace.legs) for trace in traces]
        ways = [[None] * len(trace.legs) for trace in traces]
        apart, far = [False] * len(traces), [False] * len(traces)
        copper = [_copper_of(trace, chosen) for trace, chosen in zip(traces, picks)]

        def go_around(i: int, at: int, is_alone: bool, **how) -> list | None:
            way, is_apart = traces[i].legs[at].around and self._go_around(traces, i, at, copper, is_alone, **how) or (None, False)
            apart[i] |= is_apart
            return way

        for i, trace in enumerate(traces):
            for at, leg in enumerate(trace.legs):
                if not leg.options and not (leg.around and (leg.around["second"] or leg.around["stops"])):
                    continue
                # What is already placed only moves to make room, and if another one has no way without that.
                ways[i][at] = go_around(i, at, False)
                if ways[i][at]:
                    copper[i].wires[at] = _wires(trace, leg, ways[i][at])
                    continue
                around = self._surroundings(leg.layer, trace.nets)
                free = (option for option, is_free in enumerate(around.are_free(leg.options, leg.width)) if is_free
                        and not self._on_board(trace, leg, leg.options[option])
                        and not self._with_others(_wires(trace, leg, leg.options[option]), [], i, at, copper))
                picks[i][at] = next(free, -1)
                if picks[i][at] < 0:
                    ways[i][at] = go_around(i, at, True)
                    picks[i][at] = 0
                    if leg.around and not ways[i][at]:
                        if self._make_room(traces, i, at, copper, ways, apart):
                            continue
                        if leg.around.get("is_short") and trace.is_joined and at == len(trace.legs) - 1:
                            ways[i][at] = go_around(i, at, False, is_near=True)
                            far[i] = bool(ways[i][at])
                if ways[i][at] or leg.options:
                    copper[i].wires[at] = _wires(trace, leg, ways[i][at] or leg.options[picks[i][at]])
        drawn = copper[:]  # Without the ground vias, which only go where they fit.
        grounds = [self._grounds(trace, copper) for trace in traces]
        measured = []
        for i, trace in enumerate(traces):
            clashes: dict[str, Clash] = {}

            def note(found: dict) -> None:
                for what, (parts, spots) in found.items():
                    clash = clashes.setdefault(what, Clash(what))
                    clash.parts += parts
                    clash.spots += [spot for spot in spots if spot not in clash.spots]

            for at, leg in enumerate(trace.legs):
                if ways[i][at] or leg.options:
                    note(self._on_board(trace, leg, ways[i][at] or leg.options[picks[i][at]]))
                    note(self._with_others(copper[i].wires[at], [], i, at, drawn))
            for hole in copper[i].holes:
                note(self._via_on_board(hole, trace.nets))
            note(self._with_others([], copper[i].holes, i, None, drawn))
            measured.append(Measured(picks[i], ways[i], list(clashes.values()), *grounds[i], apart[i], far[i]))
        return measured

    def _go_around(self, traces: list[Trace], i: int, at: int, copper: list[_Copper], is_apart: bool, is_whole: bool = False,
                   is_near: bool = False) -> tuple[list, bool] | None:
        """The paths of a leg around everything, through its corners, or with each net on its own. None if there is no way.
        What is already placed of it stays, unless it is wanted whole. With 'is_near', only as close to its end as it gets."""
        trace, leg = traces[i], traces[i].legs[at]
        asked = leg.around or leg.redo
        if not asked:
            return None
        head = None if is_whole else asked.get("head")
        if head and is_apart:
            return None
        gap, around = asked["gap"], self._surroundings(leg.layer, trace.nets)
        key = leg.layer, trace.nets, leg.width, gap
        if key not in self._walkers:
            self._walkers[key] = Walker(around, leg.width, gap)
        others, own = self._drawn_beside(trace.nets, leg.layer, (i, at), copper, around.clearance)
        # The ones that are still to be drawn follow this one, and not the other way around.
        settled = [wire for index, one in enumerate(copper) if index < i or (index > i and not any(other.around for other in traces[index].legs))
                   for wires in one.wires for wire in wires if wire.layer == leg.layer]

        def end_of(end: dict, net: str, point) -> End:
            joined = {_heading(line[0], line[1]) for wire in settled if wire.net == net
                      for line in (wire.line.coords[:2], wire.line.coords[:-3:-1]) if dist(line[0], point) < 1e-3}
            return End(tuple(point), end["heading"] and tuple(end["heading"]), self._half_of(net, point) if end["is_pad"] else None, tuple(sorted(joined)))

        first, second = (end and tuple(end_of(end, net, point) for net, point in zip(trace.nets, end["points"]))
                         for end in (asked["first"], asked["second"]))
        # To make room, nobody goes the long way around either.
        is_short = is_whole or bool(asked.get("is_short"))
        walker = self._walkers[key]
        if is_apart:
            paths = second and walker.apart(first, second, others, own, is_short)
            return (_rounded(paths), True) if paths else None
        stops = asked["rest"] if head else asked["stops"]
        # For the vias of the pointer, what is placed stays exactly as it is.
        is_fixed = bool(head) and _is_for_vias(asked)
        if is_near:
            second, stops = None, [*stops, [sum(axis) / 2 for axis in zip(*asked["second"]["points"])]]

        def through(head: list | None) -> list | None:
            """With what is already placed first."""
            start, near = first, own
            if head:
                start = tuple(End(tuple(line[-1]), (-x, -y), None, ((x, y),)) for line, (x, y) in ((line, _heading(line[-1], line[-2])) for line in head))
                near = tuple([*shapes, LineString(line).buffer(leg.width / 2)] for shapes, line in zip(own, head))
            way = walker.find(start, second, stops, others, near, asked["style"], is_short, asked.get("before"))
            paths = way and way.paths
            if paths and not stops:
                # Without corners of the user, the jog that the search makes to arrive straight can go.
                paths = walker.even(paths, JOG)
            if head and (paths is not None or not second):
                paths = [joined_path([*line, *path]) for line, path in zip(head, paths or ([], []))]
            paths = paths and (paths if is_fixed else walker.even(paths))
            if paths and not stops and second and asked["second"]["is_pad"]:
                # With what was placed: the step can be right after it.
                paths = walker.arrived(paths)
            return paths

        paths = through(head)
        if head and second and not stops and not is_fixed:
            # Its last piece may end where the pair cannot open to those pads anymore: then it turns before.
            ways = [way for way in map(through, shortened(*head, walker.pitch)) if way]
            costs = [walker.looks(way, asked["stops"]) for way in ways]
            if ways and (not paths or min(costs) < walker.looks(paths, asked["stops"]) - WORTH):
                paths = ways[costs.index(min(costs))]
        elif paths and second and not (stops or is_near):
            # The corners of the user are for the pair. Without them, it may not be worth going together.
            separate = walker.separate(first, second, others, own, paths, asked["style"])
            paths, is_apart = separate or paths, bool(separate)
        return (_rounded(paths), is_apart) if paths else None

    def _drawn_beside(self, nets: tuple[str, str], layer: int, but: tuple[int, int], copper: list[_Copper], clearance: float) -> tuple[list, tuple[list, list]]:
        """What is drawn on a layer, without that leg: of other nets, grown by what they ask for beyond that clearance, and of each net of the pair."""
        others, own = [], ([], [])
        for index, one in enumerate(copper):
            wires = [wire for leg_at, wires in enumerate(one.wires) for wire in wires if (index, leg_at) != but and wire.layer == layer]
            shapes = [(wire.net, wire.line, wire.width / 2) for wire in wires] + [(hole.net, Point(hole.at), hole.diameter / 2) for hole in one.holes]
            for net, line, radius in shapes:
                beyond = 0 if net in nets else self._clearance(net, *nets) - clearance
                shape = line.buffer(radius + beyond)
                (own[nets.index(net)] if net in nets else others).append(shape)
        return others, own

    def _half_of(self, net: str, point) -> tuple[float, float] | None:
        """Half of the size of the pad there."""
        for pad in self.snapshot.pads:
            if pad.net == net and dist((nm_to_mm(pad.position[0]), nm_to_mm(pad.position[1])), point) < 1e-3 and not pad.copper.is_empty:
                x0, y0, x1, y1 = in_mm(pad.copper).bounds
                return round((x1 - x0) / 2, 4), round((y1 - y0) / 2, 4)
        return None

    def _make_room(self, traces: list[Trace], i: int, at: int, copper: list[_Copper], ways: list, apart: list[bool]) -> bool:
        """Draws a leg that has no way by drawing it whole again, and the others of the same pair after it."""
        # While it does not get anywhere yet, nothing moves for it.
        asked = traces[i].legs[at].around or traces[i].legs[at].redo
        if not asked or not asked["second"] or (asked.get("head") and _is_for_vias(asked)):
            return False
        others = [(j, leg) for j, trace in enumerate(traces) for leg, data in enumerate(trace.legs)
                  if (j, leg) != (i, at) and trace.nets == traces[i].nets and data.options and (data.redo or (data.around and j < i))]
        if not others and not asked.get("head"):
            return False
        before = {(j, leg): copper[j].wires[leg] for j, leg in others}
        for j, leg in others:
            copper[j].wires[leg] = []
        found = {}
        for j, leg in [(i, at), *others]:
            found[j, leg] = self._go_around(traces, j, leg, copper, False, True) or self._go_around(traces, j, leg, copper, True, True)
            if not found[j, leg]:
                for (k, one), wires in before.items():
                    copper[k].wires[one] = wires
                return False
            copper[j].wires[leg] = _wires(traces[j], traces[j].legs[leg], found[j, leg][0])
        for (j, leg), (paths, is_apart) in found.items():
            ways[j][leg] = paths
            apart[j] |= is_apart
        return True

    def open_ways(self, nets: tuple[str, str], layer: int, width: float, ways: list) -> list[bool]:
        return self._surroundings(layer, nets).are_free(ways, width)

    def open_turns(self, nets: tuple[str, str], couples: list, diameter: float, drill: float) -> list[list[bool]]:
        """For each couple of vias, which of its turns fit."""
        return [[not any(self._via_on_board(_Hole(net, tuple(at), diameter, drill), nets) for net, at in zip(nets, turn)) for turn in turns]
                for turns in couples]

    def is_attached(self, trace: Trace) -> bool:
        """Whether its ends are still on the copper of their nets."""
        ends = [(leg, at) for leg, at, wanted in ((trace.legs[0], 0, True), (trace.legs[-1], -1, trace.is_joined)) if wanted and leg.options]
        return all(self._surroundings(leg.layer, trace.nets).is_on_net(path[at], net)
                   for leg, at in ends for net, path in zip(trace.nets, leg.options[0]))

    def _surroundings(self, layer: int, nets: tuple[str, str]) -> Surroundings:
        key = layer, nets
        if key not in self._around:
            self._around[key] = Surroundings(self.snapshot, layer, nets, 0, self._custom)
            self._around[key].removed = self._removed
        return self._around[key]

    def _clearance(self, *nets: str) -> float:
        is_pair = len(nets) == 2 and nets[0] and complement(nets[0]) == nets[1]
        return nm_to_mm(pair_clearance(self.snapshot, nets) if is_pair else net_clearance(self.snapshot, *nets))

    def _on_board(self, trace: Trace, leg: Leg, paths: list) -> dict:
        key = trace.nets, leg.layer, leg.width, tuple(tuple(map(tuple, path)) for path in paths)
        if key not in self._known:
            self._remember(key, {clash["what"]: (clash["parts"], []) for clash in
                                 self._surroundings(leg.layer, trace.nets).clashes(paths, leg.width)})
        return self._known[key]

    def _via_on_board(self, hole: _Hole, nets: tuple[str, str]) -> dict:
        key = nets, hole.net, tuple(hole.at), hole.diameter, hole.drill
        if key not in self._known:
            found = dict.fromkeys(what for layer in self.snapshot.copper_layers
                                  for what in self._surroundings(layer, nets).around_via(hole.at, hole.net, hole.diameter, hole.drill))
            point = Point(hole.at)
            apart = hole.drill / 2 + nm_to_mm(self.snapshot.rules.hole_to_hole) - TOLERANCE_MM
            if any(self._holes[int(i)][3] not in self._removed for i in self._hole_tree.query(point, predicate="dwithin", distance=apart)):
                found["another hole"] = None
            if any(area.dwithin(point, hole.diameter / 2 - TOLERANCE_MM) for area in self._no_vias):
                found["an area without vias"] = None
            self._remember(key, {what: ([], [hole.at]) for what in found})
        return self._known[key]

    def _remember(self, key: tuple, found: dict) -> None:
        if len(self._known) > MANY:
            self._known.clear()
        self._known[key] = found

    def _with_others(self, wires: list[_Wire], holes: list[_Hole], own: int, leg: int | None, copper: list[_Copper]) -> dict:
        """What these pieces of a trace are too close to in the rest of the drawing."""
        found: dict[str, tuple[list, list]] = {}
        apart = nm_to_mm(self.snapshot.rules.hole_to_hole)
        for i, other in enumerate(copper):
            what = "the other track of the pair" if i == own else f"{other.name}, also drawn here"
            others = [wire for at, part in enumerate(other.wires) if (i, at) != (own, leg) for wire in part]
            for wire in wires:
                for one in others:
                    if one.net != wire.net and one.layer == wire.layer:
                        self._note(found, what, wire, one.line, one.width / 2, one.net)
                for hole in other.holes:
                    if hole.net != wire.net:
                        self._note(found, what, wire, Point(hole.at), hole.diameter / 2, hole.net)
            for hole in holes:
                point = Point(hole.at)
                close = any(one.net != hole.net and one.line.dwithin(point, self._reach(hole, one.net) + one.width / 2) for one in others)
                close |= any(one is not hole and (dist(one.at, hole.at) < (one.drill + hole.drill) / 2 + apart - TOLERANCE_MM or (
                    one.net != hole.net and dist(one.at, hole.at) < self._reach(hole, one.net) + one.diameter / 2)) for one in other.holes)
                if close:
                    found.setdefault(what, ([], []))[1].append(hole.at)
        return found

    def _reach(self, hole: _Hole, net: str) -> float:
        return hole.diameter / 2 + self._clearance(hole.net, net) - TOLERANCE_MM

    def _note(self, found: dict, what: str, wire: _Wire, shape, radius: float, net: str) -> None:
        reach = wire.width / 2 + radius + self._clearance(wire.net, net) - TOLERANCE_MM
        if shape.dwithin(wire.line, reach):
            close = wire.line.intersection(shape.buffer(reach + TOLERANCE_MM))
            found.setdefault(what, ([], []))[0].extend([list(at) for at in part.coords] for part in shapely.get_parts(close)
                                                       if part.geom_type == "LineString" and not part.is_empty)

    def _grounds(self, trace: Trace, copper: list[_Copper]) -> tuple[list, int]:
        """A ground via beside each via of the pair. Those that fit nowhere are only counted."""
        placed, missing = [], 0
        if not trace.ground:
            return placed, missing
        needed = max(trace.diameter + self._clearance(trace.ground, *trace.nets),
                     trace.drill + nm_to_mm(self.snapshot.rules.hole_to_hole))
        for n, p in trace.vias:
            for at, other in ((n, p), (p, n)):
                size = dist(at, other) or 1
                x, y = (at[0] - other[0]) / size, (at[1] - other[1]) / size
                spots = ((at[0] + reach * (x * cos(turn) - y * sin(turn)), at[1] + reach * (x * sin(turn) + y * cos(turn)))
                         for reach in (needed * stretch for stretch in STRETCHES) for turn in TURNS)
                hole = next((hole for hole in (_Hole(trace.ground, (round(sx, 4), round(sy, 4)), trace.diameter, trace.drill) for sx, sy in spots)
                             if not self._via_on_board(hole, (trace.ground, "")) and not self._with_others([], [hole], -1, None, copper)), None)
                if hole is None:
                    missing += 1
                    continue
                placed.append(hole.at)
                # The next ones keep away from it.
                copper.append(_Copper("", [], [hole]))
        return placed, missing


def ground_of(snapshot: BoardSnapshot) -> str:
    """The net for the ground vias: the largest one with zones on several layers, which is what they join."""
    areas: dict[str, float] = {}
    layers: dict[str, set[int]] = {}
    for zone in snapshot.zones:
        if "GND" in zone.net.rsplit("/", 1)[-1].upper():
            areas[zone.net] = areas.get(zone.net, 0) + zone.outline.area * len(zone.layers)
            layers.setdefault(zone.net, set()).update(zone.layers)
    return max((net for net in areas if len(layers[net]) > 1), key=areas.get, default="")


def with_sketch(snapshot: BoardSnapshot, traces: list[Trace]) -> BoardSnapshot:
    """The board as if what is drawn were on it already."""
    tracks, vias = [], []
    for trace in traces:
        for leg in trace.legs:
            for net, path in zip(trace.nets, leg.options[0] if leg.options else ()):
                tracks += [TrackData(_nm(a), _nm(b), mm_to_nm(leg.width), snapshot.net_clearance.get(net, 0), net=net, layer=leg.layer)
                           for a, b in zip(path, path[1:])]
        for net, at in ((net, at) for couple in trace.vias for net, at in zip(trace.nets, couple)):
            vias.append(ViaData("", _nm(at), mm_to_nm(trace.diameter), mm_to_nm(trace.drill), net, snapshot.net_clearance.get(net, 0)))
    return replace(snapshot, tracks=[*snapshot.tracks, *tracks], vias=[*snapshot.vias, *vias])


def _nm(at) -> tuple[int, int]:
    return mm_to_nm(at[0]), mm_to_nm(at[1])


def _is_for_vias(asked: dict) -> bool:
    """Whether that leg goes to the vias that the pointer carries."""
    second = asked["second"]
    return bool(asked.get("is_short") and second and not second["is_pad"] and not second["heading"])


def _heading(a, b) -> tuple[float, float]:
    size = dist(a, b)
    return round((b[0] - a[0]) / size, 4), round((b[1] - a[1]) / size, 4)


def _rounded(paths) -> list:
    return [path.round(6).tolist() for path in paths]


def _wires(trace: Trace, leg: Leg, paths: list) -> list[_Wire]:
    return [_Wire(net, leg.layer, leg.width, LineString(path)) for net, path in zip(trace.nets, paths)]


def _copper_of(trace: Trace, picks: list[int]) -> _Copper:
    return _Copper(f"{trace.nets[0]} and {trace.nets[1]}", [_wires(trace, leg, leg.options[at]) if leg.options else [] for leg, at in zip(trace.legs, picks)],
                   [_Hole(net, tuple(at), trace.diameter, trace.drill) for couple in trace.vias for net, at in zip(trace.nets, couple)])
