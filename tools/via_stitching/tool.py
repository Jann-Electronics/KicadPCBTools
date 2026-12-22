from collections import Counter

from pcb.board_reader import ZONE_TYPES
from pcb.geometry import nm_to_mm
from tools.via_skips import Skip, main_reason
from tools.via_storage import GroupStore
from tools.via_tool import ViaTool, zone_row

from .manager import ViaStitchingManager
from .placement import edge_minimum, target_zones
from .types import FillKind, PatternKind


# For a zone that gets no vias: the problem, and what to do about it.
ADVICE = {
    Skip.ITEM: ("No room for vias", "Pads, tracks, rule areas or the board edge take every spot. "
                                    "Try a smaller via or grid."),
    Skip.EDGE: ("Copper too narrow", "The via would stick out of the copper. Try a smaller one."),
    Skip.NO_COPPER: ("No copper at these spots", "KiCad left them empty, because other items or zones with priority "
                                                 "take them. Try a smaller grid."),
    Skip.ONE_LAYER: ("Copper on one layer only", "A via joins two layers, and {net} has copper only on {layers} here. "
                                                 "Draw a zone of {net} on another layer."),
    Skip.EXISTING_VIA: ("Already has vias", "They are at this spacing or closer. Use a smaller grid to add more."),
    Skip.NEW_VIA: ("Vias of another zone are too close", "They already connect this area."),
    Skip.OTHER_ZONE: ("Blocked by zones of other nets", "Mark below the ones the vias can cross."),
}
NOT_FILLED = ("Not filled", "There is no copper to connect yet. Press B in KiCad and then Reload board.")
# What is different in a row along the edge.
EDGE_ADVICE = {
    Skip.EDGE: ("The vias stick out of the copper", "Use a larger distance to the edge or a smaller via."),
    Skip.ITEM: ("No room for vias", "Pads, tracks or rule areas take the whole edge. Try a smaller via or another distance."),
    Skip.NO_COPPER: ("No copper along the edge", "KiCad left it empty, because other items or zones with priority take it. "
                                                 "Try a larger distance to the edge."),
    Skip.EXISTING_VIA: ("Already has vias", "They are at this spacing or closer. Use a smaller spacing to add more."),
    Skip.NEW_VIA: ("The row of another zone is enough", "Both edges are almost the same."),
    None: ("Zone too narrow", "The row does not fit inside. Use a smaller distance to the edge or a smaller via."),
}
NO_SPOTS = ("Grid too large", "No spot of the grid falls on this zone. Use a smaller grid.")


STORE = GroupStore(
    "via_groups.json",
    {"fill": str, "edgeGap": float, "grid": float, "pattern": str, "skipZones": list, "crossZones": list, "singleZones": list},
    check=lambda group: (PatternKind(group["pattern"]), FillKind(group["fill"])),
    added={"fill": "area", "edgeGap": 0.5},
)


class ViaStitchingTool(ViaTool):
    id = "via-stitching"
    manager_type = ViaStitchingManager
    selectable = ZONE_TYPES
    store = STORE
    unknown = {"skipZones": [], "crossZones": [], "singleZones": [], "extraClearance": 0, "fill": "area"}

    def _preferred_net(self, nets: list[str]) -> str:
        preferred = self.manager.selected_zone_net() or self.manager.options.net_name
        return preferred if preferred in nets else (nets[0] if nets else "")

    def _own_values(self) -> dict:
        o = self.manager.options
        return {"fill": o.fill.value, "edgeGap": o.edge_gap_mm, "grid": o.grid_mm, "pattern": o.pattern.value,
                "skipZones": sorted(o.skip_zones), "crossZones": sorted(o.cross_zones),
                "singleZones": sorted(o.single_zones)}

    def _set_options(self, options: dict) -> None:
        self._set_via_values(options)
        o = self.manager.options
        o.fill = FillKind(options["fill"])
        o.edge_gap_mm = float(options["edgeGap"])
        o.grid_mm = float(options["grid"])
        o.pattern = PatternKind(options["pattern"])
        o.skip_zones = frozenset(options["skipZones"])
        o.cross_zones = frozenset(options["crossZones"])
        o.single_zones = frozenset(options["singleZones"])

    def _reason(self, result) -> str:
        if result.blocked:
            return "Zones of other nets are in the way. In Advanced, mark the ones the vias can cross."
        return "No via can be placed. In Advanced, the list of zones says why for each one."

    def _describe(self, snapshot, result) -> dict:
        targets = sorted(target_zones(snapshot, self.manager.options.net_name),
                         key=lambda z: (not z.name, z.name, z.outline.bounds))
        return {
            **super()._describe(snapshot, result),
            "minEdge": nm_to_mm(edge_minimum(snapshot, self.manager.options)) if self.manager.options.fill is FillKind.EDGE else 0,
            "netZones": Counter(z.net for z in snapshot.zones if z.net and not z.is_teardrop),
            "targets": [self._target_row(z, i, result) for i, z in enumerate(targets, 1)],
        }

    def _target_row(self, zone, number: int, result) -> dict:
        """'problem' and 'advice' say why it gets no vias; 'done', that it needs none; 'oneLayer', that they can be placed anyway."""
        o = self.manager.options
        row = {**zone_row(zone), "problem": "", "advice": "", "done": False, "oneLayer": zone.id in o.single_zones}
        row["name"] = zone.name or f"Zone {number}"
        marked = zone.id not in o.skip_zones
        if marked and not zone.is_filled:
            return {**row, "problem": NOT_FILLED[0], "advice": NOT_FILLED[1]}
        if result is None:
            return row
        row["vias"] = result.zone_vias.get(zone.id, 0)
        if marked and not row["vias"]:
            reason = main_reason(result.zone_reasons.get(zone.id, {}))
            advices = {None: NO_SPOTS, **ADVICE, **(EDGE_ADVICE if o.fill is FillKind.EDGE else {})}
            row["problem"], advice = advices[reason]
            row["advice"] = advice.format(net=zone.net, layers=", ".join(row["layers"]))
            row["done"] = reason is Skip.EXISTING_VIA
            row["oneLayer"] |= reason is Skip.ONE_LAYER
        return row
