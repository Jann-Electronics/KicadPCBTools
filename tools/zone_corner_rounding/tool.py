from dataclasses import asdict

from host.errors import UserError
from host.tool import Tool, command, poll
from pcb.geometry import nm_to_mm

from .manager import (
    HatchSmoothingLossError,
    ZoneChangedError,
    ZoneLockedError,
    ZoneNotFoundError,
    ZoneRoundingManager,
)
from .zone_editor import describe_zone, read_outer_outline, zone_uuid


def _points_mm(points: list) -> list:
    return [[nm_to_mm(x), nm_to_mm(y)] for x, y in points]


def _version(uuid: str | None, outline: list) -> dict:
    """Identifies a zone by its current shape, to know if it must be loaded again."""
    return {"id": uuid or "", "shape": str(hash(tuple(outline)))}


class ZoneCornerRoundingTool(Tool):
    id = "zone-corner-rounding"

    def __init__(self, host):
        super().__init__(host)
        self.manager = ZoneRoundingManager(host.get_board)

    def _state(self) -> dict:
        m = self.manager
        outline, result = m.compute_modified_outline()
        return {
            "zone": m.zone_label if m.has_zone else "",
            "version": _version(m.zone_uuid, m.loaded_outline),
            "corners": [
                {
                    "x": nm_to_mm(c.x_nm),
                    "y": nm_to_mm(c.y_nm),
                    "angle": c.interior_angle_deg,
                    "enabled": c.enabled,
                    "radius": c.radius_mm,
                    "status": (result.per_corner_status.get(c.index) or "OK") if c.enabled else "",
                }
                for c in m.corners
            ],
            "outline": _points_mm(outline),
            "alreadyRounded": m.detected_rounded,
            "canRestore": m.has_zone and m.can_restore,
            "maxError": m.options.max_error_um,
            "overlapFit": m.options.overlap_fit_percent,
        }

    def _sync(self, edits: dict) -> None:
        m = self.manager
        corners = edits["corners"]
        if len(corners) != len(m.corners):
            raise UserError("The corners no longer match the zone. Load it again.")
        m.options.max_error_um = float(edits["maxError"])
        m.options.overlap_fit_percent = float(edits["overlapFit"])
        m.options.validate()
        for corner, edit in zip(m.corners, corners):
            corner.enabled = bool(edit["enabled"])
            corner.radius_mm = float(edit["radius"])

    @poll
    def selection(self) -> dict | None:
        zone = self.manager.selected_zone(self.host.get_poll_board())
        if zone is None:
            return None
        return {"zone": describe_zone(zone), "version": _version(zone_uuid(zone), read_outer_outline(zone))}

    @command
    def load(self) -> dict:
        self.manager.load_selected_zone()
        return self._state()

    @command
    def preview(self, edits: dict) -> dict:
        self._sync(edits)
        return self._state()

    @command
    def apply(self, edits: dict, accept_loss: bool = False) -> dict:
        return self._write(edits, self.manager.apply, accept_loss)

    @command
    def remove_rounding(self, edits: dict, accept_loss: bool = False) -> dict:
        return self._write(edits, self.manager.remove_rounding, accept_loss)

    def _write(self, edits: dict, action, accept_loss: bool) -> dict:
        """'outcome' is 'done', 'confirm' if it must ask first or 'stopped' if nothing was written."""
        self._sync(edits)
        try:
            result = action(accept_loss)
        except HatchSmoothingLossError as e:
            return {"outcome": "confirm", "message": str(e), "state": self._state()}
        except (ZoneChangedError, ZoneNotFoundError, ZoneLockedError) as e:
            return {"outcome": "stopped", "message": str(e), "state": self._state()}
        summary = asdict(result)
        del summary["per_corner_status"]
        return {"outcome": "done", "result": summary, "state": self._state()}

    @command
    def restore_rounding(self) -> dict:
        try:
            restored = self.manager.restore_rounding()
        except ZoneNotFoundError as e:
            return {"outcome": "stopped", "message": str(e), "state": self._state()}
        if not restored:
            message = "The zone no longer has the same number of corners, so the radii can't be matched to them."
            return {"outcome": "stopped", "message": message, "state": self._state()}
        return {"outcome": "done", "state": self._state()}
