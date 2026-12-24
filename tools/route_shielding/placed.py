"""What each shield had around it when it was placed: it tells what changed since then."""
import math
from dataclasses import dataclass

import numpy as np
import shapely
from shapely.geometry import MultiPoint

from host.project_file import check_fields, check_list, has_section, read_section, write_sections
from pcb.geometry import XY, mm_to_nm
from pcb.scene import track_line
from pcb.snapshot import BoardSnapshot, TrackData, ViaData
from tools.via_storage import MAX_GROUPS

SECTION = "route-shielding-placed"
VERSION = 1
# Turning the board rounds the positions.
SAME_PLACE_NM = mm_to_nm(0.01)
# Of the pitch, to each side of a via: a bit more than half, so that the vias of a wall leave nothing between them.
COVERED = 0.6
SAMPLES = 10


@dataclass
class Placed:
    places: dict[str, XY | None]  # By via. None if it was already away from the track when it was first seen.
    nets: list[str]               # Of the shielded tracks.
    others: list[str] | None = None  # The tracks of those nets that were left out, or None if it is not known.
    bare: float = 0.0             # Length of those nets without vias beside it, in mm.


def _check(data) -> dict[str, Placed]:
    groups = {}
    for group in check_list(data, "groups", VERSION):
        fields = {"id": str, "places": dict, "nets": list, "others": list, "bare": float}
        group = check_fields(group, fields, "a shield", {"others"})
        try:
            places = {uid: at and tuple(int(v) for v in at.split()) for uid, at in group["places"].items()}
        except (AttributeError, ValueError):
            places = {"": ()}
        names = [*group["nets"], *(group["others"] or [])]
        if any(at is not None and len(at) != 2 for at in places.values()) or not all(isinstance(n, str) for n in names):
            raise ValueError("the places of a shield are not valid.")
        groups[group["id"]] = Placed(places, group["nets"], group["others"], group["bare"])
    return groups


def read_placed(folder: str) -> dict[str, Placed]:
    return dict(read_section(folder, SECTION, _check)) if folder and has_section(folder, SECTION) else {}


def save_placed(folder: str, shields: dict[str, Placed]) -> None:
    saved = read_placed(folder)
    for uid in shields:
        saved.pop(uid, None)
    kept = list({**saved, **shields}.items())[-MAX_GROUPS:]
    write_sections(folder, {SECTION: {"version": VERSION, "groups": [
        {"id": uid, "nets": p.nets, "others": p.others, "bare": round(p.bare, 3),
         "places": {via: at and f"{at[0]} {at[1]}" for via, at in p.places.items()}}
        for uid, p in kept
    ]}})


def places_now(places: dict[str, XY | None], vias: list[ViaData]) -> dict[str, XY]:
    """Where each via would be if the group had only been moved, turned or flipped as a whole."""
    known = {uid: complex(*at) for uid, at in places.items() if at is not None}
    shared = [via for via in vias if via.id in known]
    if len(shared) < 2:
        return {uid: (round(z.real), round(z.imag)) for uid, z in known.items()}
    before = np.array([known[via.id] for via in shared])
    after = np.array([complex(*via.position) for via in shared])
    best = (int((abs(before - after) <= SAME_PLACE_NM).sum()), False, 1, 0)
    picks = np.unique(np.linspace(0, len(shared) - 1, SAMPLES).astype(int))
    for i in picks:
        for j in {*picks, int(abs(before - before[i]).argmax())} - {i}:
            if best[0] == len(shared):
                break
            for is_flipped in (False, True):
                old = before.conj() if is_flipped else before
                a, b = old[j] - old[i], after[j] - after[i]
                if not a or not b or abs(abs(a) - abs(b)) > SAME_PLACE_NM:
                    continue
                turn = b / a / abs(b / a)
                shift = after[i] - old[i] * turn
                count = int((abs(old * turn + shift - after) <= SAME_PLACE_NM).sum())
                if count > best[0]:
                    best = count, is_flipped, turn, shift
    _, is_flipped, turn, shift = best
    moved = {uid: (z.conjugate() if is_flipped else z) * turn + shift for uid, z in known.items()}
    return {uid: (round(z.real), round(z.imag)) for uid, z in moved.items()}


def moved_by_hand(placed: Placed, now: dict[str, XY], vias: list[ViaData]) -> set[str]:
    """The vias someone moved, or added to the group: they are where they are on purpose."""
    return {via.id for via in vias if via.id not in placed.places
            or via.id in now and math.dist(via.position, now[via.id]) > SAME_PLACE_NM}


def tracks_of(snapshot: BoardSnapshot, nets: list[str]) -> list[TrackData]:
    return [t for t in snapshot.tracks if t.net in nets]


def bare_length(tracks: list[TrackData], points: list[XY], gap_nm: int, pitch_nm: int) -> float:
    """Length of the tracks without a via beside it, in mm. gap_nm goes from the edge of the track to the center of the via."""
    vias = MultiPoint(points)
    bare = 0.0
    for width in {t.width for t in tracks}:
        lines = shapely.union_all([track_line(t) for t in tracks if t.width == width])
        reach = math.hypot(width / 2 + gap_nm, COVERED * pitch_nm)
        bare += (lines.difference(vias.buffer(reach)) if points else lines).length
    return bare / 1e6
