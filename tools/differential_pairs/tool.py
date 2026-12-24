from dataclasses import asdict

from kipy.util.board_layer import canonical_name

from host.errors import UserError
from host.tool import Tool, command, local, poll
from pcb.scene import draw_board

from .connection import Pair
from .draft import read_draft, write_draft
from .manager import PairManager, PairRules, Plan, Settings, Values, read_selected
from .sections import without
from .sketch import Trace, ground_of

# The first one that exists is the one proposed.
ORDER = ("even", "beside", "apart")


class DifferentialPairsTool(Tool):
    id = "differential-pairs"

    def __init__(self, host):
        super().__init__(host)
        self.manager = PairManager(host.get_board)

    @poll
    def selection(self) -> list[str]:
        return sorted(read_selected(self.host.get_poll_board()))

    @command
    def preview(self, values: dict, ends: list[str] | None, reload: bool, drawn: list[dict], removed: list[str], progress) -> dict:
        """The ways to join two ends of a pair. Without 'ends', which ones are selected in KiCad comes in 'picked', or in 'section' if they are routed.
        'removed' has the routed sections that are going to be deleted.

        'board' and what goes with it come only if the board was read again; 'hint' says what is missing.
        """
        progress("Reading the board...")
        snapshot, selected, is_new = self.manager.read(reload)
        answer = {"board": None, "pair": None, "ways": [], "hint": "", "problem": "", "at": None, "through": [], "picked": None, "section": ""}
        if is_new:
            routed = {item for section in self.manager.sections for item in section.items}
            others = without(snapshot, routed)
            answer["board"] = {
                "drawing": draw_board(others),
                "zones": bool(snapshot.zones), "ground": ground_of(snapshot),
                "layers": [{"id": layer, "name": canonical_name(layer)} for layer in snapshot.copper_layers],
                "pairs": self.pairs(removed), "sections": [asdict(section) for section in self.manager.sections],
            }
        try:
            if ends is None:
                section = self.manager.picked_section(selected)
                if section:
                    return {**answer, "section": section}
                return {**answer, "picked": self.manager.picked(snapshot, selected) if selected else None}
            if not ends:
                return answer
            plan = self.manager.plan(ends, Values(**values), [Trace.read(one) for one in drawn], removed, lambda: progress("Looking for the way..."))
        except UserError as e:
            return {**answer, "hint": str(e)}
        return {**answer, **_describe(plan)}

    @local
    def pairs(self, removed: list[str]) -> list[dict]:
        """The pairs as they are left without those sections."""
        return [_pair(pair, rules) for pair, rules in self.manager.pairs_without(removed)]

    @local
    def check(self, traces: list[dict], removed: list[str]) -> list[dict]:
        """For each trace: the option of each leg to use, what it is too close to, and where its ground vias go."""
        return [asdict(one) for one in self.manager.check([Trace.read(trace) for trace in traces], removed)]

    @local
    def openings(self, asks: list[dict], removed: list[str]) -> list[list]:
        """For each ask: whether each way out of the pads is free, or each turn of each couple of vias."""
        return self.manager.openings(asks, removed)

    @command
    def draw(self, traces: list[dict], removed: list[str], accepted: bool, refill: str, progress) -> dict:
        return asdict(self.manager.draw([Trace.read(trace) for trace in traces], removed, accepted, refill, progress))

    @command
    def saved(self) -> dict | None:
        """What was drawn and not placed when the window was closed."""
        return read_draft(self.host.get_board().get_project().path)

    @command
    def save(self, draft: dict | None) -> None:
        write_draft(self.host.get_board().get_project().path, draft)


def _describe(plan: Plan) -> dict:
    connection, search = plan.connection, plan.search
    return {
        "pair": _settings(plan.settings),
        "ways": [_way(name, search.ways[name]) for name in ORDER if name in search.ways],
        "problem": plan.problem,
        "at": search.at if plan.problem and not search.ways else None,
        "through": search.through,
    }


def _settings(settings: Settings) -> dict:
    return {
        "nets": settings.nets, "netClasses": settings.net_classes, "width": settings.width, "gap": settings.gap, "layer": settings.layer,
        "layers": [{"id": layer, "name": canonical_name(layer)} for layer in settings.layers], "problem": settings.problem,
    }


def _way(name: str, way) -> dict:
    return {
        "id": name, "lengths": way.lengths, "coupled": way.coupled,
        "paths": [path.round(4).tolist() for path in way.paths],
    }


def _pair(pair: Pair, rules: PairRules) -> dict:
    return {
        "nets": pair.nets, "missing": pair.missing, "alone": pair.alone, "rules": asdict(rules),
        "places": [{"label": place.label, "keys": [place.n.key, place.p.key], "points": [place.n.end.point, place.p.end.point],
                    "layers": sorted(place.layers), "parts": [place.n.part, place.p.part], "heading": place.n.end.heading}
                   for place in pair.places],
    }
