"""Commands shared by the tools that place vias."""
import time
from dataclasses import asdict

from kipy.errors import ApiError
from kipy.util.board_layer import canonical_name

from host.errors import BUSY_CODES, UserError
from host.tool import Tool, command, poll
from pcb.board_reader import BoardReader
from pcb.footprints import read_groups
from pcb.geometry import mm_to_nm, nm_to_mm
from pcb.placement import via_rules
from pcb.scene import draw_board
from pcb.via_manager import ViaManager, read_board_rules, without_group

from .via_review import find_loose, mark_of
from .via_skips import SKIPPED
from .via_storage import GroupStore


# KiCad can still be busy for a moment after it refills the zones of a large board.
BUSY_SECONDS = 10.0
BUSY_RETRY_SECONDS = 0.25
# Options that belong to the board, so they are not kept for the next time.
# The zones to refill are chosen for all the tools, so they are not kept here either.
BOARD_OPTIONS = ("refill", "net", "skipZones", "crossZones", "singleZones", "tracks")


def zone_row(zone) -> dict:
    x0, y0, x1, y1 = zone.outline.bounds
    return {
        "id": zone.id,
        "name": zone.name,
        "net": zone.net,
        "layers": [canonical_name(layer) for layer in zone.layers],
        "copper": round(sum(fill.area for fill in zone.fills.values()) / 1e12, 1),  # In mm2, all its layers.
        "size": [round(nm_to_mm(x1 - x0), 1), round(nm_to_mm(y1 - y0), 1)],
    }


