from host.tool import command
from pcb.board_reader import ZONE_TYPES
from tools.via_tool import ViaTool

from .manager import ViaStitchingManager
from .types import PatternKind


class ViaStitchingTool(ViaTool):
    id = "via-stitching"
    manager_type = ViaStitchingManager
    selectable = ZONE_TYPES

    @command
    def defaults(self) -> dict:
        self._manager = None  # The default via depends on the rules of the open board.
        manager = self.manager
        nets = manager.list_net_names()
        preferred = manager.selected_zone_net() or manager.options.net_name
        return {
            "nets": nets,
            "options": {
                **self._via_values(),
                "net": preferred if preferred in nets else (nets[0] if nets else ""),
                "grid": manager.options.grid_mm,
                "pattern": manager.options.pattern.value,
            },
        }

    def _set_options(self, options: dict) -> None:
        self._set_via_values(options)
        self.manager.options.grid_mm = float(options["grid"])
        self.manager.options.pattern = PatternKind(options["pattern"])
