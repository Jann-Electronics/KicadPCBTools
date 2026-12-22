from pcb.board_reader import TRACK_TYPES
from pcb.geometry import nm_to_mm
from tools.via_skips import SKIPPED, Skip, main_reason
from tools.via_storage import GroupStore
from tools.via_tool import ViaTool

from .manager import RouteShieldingManager
from .placement import gap_minimum
from .types import Side

STORE = GroupStore(
    "shielding_groups.json",
    {"pitch": float, "offset": float, "side": str, "crossZones": list, "tracks": list},
    check=lambda group: Side(group["side"]),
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
        return {"pitch": o.pitch_mm, "offset": o.offset_mm,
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
        o.pitch_mm = float(options["pitch"])
        o.offset_mm = float(options["offset"])
        o.side = Side(options["side"])
        o.cross_zones = frozenset(options["crossZones"])
        o.tracks = tuple(options["tracks"])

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
        known = {t.id for t in snapshot.tracks}
        return {**super()._describe(snapshot, result), "loose": loose,
                "missing": sum(i not in known for i in o.tracks),
                "minGap": nm_to_mm(gap_minimum(snapshot, o))}
