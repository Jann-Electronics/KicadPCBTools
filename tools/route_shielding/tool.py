from host.tool import command
from pcb.board_reader import TRACK_TYPES
from tools.via_tool import ViaTool

from .manager import RouteShieldingManager
from .types import Side


class RouteShieldingTool(ViaTool):
    id = "route-shielding"
    manager_type = RouteShieldingManager
    selectable = TRACK_TYPES

    @command
    def defaults(self) -> dict:
        self._manager = None  # The default via depends on the rules of the open board.
        options = self.manager.options
        nets = self.manager.list_net_names()
        return {
            "nets": nets,
            "options": {
                **self._via_values(),
                # If the preferred net does not exist, it stays empty instead of picking one at random.
                "net": options.net_name if options.net_name in nets else "",
                "pitch": options.pitch_mm,
                "offset": options.offset_mm,
                "side": options.side.value,
            },
        }

    def _set_options(self, options: dict) -> None:
        self._set_via_values(options)
        o = self.manager.options
        o.pitch_mm = float(options["pitch"])
        o.offset_mm = float(options["offset"])
        o.side = Side(options["side"])
