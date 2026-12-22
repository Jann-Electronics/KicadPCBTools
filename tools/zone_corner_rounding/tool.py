from dataclasses import asdict

from host.errors import UserError
from host.tool import Tool, command, poll
from pcb.board_writer import BoardWriter
from pcb.geometry import nm_to_mm

from .manager import (
    HatchSmoothingLossError,
    ZoneChangedError,
    ZoneLockedError,
    ZoneNotFoundError,
    ZoneRoundingManager,
)
from .zone_editor import describe_zone, get_selected_zones, read_holes, read_outer_outline, zone_uuid


def _points_mm(points: list) -> list:
    return [[nm_to_mm(x), nm_to_mm(y)] for x, y in points]


def _version(uuid: str | None, outline: list, holes: list) -> dict:
    """Identifies a zone by its current shape, to know if it must be loaded again."""
    return {"id": uuid or "", "shape": str(hash(tuple(map(tuple, (outline, *holes)))))}


class ZoneCornerRoundingTool(Tool):
    id = "zone-corner-rounding"

    def __init__(self, host):
        super().__init__(host)
        self.manager = ZoneRoundingManager(host.get_board)
        self.radius, self.refill = 1.0, True
        self._restore()

    def _restore(self) -> None:
        """The last values used. Those that are not valid stay as they come."""
        saved = self.host.settings["zoneRounding"]
        options = self.manager.options
        usual = options.max_error_um, options.overlap_fit_percent
        try:
            options.max_error_um = float(saved.get("maxError", usual[0]))
            options.overlap_fit_percent = float(saved.get("overlapFit", usual[1]))
            options.validate()
        except (TypeError, ValueError):  # The settings file was edited by hand.
            options.max_error_um, options.overlap_fit_percent = usual
        if type(saved.get("radius")) in (int, float) and saved["radius"] > 0:
            self.radius = saved["radius"]
        self.refill = saved.get("refill") is not False

    def _remember(self, radius: float | None, refill: bool) -> None:
        self.radius, self.refill = radius or self.radius, refill
        options = self.manager.options
        self.host.settings.update(zoneRounding={
            "radius": self.radius, "refill": refill,
            "maxError": options.max_error_um, "overlapFit": options.overlap_fit_percent,
        })

    def _state(self) -> dict:
        m = self.manager
        outline, result = m.compute_modified_outline()
        return {
            "zone": m.zone_label if m.has_zone else "",
            "version": _version(m.zone_uuid, m.loaded_outline, m.holes),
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
            "side": m.zone_side,
            "outline": _points_mm(outline),
            "holes": [_points_mm(hole) for hole in m.holes],
            "alreadyRounded": m.detected_rounded,
            "canRestore": m.has_zone and m.can_restore,
            "maxError": m.options.max_error_um,
            "overlapFit": m.options.overlap_fit_percent,
            "radius": self.radius,
            "refill": self.refill,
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
        zones = get_selected_zones(self.host.get_poll_board())
        zone = self.manager.choose(zones)
        if zone is None:
            return None
        return {"zone": describe_zone(zone), "count": len(zones),
                "version": _version(zone_uuid(zone), read_outer_outline(zone), read_holes(zone))}

    @command
    def load(self) -> dict:
        self.manager.load_selected_zone()
        return self._state()

    @command
    def preview(self, edits: dict) -> dict:
        self._sync(edits)
        return self._state()

    @command
    def apply(self, edits: dict, progress, radius: float | None, refill: bool, accept_loss: bool = False) -> dict:
        self._sync(edits)
        self._remember(radius, refill)
        return self._write(self.manager.apply, accept_loss, progress)

    @command
    def remove_rounding(self, edits: dict, progress, radius: float | None, refill: bool, accept_loss: bool = False) -> dict:
        self._sync(edits)
        self._remember(radius, refill)
        return self._write(self.manager.remove_rounding, accept_loss, progress)

    def _write(self, action, accept_loss: bool, progress) -> dict:
        """'outcome' is 'done', 'confirm' if it must ask first or 'stopped' if nothing was written."""
        try:
            result = action(accept_loss)
        except HatchSmoothingLossError as e:
            return {"outcome": "confirm", "message": str(e), "state": self._state()}
        except (ZoneChangedError, ZoneNotFoundError, ZoneLockedError) as e:
            return {"outcome": "stopped", "message": str(e), "state": self._state()}
        if result.changed and self.refill:
            progress("Refilling zones...", can_cancel=False)
            try:
                BoardWriter(self.host.get_board(), "Zone Corner Rounding").refill_zones()
                result.refilled = True
            except Exception as e:
                # The outline is already written; the user can still refill with B.
                result.refill_error = str(e) or type(e).__name__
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
