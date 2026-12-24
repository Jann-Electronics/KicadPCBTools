from dataclasses import dataclass, field


@dataclass
class CornerSpec:
    """Editable state of an outline corner."""
    index: int                  # vertex index in the original outline
    x_nm: int                   # X position in nm (not editable, info)
    y_nm: int                   # Y position in nm
    interior_angle_deg: float   # interior angle in degrees (info)
    enabled: bool = False       # whether this corner is rounded
    radius_mm: float = 1.0      # rounding radius in mm


@dataclass
class RoundingOptions:
    max_error_um: float = 1.0   # maximum distance between the ideal arc and its chords
    # If an arc does not fit, its radius is this % of the largest that fits. Below 100
    # a straight segment remains between arcs, and the zone can still be recognized.
    overlap_fit_percent: float = 90.0

    @property
    def max_error_nm(self) -> float:
        return self.max_error_um * 1000.0

    def validate(self) -> None:
        if self.max_error_um <= 0:
            raise ValueError("Max error must be greater than 0")
        if not 0 < self.overlap_fit_percent <= 100:
            raise ValueError("Overlap fit must be greater than 0 and at most 100%")


@dataclass
class RoundingResult:
    corners_rounded: int = 0
    corners_skipped: int = 0
    corners_reduced: int = 0    # rounded with a smaller radius than requested, so they fit
    # By corner index: failure or reduction in short text, or None if OK / disabled.
    per_corner_status: dict = field(default_factory=dict)
    changed: bool = False       # whether the zone outline was written
    points_before: int = 0
    points_after: int = 0
    # The written outline cannot be recognized as rounded when reloaded.
    not_recognizable: bool = False
    refilled: bool = False
    refill_error: str = ""
