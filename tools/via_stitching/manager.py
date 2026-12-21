from kipy.proto.common.types import KiCadObjectType

from pcb.placement import ProgressCallback
from pcb.snapshot import BoardSnapshot
from pcb.via_manager import ViaManager

from .placement import Plan, plan_vias, target_zones
from .types import StitchingOptions


class ViaStitchingManager(ViaManager):
    LABEL = "Via Stitching"
    GROUP_PREFIX = "ViaStitching"

    def __init__(self, get_board):
        super().__init__(get_board, StitchingOptions())

    def plan(self, snapshot: BoardSnapshot, progress: ProgressCallback | None) -> Plan:
        return plan_vias(snapshot, self.options, progress)

    def draw_targets(self, snapshot: BoardSnapshot) -> dict:
        zones = [z for z in target_zones(snapshot, self.options.net_name) if z.id not in self.options.skip_zones]
        return {"route": [], "arrows": "", "zones": [z.id for z in zones], "focus": None}

    def selected_zone_net(self) -> str | None:
        """Net of the selected copper zones, if they all share one."""
        zones = self._get_board().get_selection(KiCadObjectType.KOT_PCB_ZONE)
        nets = {z.proto.copper_settings.net.name for z in zones if not z.is_rule_area()}
        return nets.pop() if len(nets) == 1 else None
