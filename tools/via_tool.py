"""Commands shared by the tools that place vias."""
import time
from dataclasses import asdict

from kipy.errors import ApiError

from host.errors import BUSY_CODES
from host.tool import Tool, command, poll
from pcb.geometry import nm_to_mm
from pcb.scene import draw_board
from pcb.via_manager import ViaManager


# KiCad can still be busy for a moment after it refills the zones of a large board.
BUSY_SECONDS = 10.0
BUSY_RETRY_SECONDS = 0.25


class ViaTool(Tool):
    """manager_type is created on first use, because it reads the board rules."""

    manager_type: type[ViaManager]
    selectable: tuple  # What is selected in KiCad to choose where the vias go.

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

    def _remember(self) -> None:
        """Keeps the last options for the next time, except the net, which belongs to the board."""
        if self._used:
            used = {key: value for key, value in self._used.items() if key != "net"}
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
            "clearance": via.clearance_mm,
            "refill": self.manager.options.refill_zones,
            "cross": self.manager.options.cross_inner_zones,
        }

    def _set_via_values(self, options: dict) -> None:
        o = self.manager.options
        o.via.copper_diameter_mm = float(options["copper"])
        o.via.drill_diameter_mm = float(options["drill"])
        o.via.clearance_mm = float(options["clearance"])
        o.net_name = options["net"]
        o.refill_zones = bool(options["refill"])
        o.cross_inner_zones = bool(options["cross"])

    @command
    def nets(self) -> list[str]:
        return self.manager.list_net_names()

    @poll
    def selection(self) -> list[str]:
        return [item.id.value for item in self.host.get_poll_board().get_selection(self.selectable)]

    @command
    def preview(self, net: str, options: dict | None, reload: bool, progress) -> dict:
        """Where the vias would go, with the same plan apply uses. Without valid options, only the board.

        'board' comes only if the board was read again: on a large one it is a lot of text.
        """
        manager = self.manager
        snapshot, is_new = self._read_preview(reload, progress)
        answer = {"board": draw_board(snapshot) if is_new else None, "vias": [], "skipped": 0, "skipped_inner_zones": 0,
                  "problem": ""}
        if options:
            self._set_options(options)
            self._used = options
            try:
                plan = manager.plan(snapshot, progress)
                answer["vias"] = [[round(nm_to_mm(x), 3), round(nm_to_mm(y), 3)] for x, y in plan.positions]
                answer["skipped"] = plan.result.skipped
                answer["skipped_inner_zones"] = plan.result.skipped_inner_zones
            except (ValueError, RuntimeError) as e:
                answer["problem"] = str(e)
        manager.options.net_name = net
        return {**answer, **manager.draw_targets(snapshot)}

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
    def apply(self, options: dict, progress) -> dict:
        self._set_options(options)
        self._used = options
        self._remember()
        return asdict(self.manager.apply(progress))

    @command
    def groups(self) -> list[dict]:
        return [
            {"id": g.group_id, "name": g.name, "net": g.net_name, "vias": g.via_count, "created": g.created_timestamp}
            for g in self.manager.list_groups()
        ]

    @command
    def highlight_group(self, group_id: str) -> None:
        self.manager.highlight_group(group_id)

    @command
    def clear_highlight(self) -> None:
        self.manager.clear_highlight()

    @command
    def delete_group(self, group_id: str) -> int:
        return self.manager.delete_group(group_id)