class ViaTool(Tool):
    """manager_type is created on first use, because it reads the board rules."""

    manager_type: type[ViaManager]
    selectable: tuple  # What is selected in KiCad to choose where the vias go.
    store: GroupStore
    unknown: dict      # Options of a group that is not in the store.

    def __init__(self, host):
        super().__init__(host)
        self._manager: ViaManager | None = None
        self._used: dict = {}  # The last options received.

    @property
    def manager(self) -> ViaManager:
        if self._manager is None:
            self._manager = self.manager_type(self.host.get_board)
        return self._manager

    def close(self) -> None:
        self._remember()
        if self._manager is not None:
            self._manager.clear_highlight()

    def _set_options(self, options: dict) -> None:
        raise NotImplementedError

    def _own_values(self) -> dict:
        """The options that only this tool has."""
        raise NotImplementedError

    def _preferred_net(self, nets: list[str]) -> str:
        raise NotImplementedError

    def _reason(self, result) -> str:
        """What keeps every via out, when the user can do something about it."""
        return ""

    def _draw(self, snapshot) -> dict:
        return draw_board(snapshot)

    def _describe(self, snapshot, result) -> dict:
        """What the screen says about the plan. Without a plan, result is None."""
        o = self.manager.options
        counts = {} if result is None else {**result.blocked, **result.crossed}
        zones = [z for z in snapshot.zones
                 if z.net != o.net_name and not z.is_teardrop and (z.id in counts or z.id in o.cross_zones)]
        zones.sort(key=lambda z: (z.net, z.layers, z.id))
        reasons = {} if result is None else result.reasons
        return {
            "clearance": nm_to_mm(via_rules(snapshot, o.via, o.net_name).clearance),
            "inTheWay": [{**zone_row(z), "vias": counts.get(z.id, 0)} for z in zones],
            "skips": [{"count": reasons[s.value], "text": text} for s, text in SKIPPED.items() if s.value in reasons],
        }

    def _from_store(self, saved: dict, net_name: str) -> dict:
        options = {k: v for k, v in saved.items() if k not in ("clearance", "extraClearance")}
        extra = saved.get("extraClearance")
        if extra is None and saved.get("clearance") is not None:
            board = self.host.get_board()
            nets = [n for n in board.get_nets() if n.name == net_name]
            classes = board.get_netclass_for_nets(nets).values() if nets else []
            asked = max([read_board_rules(board).min_clearance, *(c.clearance or 0 for c in classes)])
            extra = nm_to_mm(max(0, mm_to_nm(saved["clearance"]) - asked))
        return options if extra is None else {**options, "extraClearance": extra}

    def _to_store(self, options: dict, result) -> dict:
        """What is kept with a new group."""
        return options

    def _project_folder(self) -> str:
        return self.host.get_board().get_project().path

    def _remember(self) -> None:
        """Keeps the last options for the next time, except those of the board."""
        if self._used:
            used = {key: value for key, value in self._used.items() if key not in BOARD_OPTIONS}
            self.host.settings.update(vias={**self.host.settings["vias"], self.id: used})

    def _restore(self) -> None:
        manager = self.manager
        saved = self.host.settings["vias"].get(self.id)
        if not isinstance(saved, dict):
            return
        initial = {**self._via_values(), **self._own_values(), "net": manager.options.net_name}
        try:
            self._set_options({**initial, **saved})
            manager.options.validate()
        except (TypeError, ValueError):  # The settings file was edited by hand.
            self._set_options(initial)
        manager.fit_via()

    @command
    def defaults(self) -> dict:
        self._manager = None  # The default via depends on the rules of the open board.
        self._restore()
        nets = self.manager.list_net_names()
        return {"nets": nets, "options": {**self._via_values(), **self._own_values(), "net": self._preferred_net(nets)}}

    def _via_values(self) -> dict:
        via = self.manager.options.via
        return {
            "copper": via.copper_diameter_mm,
            "drill": via.drill_diameter_mm,
            "extraClearance": self.manager.options.extra_clearance_mm,
        }

    def _set_via_values(self, options: dict) -> None:
        o = self.manager.options
        o.via.copper_diameter_mm = float(options["copper"])
        o.via.drill_diameter_mm = float(options["drill"])
        o.extra_clearance_mm = float(options["extraClearance"])
        o.net_name = options["net"]
        o.refill = options.get("refill", "all")

    @command
    def nets(self) -> list[str]:
        return self.manager.list_net_names()

    @poll
    def selection(self) -> list[str]:
        return [item.id.value for item in self.host.get_poll_board().get_selection(self.selectable)]

    @command
    def preview(self, net: str, options: dict | None, reload: bool, progress, replaced: str = "") -> dict:
        """Where the vias would go, with the same plan apply uses. Without valid options, only the board.

        'board' comes only if the board was read again: on a large one it is a lot of text.
        """
        manager = self.manager
        snapshot, is_new = self._read_preview(reload, progress)
        answer = {"board": self._draw(snapshot) if is_new else None, "vias": [], "skipped": 0,
                  "reason": "", "problem": ""}
        result = None
        if options:
            self._set_options(options)
            self._used = options
            try:
                plan = manager.plan(without_group(snapshot, replaced) if replaced else snapshot, progress)
                result = plan.result
                answer["vias"] = [[round(nm_to_mm(x), 3), round(nm_to_mm(y), 3)] for x, y in plan.positions]
                answer["skipped"] = result.skipped
                answer["reason"] = "" if result.placed else self._reason(result)
            except (ValueError, RuntimeError) as e:
                answer["problem"] = str(e)
        manager.options.net_name = net
        return {**answer, **manager.draw_targets(snapshot), **self._describe(snapshot, result)}

    def _read_preview(self, reload: bool, progress):
        deadline = time.monotonic() + BUSY_SECONDS
        while True:
            try:
                return self.manager.read_preview(reload)
            except ApiError as e:
                if e.code not in BUSY_CODES or time.monotonic() > deadline or not progress("Waiting for KiCad..."):
                    raise
            time.sleep(BUSY_RETRY_SECONDS)

    @command
    def apply(self, options: dict, progress, replaced: str = "") -> dict:
        self._set_options(options)
        self._used = options
        self._remember()
        result = self.manager.apply(progress, replaced)
        settings_error = ""
        folder = self._project_folder() if result.group_id else ""
        if folder:
            try:
                self.store.save(folder, result.group_id, self._to_store(options, result))
                self._after_placing(folder, result)
            except UserError as e:  # The vias are already on the board.
                settings_error = str(e)
        return {**asdict(result), "reason": "" if result.placed else self._reason(result), "settings_error": settings_error}

    def _after_placing(self, folder: str, result) -> None:
        """What else is kept with a new group."""

    @command
    def advanced(self) -> bool:
        """Whether the advanced options were left open."""
        return self.id in self.host.settings["viaAdvanced"]

    @command
    def set_advanced(self, is_open: bool) -> None:
        others = [i for i in self.host.settings["viaAdvanced"] if i != self.id]
        self.host.settings.update(viaAdvanced=others + [self.id] if is_open else others)

    @command
    def groups(self) -> list[dict]:
        """'options' is what the group was made with, as far as it is known."""
        try:
            saved = self.store.read(self._project_folder())
        except UserError:
            saved = {}
        rows = []
        for g in self.manager.list_groups():
            copper, drill = nm_to_mm(g.copper_diameter), nm_to_mm(g.drill_diameter)
            rows.append({
                "id": g.group_id, "name": g.name, "net": g.net_name, "vias": g.via_count, "created": g.created_timestamp,
                "copper": copper,
                "options": {**self.unknown, **self._from_store(saved.get(g.group_id, {}), g.net_name),
                            "net": g.net_name, "copper": copper, "drill": drill},
            })
        return rows

    @poll
    def review(self) -> list[dict]:
        """The groups with something wrong: 'loose', 'unfilled' and 'off' say how many of 'vias'. 'marks' changes with them."""
        board = self.host.get_poll_board()
        groups = [g for g in read_groups(board) if self.manager_type.is_own_group(g.name)]
        if not groups:
            return []
        folder = board.get_project().path
        saved = self.store.read(folder)
        snapshot = BoardReader(board).read_copper(read_board_rules(board))
        vias = {via.id: via for via in snapshot.vias}
        rows = []
        for group in groups:
            own = [vias[i.value] for i in group.items if i.value in vias]
            options = saved.get(group.id.value, {})
            loose, unfilled = find_loose(snapshot, own, frozenset(options.get("singleZones", ())))
            row = {"id": group.id.value, "net": own[0].net if own else "", "vias": len(own), "loose": len(loose),
                   "unfilled": len(unfilled), "off": 0, "bare": 0,
                   "marks": {"loose": mark_of(sorted(loose)), "unfilled": mark_of(sorted(unfilled))}}
            if own and options:
                self._review_route(row, snapshot, own, options, folder)
            if any(row.get(key) for key in ("loose", "unfilled", "off", "bare", "unsaved")):
                rows.append(row)
        return rows

    def _review_route(self, row: dict, snapshot, vias: list, options: dict, folder: str) -> None:
        """Adds to the row what only this tool looks for."""

    @command
    def highlight_group(self, group_id: str) -> list[list[float]]:
        return [[round(nm_to_mm(x), 3), round(nm_to_mm(y), 3)] for x, y in self.manager.highlight_group(group_id)]

    @command
    def clear_highlight(self) -> None:
        self.manager.clear_highlight()

    @command
    def delete_group(self, group_id: str) -> int:
        return self.manager.delete_group(group_id)
