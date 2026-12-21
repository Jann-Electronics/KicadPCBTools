from pcb.board_reader import TRACK_TYPES
from tools.via_tool import ViaTool

from .manager import RouteShieldingManager
from .types import Side


class RouteShieldingTool(ViaTool):
    id = "route-shielding"
    manager_type = RouteShieldingManager
    selectable = TRACK_TYPES

    def _preferred_net(self, nets: list[str]) -> str:
        # If the preferred net does not exist, it stays empty instead of picking one at random.
        preferred = self.manager.options.net_name
        return preferred if preferred in nets else ""

    def _own_values(self) -> dict:
        options = self.manager.options
        return {"pitch": options.pitch_mm, "offset": options.offset_mm, "side": options.side.value,
                "cross": options.cross_inner_zones}

    def _reason(self, result) -> str:
        if result.skipped_inner_zones:
            return ("Planes of other nets on inner layers are in the way. To go through them, turn on "
                    "\"Allow vias through inner planes of other nets\".")
        return ""

    def _set_options(self, options: dict) -> None:
        self._set_via_values(options)
        o = self.manager.options
        o.pitch_mm = float(options["pitch"])
        o.offset_mm = float(options["offset"])
        o.side = Side(options["side"])
        o.cross_inner_zones = bool(options["cross"])
