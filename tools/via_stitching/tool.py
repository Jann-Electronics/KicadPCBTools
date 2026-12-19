from pcb.board_reader import ZONE_TYPES
from tools.via_tool import ViaTool

from .manager import ViaStitchingManager
from .types import PatternKind


class ViaStitchingTool(ViaTool):
    id = "via-stitching"
    manager_type = ViaStitchingManager
    selectable = ZONE_TYPES

    def _preferred_net(self, nets: list[str]) -> str:
        preferred = self.manager.selected_zone_net() or self.manager.options.net_name
        return preferred if preferred in nets else (nets[0] if nets else "")

    def _own_values(self) -> dict:
        return {"grid": self.manager.options.grid_mm, "pattern": self.manager.options.pattern.value}

    def _set_options(self, options: dict) -> None:
        self._set_via_values(options)
        self.manager.options.grid_mm = float(options["grid"])
        self.manager.options.pattern = PatternKind(options["pattern"])
