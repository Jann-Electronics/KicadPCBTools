"""Reads the board and the selection, finds the ways of the pair and places the chosen one."""
from dataclasses import dataclass, field
from threading import RLock

from kipy.board_types import Track, Via
from kipy.geometry import Vector2
from kipy.proto.board import board_types_pb2
from kipy.proto.board.board_types_pb2 import FootprintInstance
from kipy.proto.common.commands.editor_commands_pb2 import GetSelection, SelectionResponse
from kipy.proto.common.types import KiCadObjectType
from kipy.util.board_layer import canonical_name
from shapely.geometry import LineString, Point

from host.errors import UserError
from pcb.board_reader import TRACK_TYPES, BoardReader
from pcb.commits import commit
from pcb.custom_rules import CustomRules, read_custom_rules
from pcb.geometry import mm_to_nm, nm_to_mm
from pcb.items import create_items, delete_items
from pcb.pads import pads_in
from pcb.refill import refill_after
from pcb.snapshot import BoardSnapshot
from pcb.via_manager import read_board_rules

from .connection import Connection, Pair, connect, find_connection, find_pairs, pick
from .router import Router, Search
from .sections import Section, couples_of, find_sections, without
from .sketch import Measured, Sketch, Trace, with_sketch
from .surroundings import Surroundings, net_clearance, pair_clearance

TITLE = "Differential Pairs"
CONSTRAINTS = ("hole_clearance",)
SELECTABLE = (KiCadObjectType.KOT_PCB_FOOTPRINT, KiCadObjectType.KOT_PCB_PAD, KiCadObjectType.KOT_PCB_VIA, *TRACK_TYPES)


@dataclass
class Values:
    """In mm. What is None comes from the net class, and the layer from the ends."""
    width: float | None = None
    gap: float | None = None
    layer: int | None = None
    # Points for the middle of the pair, from the first end to the second.
    through: list[list[float]] = field(default_factory=list)


@dataclass
class Settings:
    """In mm."""
    nets: tuple[str, str]
    net_classes: list[str]
    width: float
    gap: float
    layer: int
    layers: list[int]
    problem: str = ""


@dataclass
class Plan:
    connection: Connection
    settings: Settings
    search: Search = field(default_factory=Search)
    problem: str = ""


@dataclass
class PairRules:
    """What the net class gives to a pair and the least the board allows, in mm."""
    net_classes: list[str]
    width: float
    gap: float
    via: float
    drill: float
    via_gap: float
    clearance: float
    pair_clearance: float  # Between N and P.
    hole_to_hole: float
    least_width: float
    least_via: float
    least_drill: float
    least_ring: float


@dataclass
class Placed:
    pairs: int
    tracks: int
    vias: int = 0
    refilled: bool = False
    refill_error: str = ""
    deleted: int = 0  # Tracks and vias.


def _changes(snapshot: BoardSnapshot, items: list, gone: set[str]) -> list[tuple]:
    """The layers and the copper of what is placed and deleted."""
    found = []
    for item in items:
        if isinstance(item, Via):
            found.append((None, Point(item.position.x, item.position.y).buffer(item.diameter / 2)))
        else:
            found.append(([item.layer], LineString([(item.start.x, item.start.y), (item.end.x, item.end.y)]).buffer(item.width / 2)))
    found += [(None, Point(via.position).buffer(via.diameter / 2)) for via in snapshot.vias if via.id in gone]
    return found + [([track.layer], LineString([p for p in (track.start, track.mid, track.end) if p]).buffer(track.width / 2)) for track in snapshot.tracks if track.id in gone]


def _spots_of(measured: Measured) -> set[tuple]:
    """Each place where it is too close to something."""
    return {(clash.what, repr(at)) for clash in measured.clashes for at in (*clash.parts, *clash.spots)}


