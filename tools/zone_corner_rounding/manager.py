from pcb.geometry import mm_to_nm, nm_to_mm

from .geometry import (
    Surroundings,
    collapse_fillets,
    fit_tangent_scales,
    interior_angle_deg,
    largest_that_fits,
    round_corner,
    signed_area,
    tangent_distance,
)
from .types import CornerSpec, RoundingOptions, RoundingResult
from .zone_editor import (
    clear_fill,
    commit_zone,
    describe_zone,
    dedupe_consecutive,
    find_zone_by_uuid,
    get_selected_zones,
    read_holes,
    read_outer_outline,
    read_unsendable_attributes,
    write_outer_outline,
    zone_side,
    zone_uuid,
)


MIN_DETECTED_RADIUS_MM = 0.001
IN_THE_WAY = "another side or a hole is in the way"


class ZoneChangedError(RuntimeError):
    """The zone changed in the editor since it was loaded; it was reloaded without writing it."""


class ZoneNotFoundError(RuntimeError):
    """The loaded zone is no longer on the current board."""


class ZoneLockedError(RuntimeError):
    """The zone is locked: the API would remove the lock when writing it."""


class HatchSmoothingLossError(RuntimeError):
    """Writing the zone would erase its hatch smoothing; it must be accepted first."""


class ZoneRoundingManager:
    """Plugin state while the dialog stays open.

    KiCad stays usable with the dialog open: the user can delete the
    zone or switch board. So the board is requested and the zone is resolved by
    UUID on each operation, instead of keeping them.
    """

    def __init__(self, get_board):
        """get_board returns the board open now; usually it is KiCad.get_board."""
        self._get_board = get_board
        self.options = RoundingOptions()
        self.zone_uuid: str | None = None
        self.zone_label = ""              # net and layers, to recognize it in the window
        self.zone_side = "front"
        self.holes: list = []             # their corners are not rounded
        self.loaded_outline: list = []    # outline as read from the zone
        self.original_points: list = []   # sharp corners [(x_nm, y_nm), ...]
        self.corners: list[CornerSpec] = []
        self.detected_rounded = 0         # corners that were already rounded
        self._saved_rounding: dict = {}   # UUID -> [(enabled, radius_mm), ...]

    @property
    def has_zone(self) -> bool:
        return self.zone_uuid is not None and bool(self.corners)

    @property
    def can_restore(self) -> bool:
        return self.zone_uuid in self._saved_rounding

    def _clear(self) -> None:
        self.zone_uuid = None
        self.holes = []
        self.loaded_outline = []
        self.original_points = []
        self.corners = []
        self.detected_rounded = 0

    def _find_loaded_zone(self, board):
        if self.zone_uuid is None:
            return None
        return find_zone_by_uuid(board, self.zone_uuid)

    def _require_loaded_zone(self, board):
        zone = self._find_loaded_zone(board)
        if zone is None:
            self._clear()
            raise ZoneNotFoundError("The loaded zone is no longer on the board.")
        return zone

    def _require_unchanged_zone(self, board):
        """Returns the zone, or reloads it and fails if it changed in the editor."""
        zone = self._require_loaded_zone(board)
        if (read_outer_outline(zone), read_holes(zone)) != (self.loaded_outline, self.holes):
            self._load_zone(zone, keep_edits=True)
            raise ZoneChangedError(
                "The zone was edited in the PCB editor since it was loaded, so it was "
                "reloaded instead of being overwritten. Check the preview and try again."
            )
        return zone

    def choose(self, zones: list):
        """The loaded zone if it is among them; if not, the first one. None if there is none."""
        return next((z for z in zones if zone_uuid(z) == self.zone_uuid), zones[0] if zones else None)

    def load_selected_zone(self) -> bool:
        """Loads the selected zone. Returns False if there is none.

        Without a selection, it reloads the zone that was already loaded if it is still on the
        board: that is the usual case after editing it and clicking outside it.
        """
        board = self._get_board()
        zone = self.choose(get_selected_zones(board)) or self._find_loaded_zone(board)
        if zone is None:
            self._clear()
            return False
        self._load_zone(zone)
        return bool(self.original_points)

    def _load_zone(self, zone, keep_edits: bool = False) -> None:
        pending = self.corners if keep_edits else []
        self.zone_uuid = zone_uuid(zone)
        self.zone_label = describe_zone(zone)
        self.zone_side = zone_side(zone)
        self.holes = read_holes(zone)
        self.loaded_outline = read_outer_outline(zone)
        self.original_points, radii_nm = collapse_fillets(self.loaded_outline)
        self._rebuild_corners(radii_nm)
        if len(pending) == len(self.corners):
            for corner, edited in zip(self.corners, pending):
                corner.enabled = edited.enabled
                corner.radius_mm = edited.radius_mm

    def _rebuild_corners(self, radii_nm: list) -> None:
        self.corners = []
        self.detected_rounded = 0
        n = len(self.original_points)
        if n < 3:
            return
        orientation = signed_area(self.original_points)
        for i, (x, y) in enumerate(self.original_points):
            prev_xy = self.original_points[(i - 1) % n]
            next_xy = self.original_points[(i + 1) % n]
            corner = CornerSpec(
                index=i,
                x_nm=x,
                y_nm=y,
                interior_angle_deg=interior_angle_deg(prev_xy, (x, y), next_xy, orientation),
            )
            if radii_nm[i] is not None:
                corner.enabled = True
                corner.radius_mm = max(MIN_DETECTED_RADIUS_MM, round(nm_to_mm(radii_nm[i]), 3))
                self.detected_rounded += 1
            self.corners.append(corner)

    def set_all_radii(self, radius_mm: float) -> None:
        for c in self.corners:
            c.radius_mm = radius_mm

    def enable_all(self, enabled: bool) -> None:
        for c in self.corners:
            c.enabled = enabled

    def compute_modified_outline(self) -> tuple[list, RoundingResult]:
        """Returns the list of points of the modified outline and a summary.

        It walks the original vertices in order. For each corner marked as enabled,
        it tries to round it; if it cannot, it leaves it as is and records the reason.

        Each arc consumes d_i = R_i / tan(θ_i/2) of its two edges. If an edge
        cannot hold what its corners ask for, the arcs would cross: those corners use
        options.overlap_fit_percent of the largest radius that fits. The same happens
        when an arc would cut through another side or a hole.
        """
        result = RoundingResult()
        pts = self.original_points
        n = len(pts)
        if n < 3:
            return list(pts), result

        # Step 1: compute tangent distance d_i for each active corner.
        tangent_d_nm: dict[int, float] = {}
        for i, vert in enumerate(pts):
            corner = self.corners[i]
            if not corner.enabled or corner.radius_mm <= 0:
                continue
            prev_xy = pts[(i - 1) % n]
            next_xy = pts[(i + 1) % n]
            distance = tangent_distance(prev_xy, vert, next_xy, mm_to_nm(corner.radius_mm))
            if distance > 0:
                tangent_d_nm[i] = distance

        # Step 2: compute how much fits on the edges where the arcs would cross.
        scales = fit_tangent_scales(pts, tangent_d_nm)
        fit_percent = self.options.overlap_fit_percent
        surroundings = Surroundings(pts, self.holes) if tangent_d_nm else None

        # Step 3: build the outline.
        new_outline: list = []
        for i, vert in enumerate(pts):
            corner = self.corners[i]
            if not corner.enabled:
                new_outline.append(vert)
                continue
            if corner.radius_mm <= 0:
                msg = "Radius must be greater than 0"
                result.corners_skipped += 1
                result.per_corner_status[corner.index] = msg
                new_outline.append(vert)
                continue
            prev_xy = pts[(i - 1) % n]
            next_xy = pts[(i + 1) % n]
            radius_nm = mm_to_nm(corner.radius_mm)
            reduced_status = None
            if i in scales:
                largest_nm = radius_nm * scales[i]
                radius_nm = largest_nm * fit_percent / 100.0
                reduced_status = (
                    f"Reduced: {nm_to_mm(radius_nm):.3f} mm "
                    f"({fit_percent:g}% of {nm_to_mm(largest_nm):.3f})"
                )

            def arc(radius):
                return round_corner(prev_xy, vert, next_xy, radius, self.options.max_error_nm)

            arc_pts, err = arc(radius_nm)
            if arc_pts and surroundings.blocks(i, arc_pts):
                largest_nm = largest_that_fits(radius_nm, lambda r: not surroundings.blocks(i, arc(r)[0]))
                # In whole µm, as it is read back: applying it again changes nothing.
                radius_nm = largest_nm * min(fit_percent, 99.9) / 100.0 // 1000 * 1000
                reduced_status = f"Reduced: {nm_to_mm(radius_nm):.3f} mm, {IN_THE_WAY}"
                arc_pts, err = arc(radius_nm)
                if nm_to_mm(radius_nm) < MIN_DETECTED_RADIUS_MM:
                    err = IN_THE_WAY.capitalize()
            if err is not None or not arc_pts:
                result.corners_skipped += 1
                result.per_corner_status[corner.index] = err or "Unknown error"
                new_outline.append(vert)
            else:
                new_outline.extend(arc_pts)
                result.corners_rounded += 1
                result.per_corner_status[corner.index] = reduced_status
                if reduced_status is not None:
                    result.corners_reduced += 1
        return new_outline, result

    def apply(self, accept_hatch_smoothing_loss: bool = False) -> RoundingResult:
        board = self._get_board()
        zone = self._require_unchanged_zone(board)
        self.options.validate()
        new_outline, result = self.compute_modified_outline()
        cleaned = dedupe_consecutive(new_outline)
        result.points_before = len(self.loaded_outline)
        result.points_after = len(self.loaded_outline)
        if cleaned == self.loaded_outline:
            return result

        attributes = read_unsendable_attributes(board, self.zone_uuid)
        if attributes.locked:
            raise ZoneLockedError("This zone is locked. Unlock it in the PCB editor and try again.")
        if attributes.hatch_smoothing and not accept_hatch_smoothing_loss:
            raise HatchSmoothingLossError(
                "Changing this zone will reset its hatch smoothing to none, because KiCad's API "
                "can't keep it. You can set it again in the zone's properties.\n\nChange the zone anyway?"
            )

        # It goes in the same send as the outline, so a single Ctrl+Z restores both.
        clear_fill(zone)
        write_outer_outline(zone, cleaned)
        commit_zone(board, zone)

        result.changed = True
        result.points_after = len(cleaned)
        requested_corners = len(self.original_points)
        applied = self.corners
        self._load_zone(self._require_loaded_zone(board))
        result.not_recognizable = len(self.corners) > requested_corners
        # What was not rounded keeps its radius, and a skipped corner
        # stays active so its reason is shown and can be fixed.
        if len(applied) == len(self.corners):
            for corner, before in zip(self.corners, applied):
                if not corner.enabled:
                    corner.radius_mm = before.radius_mm
                    corner.enabled = before.enabled
        return result

    def remove_rounding(self, accept_hatch_smoothing_loss: bool = False) -> RoundingResult:
        """Leaves the zone with sharp corners and remembers the radii to restore them."""
        self._require_unchanged_zone(self._get_board())
        saved = [(c.enabled, c.radius_mm) for c in self.corners]
        uuid = self.zone_uuid
        self.enable_all(False)
        try:
            result = self.apply(accept_hatch_smoothing_loss)
        except Exception:
            # Nothing was written: the table must keep showing the radii.
            if len(saved) == len(self.corners):
                for corner, (enabled, radius_mm) in zip(self.corners, saved):
                    corner.enabled = enabled
                    corner.radius_mm = radius_mm
            raise
        self._saved_rounding[uuid] = saved
        return result

    def restore_rounding(self) -> bool:
        """Reloads the zone and marks the radii from the last time they were removed.

        It does not write the zone: it stays in the preview until the next apply().
        Returns False if the zone no longer has the same number of corners.
        """
        saved = self._saved_rounding.get(self.zone_uuid)
        if not saved:
            return False
        self._load_zone(self._require_loaded_zone(self._get_board()))
        if len(saved) != len(self.corners):
            return False
        for corner, (enabled, radius_mm) in zip(self.corners, saved):
            corner.enabled = enabled
            corner.radius_mm = radius_mm
        return True
