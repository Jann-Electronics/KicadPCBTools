"""Commands shared by the tools that place vias."""
from dataclasses import asdict

from host.tool import Tool, command, poll
from pcb.geometry import nm_to_mm
from pcb.scene import draw_board
from pcb.via_manager import ViaManager


class ViaTool(Tool):
    """manager_type is created on first use, because it reads the board rules."""

    manager_type: type[ViaManager]
    selectable: tuple  # What is selected in KiCad to choose where the vias go.

    def __init__(self, host):
        super().__init__(host)
        self._manager: ViaManager | None = None

    @property
    def manager(self) -> ViaManager:
        if self._manager is None:
            self._manager = self.manager_type(self.host.get_board)
        return self._manager

    def close(self) -> None:
        if self._manager is not None:
            self._manager.clear_highlight()

    def _set_options(self, options: dict) -> None:
        raise NotImplementedError

    def _via_values(self) -> dict:
        via = self.manager.options.via
        return {
            "copper": via.copper_diameter_mm,
            "drill": via.drill_diameter_mm,
            "clearance": via.clearance_mm,
            "refill": self.manager.options.refill_zones,
        }

    def _set_via_values(self, options: dict) -> None:
        o = self.manager.options
        o.via.copper_diameter_mm = float(options["copper"])
        o.via.drill_diameter_mm = float(options["drill"])
        o.via.clearance_mm = float(options["clearance"])
        o.net_name = options["net"]
        o.refill_zones = bool(options["refill"])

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
        snapshot, is_new = manager.read_preview(reload)
        answer = {"board": draw_board(snapshot) if is_new else None, "vias": [], "skipped": 0, "problem": ""}
        if options:
            self._set_options(options)
            try:
                plan = manager.plan(snapshot, progress)
                answer["vias"] = [[round(nm_to_mm(x), 3), round(nm_to_mm(y), 3)] for x, y in plan.positions]
                answer["skipped"] = plan.result.skipped
            except (ValueError, RuntimeError) as e:
                answer["problem"] = str(e)
        manager.options.net_name = net
        return {**answer, **manager.draw_targets(snapshot)}

    @command
    def apply(self, options: dict, progress) -> dict:
        self._set_options(options)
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