def settings_of(rules: PairRules, nets: tuple[str, str], layers: list[int], values: Values) -> Settings:
    width = values.width if values.width is not None else rules.width
    gap = values.gap if values.gap is not None else rules.gap
    settings = Settings(nets, rules.net_classes, width, gap, values.layer if values.layer in layers else layers[0], layers)
    if width <= 0 or gap <= 0:
        settings.problem = "The net class has no width or gap for differential pairs. Type them here."
    elif width < rules.least_width - 1e-9:
        settings.problem = f"The width must be at least {rules.least_width:g} mm, the minimum of the board."
    elif gap < rules.pair_clearance - 1e-9:
        settings.problem = f"The gap must be at least {rules.pair_clearance:g} mm, the clearance of the board."
    return settings


def _read(board) -> tuple[BoardSnapshot, CustomRules]:
    return BoardReader(board).read(read_board_rules(board)), read_custom_rules(board, CONSTRAINTS)


def read_selected(board) -> set[str]:
    """The ids of the selected pads, vias and tracks. A component counts as all its pads."""
    command = GetSelection()
    command.header.document.CopyFrom(board.document)
    command.types.extend(SELECTABLE)
    ids = set()
    for item in board.client.send(command, SelectionResponse).items:
        footprint = FootprintInstance()
        if item.Unpack(footprint):
            ids.update(pad.id.value for pad in pads_in(footprint.definition.items))
        else:
            ids.add(_id_of(item))
    return ids


def _id_of(item) -> str:
    message = getattr(board_types_pb2, item.type_url.rsplit(".", 1)[-1])()
    item.Unpack(message)
    return message.id.value


