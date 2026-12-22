from collections import Counter

from kipy.util.board_layer import canonical_name

from host.errors import UserError
from host.tool import command
from pcb.board_reader import ZONE_TYPES
from pcb.geometry import nm_to_mm
from tools.via_tool import ViaTool

from .manager import ViaStitchingManager
from .placement import target_zones
from .storage import read_groups, save_group
from .types import PatternKind, Skip


# Why spots are skipped, in the order they are listed.
SKIPPED = {
    Skip.ITEM: "On or too close to pads, tracks, vias of other nets, drawings, rule areas or the board edge.",
    Skip.EDGE: "The via would stick out of the copper.",
    Skip.NO_COPPER: "The zone has no copper there. KiCad leaves it out around other items and under zones with priority.",
    Skip.ONE_LAYER: "The net has copper on only one layer there, so the via would connect nothing.",
    Skip.EXISTING_VIA: "There is already a via of the net closer than half the grid.",
    Skip.NEW_VIA: "Another new via is too close.",
    Skip.OTHER_ZONE: "A zone of another net is in the way.",
}
# For a zone that gets no vias: the problem, and what to do about it.
ADVICE = {
    Skip.ITEM: ("No room for vias", "Pads, tracks, rule areas or the board edge take every spot. "
                                    "Try a smaller via, clearance or grid."),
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
NO_SPOTS = ("Grid too large", "No spot of the grid falls on this zone. Use a smaller grid.")


def _main_reason(reasons: dict[str, int]) -> Skip | None:
    return Skip(max(reasons, key=reasons.get)) if reasons else None


def _zone_row(zone) -> dict:
    x0, y0, x1, y1 = zone.outline.bounds
    return {
        "id": zone.id,
        "name": zone.name,
        "net": zone.net,
        "layers": [canonical_name(layer) for layer in zone.layers],
        "copper": round(sum(fill.area for fill in zone.fills.values()) / 1e12, 1),  # In mm2, all its layers.
        "size": [round(nm_to_mm(x1 - x0), 1), round(nm_to_mm(y1 - y0), 1)],
    }


class ViaStitchingTool(ViaTool):
    id = "via-stitching"
    manager_type = ViaStitchingManager
    selectable = ZONE_TYPES

    def _preferred_net(self, nets: list[str]) -> str:
        preferred = self.manager.selected_zone_net() or self.manager.options.net_name
        return preferred if preferred in nets else (nets[0] if nets else "")

    def _own_values(self) -> dict:
        o = self.manager.options
        return {"grid": o.grid_mm, "pattern": o.pattern.value,
                "skipZones": sorted(o.skip_zones), "crossZones": sorted(o.cross_zones),
                "singleZones": sorted(o.single_zones)}

    def _set_options(self, options: dict) -> None:
        self._set_via_values(options)
        o = self.manager.options
        o.grid_mm = float(options["grid"])
        o.pattern = PatternKind(options["pattern"])
        o.skip_zones = frozenset(options["skipZones"])
        o.cross_zones = frozenset(options["crossZones"])
        o.single_zones = frozenset(options["singleZones"])

    def _reason(self, result) -> str:
        if result.blocked:
            return "Zones of other nets are in the way. In Advanced, mark the ones the vias can cross."
        return "No via can be placed. In Advanced, the list of zones says why for each one."

    def _describe_zones(self, snapshot, result) -> dict:
        o = self.manager.options
        targets = sorted(target_zones(snapshot, o.net_name), key=lambda z: (not z.name, z.name, z.outline.bounds))
        counts = {} if result is None else {**result.blocked, **result.crossed}
        in_the_way = [z for z in snapshot.zones
                      if z.net != o.net_name and not z.is_teardrop and (z.id in counts or z.id in o.cross_zones)]
        in_the_way.sort(key=lambda z: (z.net, z.layers, z.id))
        reasons = {} if result is None else result.reasons
        return {
            "netZones": Counter(z.net for z in snapshot.zones if z.net and not z.is_teardrop),
            "targets": [self._target_row(z, i, result) for i, z in enumerate(targets, 1)],
            "inTheWay": [{**_zone_row(z), "vias": counts.get(z.id, 0)} for z in in_the_way],
            "skips": [{"count": reasons[s.value], "text": text} for s, text in SKIPPED.items() if s.value in reasons],
        }

    def _target_row(self, zone, number: int, result) -> dict:
        """'problem' and 'advice' say why it gets no vias; 'done', that it needs none; 'oneLayer', that they can be placed anyway."""
        o = self.manager.options
        row = {**_zone_row(zone), "problem": "", "advice": "", "done": False, "oneLayer": zone.id in o.single_zones}
        row["name"] = zone.name or f"Zone {number}"
        marked = zone.id not in o.skip_zones
        if marked and not zone.is_filled:
            return {**row, "problem": NOT_FILLED[0], "advice": NOT_FILLED[1]}
        if result is None:
            return row
        row["vias"] = result.zone_vias.get(zone.id, 0)
        if marked and not row["vias"]:
            reason = _main_reason(result.zone_reasons.get(zone.id, {}))
            row["problem"], advice = ADVICE[reason] if reason else NO_SPOTS
            row["advice"] = advice.format(net=zone.net, layers=", ".join(row["layers"]))
            row["done"] = reason is Skip.EXISTING_VIA
            row["oneLayer"] |= reason is Skip.ONE_LAYER
        return row

    @command
    def advanced(self) -> bool:
        """Whether the advanced options were left open."""
        return self.host.settings["stitchingAdvanced"]

    @command
    def set_advanced(self, is_open: bool) -> None:
        self.host.settings.update(stitchingAdvanced=is_open)

    def _project_folder(self) -> str:
        return self.host.get_board().get_project().path

    @command
    def apply(self, options: dict, progress, replaced: str = "") -> dict:
        result = super().apply(options, progress, replaced)
        result["settings_error"] = ""
        folder = self._project_folder() if result["group_id"] else ""
        if folder:
            try:
                save_group(folder, result["group_id"], options)
            except UserError as e:  # The vias are already on the board.
                result["settings_error"] = str(e)
        return result

    @command
    def groups(self) -> list[dict]:
        """'options' is what the group was made with, as far as it is known."""
        try:
            saved = read_groups(self._project_folder())
        except UserError:
            saved = {}
        return [
            {**row, "options": {"skipZones": [], "crossZones": [], "singleZones": [], **saved.get(row["id"], {}),
                                 "net": row["net"], "copper": row["copper"], "drill": row["drill"]}}
            for row in super().groups()
        ]
