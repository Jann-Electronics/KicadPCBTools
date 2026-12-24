"""How much the board is rotated, and the saved views.

The angle is not saved: it comes from comparing each component with its orientation in the home
position. The places settle it when many were turned by hand. So it stays correct after a Ctrl+Z or after closing without saving.
Rotating around several points equals a single rotation around another one: that one is saved.
The data is the same as in the file of the SlimeKi Board Rotate plugin.
"""
from collections import defaultdict
from cmath import exp
from dataclasses import asdict, dataclass, field
from math import dist, radians
from statistics import median

from host.project_file import check_fields, is_number, read_section, write_sections
from pcb.geometry import mm_to_nm, nm_to_mm

from .rotation import Rotation, normalize

SECTION = "board-rotate"
FIXED = "fixed"
SAME_ANGLE = 0.005
SAME_PLACE_NM = 1000
MAX_TURNS = 50


@dataclass
class Saved:
    views: list[dict] = field(default_factory=list)  # {"name", "angle"}
    pivot: str = FIXED
    home: dict[str, float] = field(default_factory=dict)  # Component id to orientation.
    pivot_xy: list[float] | None = None  # mm
    home_xy: dict[str, list[float]] = field(default_factory=dict)  # Component id to place in mm.
    turns: list[dict] = field(default_factory=list)  # {"angle", "pivot"}, counted from home.


@dataclass
class Reading:
    angle: float
    agree: int
    known: int

    @property
    def clear(self) -> bool:
        return not self.known or self.agree * 2 > self.known


def same_angle(a: float, b: float) -> bool:
    return abs(normalize(a - b)) < SAME_ANGLE


def read_saved(folder: str) -> Saved:
    found = read_section(folder, SECTION, _check)
    return found[0] if found else Saved()


def write_saved(folder: str, saved: Saved) -> None:
    write_sections(folder, {SECTION: asdict(saved)})


def read_angle(footprints, saved: Saved) -> Reading:
    """The rotation shared by most components, unless some of them have not moved since a known one."""
    home = saved.home
    votes = defaultdict(list)
    for fp in footprints:
        if fp.id.value in home:
            turned = normalize(fp.orientation.value_degrees - home[fp.id.value])
            votes[round(turned, 2)].append(turned)
    if not votes:
        return Reading(0.0, 0, 0)
    # -180 and 180 are the same rotation.
    votes[180.0] += votes.pop(-180.0, [])
    known = sum(len(v) for v in votes.values())
    placed = _angle_by_place(footprints, saved)
    if placed is not None:
        return Reading(placed, known, known)
    best = max(votes.values(), key=len)
    angle = round(median(abs(t) if abs(abs(t) - 180) < SAME_ANGLE else t for t in best), 4)
    return Reading(angle, len(best), known)


def _angle_by_place(footprints, saved: Saved) -> float | None:
    """The saved rotation that explains where the components are, or None if none does."""
    known = [fp for fp in footprints if fp.id.value in saved.home and fp.id.value in saved.home_xy]
    best, angle = (0, 0), None
    for turn in [{"angle": 0.0, "pivot": [0.0, 0.0]}, *reversed(saved.turns)]:
        in_place = _in_place(known, saved, turn["angle"], turn["pivot"])
        untouched = sum(
            same_angle(fp.orientation.value_degrees - saved.home[fp.id.value], turn["angle"]) for fp in in_place)
        # Alone, a place proves little: a component on the turning point does not leave it.
        if (untouched or len(in_place) * 2 > len(known)) and (untouched, len(in_place)) > best:
            best, angle = (untouched, len(in_place)), turn["angle"]
    return angle


def _in_place(footprints, saved: Saved, angle: float, pivot) -> list:
    turned = rotation(angle, pivot)
    return [
        fp for fp in footprints if fp.id.value in saved.home_xy
        and dist(turned.point(*map(mm_to_nm, saved.home_xy[fp.id.value])), (fp.position.x_nm, fp.position.y_nm)) < SAME_PLACE_NM
    ]


def home_of(footprints, angle: float) -> dict[str, float]:
    """The orientation of each component at home, with the board rotated 'angle'."""
    return {fp.id.value: round(normalize(fp.orientation.value_degrees - angle), 4) for fp in footprints}


def places_of(footprints, angle: float, pivot) -> dict[str, list[float]]:
    """The place of each component at home, with the board rotated 'angle' around 'pivot'."""
    to_home = rotation(-angle, pivot)
    return {fp.id.value: [nm_to_mm(v) for v in to_home.point(fp.position.x_nm, fp.position.y_nm)] for fp in footprints}


def rotation(angle: float, pivot, quarters: int = 0) -> Rotation:
    return Rotation(angle, tuple(mm_to_nm(v) for v in pivot), quarters)


def find_pivot(footprints, saved: Saved, angle: float) -> list[float] | None:
    """Around which point the board was rotated. A Ctrl+Z may have gone back to an earlier rotation."""
    options = [t["pivot"] for t in reversed(saved.turns) if same_angle(t["angle"], angle)]
    if len(options) < 2:
        return options[0] if options else saved.pivot_xy
    return max(options, key=lambda pivot: len(_in_place(footprints, saved, angle, pivot)))


def joined_pivot(angle: float, pivot, target: float, around) -> list[float]:
    """The single centre that takes home to 'target', if from 'angle' it rotates around 'around'."""
    home = complex(*around) if same_angle(angle, 0) else _turn(complex(*around), complex(*pivot), -angle)
    factor = exp(-1j * radians(target))
    center = (complex(*around) - factor * home) / (1 - factor)
    return [round(center.real, 6), round(center.imag, 6)]


def remember_turn(saved: Saved, angle: float, pivot: list[float]) -> None:
    turn = {"angle": angle, "pivot": pivot}
    saved.turns = [*(t for t in saved.turns if t != turn), turn][-MAX_TURNS:]
    saved.pivot_xy = pivot


def _turn(point: complex, center: complex, degrees: float) -> complex:
    # KiCad Y grows downward: counterclockwise on screen has a negative sign.
    return center + (point - center) * exp(-1j * radians(degrees))


def _is_point(value) -> bool:
    return isinstance(value, list) and len(value) == 2 and all(map(is_number, value))


def _check(data) -> list[Saved]:
    if not isinstance(data, dict):
        raise ValueError("it is not valid.")
    views = [check_fields(v, {"name": str, "angle": float}, "a view") for v in data.get("views") or []]
    home = data.get("home") or {}
    if not isinstance(home, dict) or not all(is_number(v) for v in home.values()):
        raise ValueError("'home' is not valid.")
    pivot_xy = data.get("pivot_xy")
    if pivot_xy is not None and not _is_point(pivot_xy):
        raise ValueError("'pivot_xy' is not valid.")
    home_xy = data.get("home_xy") or {}
    if not isinstance(home_xy, dict) or not all(map(_is_point, home_xy.values())):
        raise ValueError("'home_xy' is not valid.")
    turns = [check_fields(t, {"angle": float, "pivot": list}, "a turn") for t in data.get("turns") or []]
    if not all(_is_point(t["pivot"]) for t in turns):
        raise ValueError("'turns' is not valid.")
    return [Saved(views, data.get("pivot") or FIXED, home, pivot_xy, home_xy, turns)]