class PairManager:
    def __init__(self, get_board):
        """get_board returns the board open now; it is requested again on each operation."""
        self._get_board = get_board
        self._snapshot: BoardSnapshot | None = None
        self._custom = CustomRules()
        self.pairs: list[Pair] = []
        self.sections: list[Section] = []
        self._selected: set[str] = set()
        self.rules: list[PairRules] = []  # Of each pair.
        self._sketch: Sketch | None = None
        # What is drawn is checked while the board is read, against the one from before.
        self._lock = RLock()

    def read(self, reload: bool) -> tuple[BoardSnapshot, set[str], bool]:
        """The board, what is selected, and whether the board was read now."""
        board = self._get_board()
        selected = read_selected(board)
        old, is_same, self._selected = self._snapshot, selected == self._selected, selected
        if old is not None and not reload and (is_same or selected <= {i.id for i in (*old.pads, *old.vias, *old.tracks)}):
            return old, selected, False
        try:
            snapshot, custom = _read(board)
            sections = find_sections(snapshot)
            pairs = find_pairs(snapshot, couples_of(sections))
            rules = self._read_rules(board, snapshot, pairs)
        except Exception:
            self._forget()  # The next one must not use the old board.
            raise
        with self._lock:
            self._snapshot, self._custom, self._sketch = snapshot, custom, None
            self.sections, self.pairs, self.rules = sections, pairs, rules
        return snapshot, selected, True

    def _forget(self) -> None:
        with self._lock:
            self._snapshot = self._sketch = None

    def current(self) -> BoardSnapshot:
        """The board as it was last read."""
        if self._snapshot is None:
            raise UserError("The board is being read. Try again when it is ready.")
        return self._snapshot

    def pairs_without(self, removed: list[str]) -> list[tuple[Pair, PairRules]]:
        """The pairs once those sections are gone, in the same order."""
        with self._lock:
            changed = {section.nets for section in self.sections if section.id in removed}
            new = {pair.nets: pair for pair in find_pairs(self._without(removed), couples_of(self.sections), changed)}
            return [(new.get(pair.nets, pair), rules) for pair, rules in zip(self.pairs, self.rules) if pair.nets in new or pair.nets not in changed]

    def _without(self, removed: list[str]) -> BoardSnapshot:
        return without(self.current(), self._items_in(removed))

    def _items_in(self, sections: list[str]) -> set[str]:
        return {item for section in self.sections if section.id in sections for item in section.items}

    def picked_section(self, selected: set[str]) -> str:
        """The routed section with most of what is selected, or the one between the selected pads. Two ends to join are not one."""
        try:
            find_connection(self.current(), selected)
            return ""
        except UserError:
            pass
        best = max(self.sections, key=lambda section: len(selected & set(section.items)), default=None)
        if best and selected & set(best.items):
            return best.id
        return next((section.id for section in self.sections if section.ends and all(set(end.split(",")) & selected for end in section.ends)), "")

    def picked(self, snapshot: BoardSnapshot, selected: set[str]) -> list[str]:
        """The keys of the ends that the selection points at."""
        return pick(snapshot, self.pairs, selected).keys

    def plan(self, ends: list[str], values: Values, drawn: list[Trace], removed: list[str], go_on) -> Plan:
        """'ends' has the keys of N and P at each end; the way keeps away from what is 'drawn'. Raises UserError if they cannot be joined."""
        snapshot = self._without(removed)
        pairs = self.pairs_without(removed)
        connection = connect([pair for pair, _ in pairs], ends)
        rules = next(rules for pair, rules in pairs if pair.nets == connection.nets)
        settings = settings_of(rules, connection.nets, connection.layers, values)
        plan = Plan(connection, settings, problem=settings.problem)
        if not plan.problem:
            router = Router(Surroundings(with_sketch(snapshot, drawn), settings.layer, settings.nets, settings.width, self._custom), settings.gap, go_on)
            plan.search = router.search(connection.first, connection.second, values.through)
            plan.problem = _explain(plan)
        return plan

    def _read_rules(self, board, snapshot: BoardSnapshot, pairs: list[Pair]) -> list[PairRules]:
        names = {net for pair in pairs for net in pair.nets}
        classes = board.get_netclass_for_nets([net for net in board.get_nets() if net.name in names]) if names else {}
        rules, found = snapshot.rules, []
        for pair in pairs:
            net_class = classes[pair.nets[1]]
            clearance = net_clearance(snapshot, *pair.nets)
            drill = max(net_class.via_drill or 0, rules.min_through_drill)
            via = max(net_class.via_diameter or 0, rules.min_via_diameter, drill + 2 * rules.min_via_annular_width)
            # A net with several classes gets them joined under a made up name.
            found.append(PairRules(net_class.constituents or [net_class.name], *map(nm_to_mm, (
                net_class.diff_pair_track_width or 0, net_class.diff_pair_gap or 0, via, drill, net_class.diff_pair_via_gap or 0, clearance,
                pair_clearance(snapshot, pair.nets), rules.hole_to_hole, rules.min_track_width, rules.min_via_diameter, rules.min_through_drill, rules.min_via_annular_width))))
        return found

    def check(self, traces: list[Trace], removed: list[str]) -> list[Measured]:
        """Which option of each leg to use, and what each trace is too close to."""
        with self._lock:
            return self._sketch_without(removed).measure(traces)

    def openings(self, asks: list[dict], removed: list[str]) -> list[list]:
        """Which openings of some pads are free, or which turns of some vias."""
        with self._lock:
            sketch, answers = self._sketch_without(removed), []
            for ask in asks:
                nets = tuple(ask["nets"])
                answers.append(sketch.open_ways(nets, ask["layer"], ask["width"], ask["ways"]) if "ways" in ask else
                               sketch.open_turns(nets, ask["couples"], ask["diameter"], ask["drill"]))
            return answers

    def _sketch_without(self, removed: list[str]) -> Sketch:
        snapshot = self.current()
        if self._sketch is None:
            self._sketch = Sketch(snapshot, self._custom)
        self._sketch.remove(self._items_in(removed))
        return self._sketch

    def draw(self, traces: list[Trace], removed: list[str], accepted: bool, refill: str, progress) -> Placed:
        """Places everything as it was drawn, and deletes those sections. 'accepted' says that the user already knows what is too close on the board as it was last read."""
        seen = self.check(traces, removed) if accepted and self._snapshot else [Measured([], [], [], []) for _ in traces]
        progress("Reading the board...")
        board = self._get_board()
        snapshot, custom = _read(board)
        now = {section.id: section.items for section in find_sections(snapshot)} if removed else {}
        if not now.keys() >= set(removed):
            raise UserError("Some of the tracks to change or delete are different in KiCad now. Nothing was done: look at them again.")
        gone = [item for section in set(removed) for item in now[section]]
        sketch = Sketch(snapshot, custom)
        sketch.remove(set(gone))
        if not all(map(sketch.is_attached, traces)):
            raise UserError("The pads of a pair moved in KiCad. It is drawn again from where they are now: check it and place it.")
        measured = sketch.measure(traces)
        if any(_spots_of(now) - _spots_of(before) for now, before in zip(measured, seen)):
            raise UserError("The board changed, and what you drew is now too close to something. It is marked in red.")
        if not progress("Placing the pairs...", can_cancel=False):
            raise UserError("Cancelled. The board was not changed.")
        items = self._items(board, traces, measured)
        with commit(board, TITLE):
            if gone:
                delete_items(board, gone)
            if items:
                create_items(board, [item.proto for item in items])
        self._forget()
        vias = sum(isinstance(item, Via) for item in items)
        placed = Placed(len({trace.nets for trace in traces}), len(items) - vias, vias, deleted=len(gone))
        if snapshot.zones:
            refill_after(board, placed, refill, lambda: _changes(snapshot, items, set(gone)), progress)
        return placed

    @staticmethod
    def _items(board, traces: list[Trace], measured: list[Measured]) -> list[Track | Via]:
        nets = {net.name: net for net in board.get_nets()}
        items = []

        def add_via(net: str, at, trace: Trace) -> None:
            via = Via()
            via.position, via.net = _vector(at), nets[net]
            via.diameter, via.drill_diameter = mm_to_nm(trace.diameter), mm_to_nm(trace.drill)
            items.append(via)

        for trace, result in zip(traces, measured):
            missing = [net for net in (*trace.nets, trace.ground) if net and net not in nets]
            if missing:
                raise UserError(f"The net {missing[0]} is no longer on the board.")
            for leg, pick, way in zip(trace.legs, result.picks, result.ways):
                for net, path in zip(trace.nets, way or (leg.options[pick] if leg.options else ())):
                    points = [_vector(at) for at in path]
                    for start, end in zip(points, points[1:]):
                        track = Track()
                        track.net, track.layer, track.width = nets[net], leg.layer, mm_to_nm(leg.width)
                        track.start, track.end = start, end
                        items.append(track)
            for couple in trace.vias:
                for net, at in zip(trace.nets, couple):
                    add_via(net, at, trace)
            for at in result.grounds:
                add_via(trace.ground, at, trace)
        return items


def _vector(at) -> Vector2:
    return Vector2.from_xy(mm_to_nm(at[0]), mm_to_nm(at[1]))


def _explain(plan: Plan) -> str:
    """Why there is no way for the pair, and what can be done."""
    search = plan.search
    if search.cancelled or not search.stuck:
        return ""
    if "apart" in search.ways:
        return "" if search.stuck == "between" else "The pair does not fit out of these ends. Only separate tracks do."
    layer = canonical_name(plan.settings.layer)
    if search.stuck == "between" and search.through:
        return "The pair cannot go through those points. Move them, or take them away."
    if search.stuck == "between":
        others = "Try another layer, " if len(plan.connection.layers) > 1 else "Move what is there, "
        return (f"The pair cannot get through on {layer}. The red mark is the closest it gets. {others}"
                "or place vias and route each side.")
    return (f"The pair does not fit out of the marked ends on {layer} with this width and gap. "
            "Something is too close, or the pads are blocked.")
