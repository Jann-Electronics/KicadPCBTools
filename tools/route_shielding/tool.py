from pcb.board_reader import TRACK_TYPES
from pcb.geometry import mm_to_nm, nm_to_mm
from pcb.placement import via_rules
from pcb.via_manager import read_board_rules
from tools.via_skips import SKIPPED, Skip, main_reason
from tools.via_storage import GroupStore
from tools.via_tool import ViaTool

from .manager import RouteShieldingManager
from .placement import gap_minimum
from .types import Side

STORE = GroupStore(
    "shielding_groups.json",
    # 'clearance' is only in the groups made before 'extraClearance': it was the whole clearance.
    {"clearance": float, "extraClearance": float, "pitch": float, "offset": float, "side": str,
     "refill": bool, "crossZones": list,
     "tracks": list},
    check=lambda group: Side(group["side"]),
    optional=frozenset({"clearance", "extraClearance"}),
)


class RouteShieldingTool(ViaTool):
    id = "route-shielding"
    manager_type = RouteShieldingManager
    selectable = TRACK_TYPES
    store = STORE
    unknown = {"crossZones": [], "tracks": [], "extraClearance": 0}

    def _preferred_net(self, nets: list[str]) -> str:
        # If the preferred net does not exist, it stays empty instead of picking one at random.
        preferred = self.manager.options.net_name
        return preferred if preferred in nets else ""

    def _own_values(self) -> dict:
        o = self.manager.options
        return {"extraClearance": o.extra_clearance_mm, "pitch": o.pitch_mm, "offset": o.offset_mm,
                "side": o.side.value, "crossZones": sorted(o.cross_zones),
                "tracks": list(o.tracks)}

    def _reason(self, result) -> str:
        if result.blocked:
            return "Zones of other nets are in the way. In Advanced, mark the ones the vias can cross."
        reason = main_reason(result.reasons)
        if reason is Skip.EXISTING_VIA:
            return "The route already has vias at this pitch. Use a smaller pitch to add more."
        return f"No via fits. {SKIPPED[reason]}" if reason else ""

    def _set_options(self, options: dict) -> None:
        self._set_via_values(options)
        o = self.manager.options
        o.extra_clearance_mm = float(options["extraClearance"])
        o.pitch_mm = float(options["pitch"])
        o.offset_mm = float(options["offset"])
        o.side = Side(options["side"])
        o.cross_zones = frozenset(options["crossZones"])
        o.tracks = tuple(options["tracks"])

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
        return {**options, "tracks": result.tracks}

    def _describe(self, snapshot, result) -> dict:
        """'loose' is about the vias that are not connected yet; 'missing', the tracks of the group that are gone."""
        o = self.manager.options
        loose = None
        if result is not None and result.loose:
            own = [z for z in snapshot.zones if z.net == o.net_name and not z.is_teardrop]
            if any(not z.is_filled for z in own):
                advice = f"There are zones of {o.net_name} that are not filled. Press B in KiCad to fill them."
            else:
                advice = f"Draw zones of {o.net_name} around the track on two layers. Until then, the DRC reports them as dangling."
            loose = {"count": result.loose, "advice": advice}
        clearance = via_rules(snapshot, o.via, o.net_name).clearance
        known = {t.id for t in snapshot.tracks}
        return {**super()._describe(snapshot, result), "loose": loose,
                "missing": sum(i not in known for i in o.tracks),
                "clearance": nm_to_mm(clearance), "minGap": nm_to_mm(gap_minimum(snapshot, o))}
