"""Routed tracks of a class: how they measure and how to change their width and gap."""
import re
from collections import defaultdict

import shapely
from kipy.board_types import ArcTrack, Track
from kipy.geometry import Vector2
from kipy.proto.board.board_types_pb2 import BoardLayer
from kipy.proto.common.types import KIID
from shapely.geometry import LineString, Point

from host.errors import UserError
from pcb.board_reader import pad_shapes
from pcb.commits import commit
from pcb.footprints import add_to_selection
from pcb.geometry import mm_to_nm
from pcb.items import create_items, update_items

from .board_settings import mm, read_net_classes
from .pairs import Coupling, Path, couple, spread

# Farther apart than this, in track widths, two tracks barely couple.
MAX_GAP_WIDTHS = 3
# The API does not show the length tuning patterns, so they come from the board text.
_PATTERN = re.compile(r"^\t\(generated\b.*?^\t\)", re.MULTILINE | re.DOTALL)
_MEMBERS = re.compile(r"\(members([^)]*)\)")
# Part of a track inside the pads and vias of its net that makes it only a way out of them.
WITHIN = 0.5
REFUSED = "KiCad did not accept the new tracks, so no track was changed."


class LayerTracks:
    """The tracks of the class on a layer, with their partner if they run as a pair."""

    def __init__(self, tracks: list, pair: bool, class_gap: int, tuned: set[str], copper: dict):
        self.tracks = tracks
        self.paths = [Path(t.net.name, xy(t.start), xy(t.end), t.width, xy(t.mid) if isinstance(t, ArcTrack) else None)
                      for t in tracks]
        self.couplings: dict[int, Coupling] = (
            couple(self.paths, lambda width: max(MAX_GAP_WIDTHS * width, 2 * class_gap),
                   {i for i, path in enumerate(self.paths) if _is_within(path, copper.get(path.net))}) if pair else {})
        self.locked = self._with_partners(i for i, t in enumerate(tracks) if t.locked)
        self.tuned = self._with_partners(i for i, t in enumerate(tracks) if t.id.value in tuned) - self.locked

    def _with_partners(self, indexes) -> set[int]:
        """Changing only one side of a pair would leave it with another gap."""
        found, pending = set(), list(indexes)
        while pending:
            index = pending.pop()
            if index not in found:
                found.add(index)
                pending += self.couplings[index].partners if index in self.couplings else []
        return found

    def gap(self, index: int) -> float | None:
        """Gap to the partner in mm, to the micron. None if the track runs alone."""
        coupling = self.couplings.get(index)
        if not coupling:
            return None
        other = self.paths[coupling.partners[0]].width
        return round((coupling.distance - (self.paths[index].width + other) / 2) / 1e6, 3)


def read_widths(board, name: str, field: str) -> list[dict]:
    """How many tracks of the class there are of each width and gap on each layer, in mm.

    'locked' and 'tuned' are how many of them are locked or in a length tuning pattern, or paired with one that is.
    """
    found = []
    for layer, here in sorted(_layers_of(board, name, field).items()):
        groups = defaultdict(list)
        for index, path in enumerate(here.paths):
            groups[mm(path.width), here.gap(index)].append(index)
        # Those that run alone, at the end.
        for (width, gap), own in sorted(groups.items(), key=lambda g: (g[0][1] is None, g[0][0], g[0][1] or 0)):
            found.append({"layer": BoardLayer.Name(layer), "width": width, "gap": gap,
                          "count": len(own), "length": round(sum(here.paths[i].length for i in own) / 1e6, 2),
                          "locked": len(here.locked.intersection(own)), "tuned": len(here.tuned.intersection(own))})
    return found


def select(board, name: str, field: str, group: dict | None) -> int:
    """Selects in KiCad the tracks of the class, or only those of {"layer", "width", "gap"}. Returns how many."""
    ids = []
    for layer, here in _layers_of(board, name, field).items():
        for index, path in enumerate(here.paths):
            if group is None or (BoardLayer.Name(layer), mm(path.width), here.gap(index)) == (group["layer"], group["width"], group["gap"]):
                ids.append(here.tracks[index].id.value)
    select_ids(board, ids)
    return len(ids)


def select_ids(board, ids: list[str]) -> None:
    board.clear_selection()
    if ids:
        add_to_selection(board, [KIID(value=uid) for uid in ids])


def resize(board, name: str, field: str, changes: list[dict], tuned: bool = False) -> tuple[int, int]:
    """Each change is {"layer", "width", "gap", "toWidth", "toGap"}, with the gaps as None if not in a pair.

    Locked tracks do not change, nor those of length tuning patterns without 'tuned'.

    Returns how many tracks changed and how many stayed the same because there was no way to move them.
    """
    if not all(c["toWidth"] > 0 and (c["gap"] is None or c["toGap"] > 0) for c in changes):
        raise UserError("Widths and gaps must be greater than zero.")
    wanted = {(BoardLayer.Value(c["layer"]), c["width"], c["gap"]): c for c in changes}
    fixed = _fixed_points(board) if any(c["gap"] is not None for c in changes) else set()
    updated, joints, resized, stuck = [], [], 0, 0
    for layer, here in _layers_of(board, name, field).items():
        still = here.locked if tuned else here.locked | here.tuned
        chosen = {i: wanted[key] for i, path in enumerate(here.paths)
                  if i not in still and (key := (layer, mm(path.width), here.gap(i))) in wanted}
        ends = {(here.paths[i].net, end) for i in still for end in (here.paths[i].start, here.paths[i].end)}
        widths = {i: mm_to_nm(change["toWidth"]) for i, change in chosen.items()}
        centres = {}
        for i, change in chosen.items():
            if i in here.couplings:
                other = here.couplings[i].partners[0]
                centres[i] = (widths[i] + widths.get(other, here.paths[other].width)) / 2 + mm_to_nm(change["toGap"])
        moves = spread(here.paths, here.couplings, centres, fixed | ends, widths)
        stuck += len(moves.stuck)
        for i in moves.stuck:
            del widths[i]
        resized += len(widths)
        for i in sorted(widths.keys() | moves.points.keys()):
            track = here.tracks[i]
            track.width = widths.get(i, track.width)
            if i in moves.points:
                start, mid, end = moves.points[i]
                track.start, track.end = Vector2.from_xy(*start), Vector2.from_xy(*end)
                if mid:
                    track.mid = Vector2.from_xy(*mid)
            updated.append(track)
        joints += [_joint(here.tracks[i], start, end) for i, start, end in moves.joints]
    if updated:
        with commit(board, "Resize Tracks"):
            update_items(board, [t.proto for t in updated], REFUSED)
            if joints:
                create_items(board, [t.proto for t in joints], REFUSED)
    return resized, stuck


def _joint(beside: Track, start, end) -> Track:
    joint = Track()
    joint.proto.net.CopyFrom(beside.proto.net)
    joint.layer, joint.width = beside.layer, beside.width
    joint.start, joint.end = Vector2.from_xy(*start), Vector2.from_xy(*end)
    return joint


def _is_within(path: Path, copper) -> bool:
    if copper is None or path.start == path.end:
        return False
    line = LineString([p for p in (path.start, path.mid, path.end) if p])
    return line.intersection(copper).length > WITHIN * line.length


def _copper_of(board, nets: set[str], layers) -> dict[int, dict[str, object]]:
    """The pads and vias of some nets, by layer and net."""
    vias = [(v.net.name, Point(xy(v.position)).buffer(v.diameter / 2)) for v in board.get_vias() if v.net.name in nets]
    pads = {p.id.value: p for p in board.get_pads() if p.net.name in nets}
    found = {}
    for layer in layers:
        parts = defaultdict(list)
        ids = [p.id for p in pads.values() if layer in p.proto.pad_stack.layers]
        for net, area in [*vias, *((pads[uid].net.name, area) for uid, area in pad_shapes(board, ids, layer).items())]:
            parts[net].append(area)
        found[layer] = {net: shapely.union_all(areas) for net, areas in parts.items()}
    return found


def _fixed_points(board) -> set:
    return {(item.net.name, xy(item.position)) for item in (*board.get_pads(), *board.get_vias())}


def xy(point) -> tuple[int, int]:
    return point.x, point.y


def tracks_of_class(board, name: str, field: str) -> dict[int, list]:
    """By layer."""
    tracks = [t for t in board.get_tracks() if t.net.name]
    nets = {t.net.name: t.net for t in tracks}
    if not nets:
        return {}
    classes = read_net_classes(board)
    owners = {net: _owner(found, classes, name, field) for net, found in board.get_netclass_for_nets(list(nets.values())).items()}
    layers = defaultdict(list)
    for track in tracks:
        if owners.get(track.net.name) == name:
            layers[track.layer].append(track)
    return layers


def _layers_of(board, name: str, field: str) -> dict[int, LayerTracks]:
    layers = tracks_of_class(board, name, field)
    if not layers:
        return {}
    classes = read_net_classes(board)
    tuned = {uid for pattern in _PATTERN.findall(board.get_as_string())
             for members in _MEMBERS.findall(pattern) for uid in re.findall(r'"([^"]+)"', members)}
    gaps = [c["pairGap"] for c in classes if c["name"] in (name, "Default") and c["pairGap"] is not None]
    class_gap = mm_to_nm(gaps[0]) if gaps else 0
    is_pair = field == "pairWidth"
    copper = _copper_of(board, {t.net.name for here in layers.values() for t in here}, layers) if is_pair else {}
    return {layer: LayerTracks(here, is_pair, class_gap, tuned, copper.get(layer, {})) for layer, here in layers.items()}


def _owner(found, classes: list[dict], name: str, field: str) -> str | None:
    """The class a net takes the width from. A net may have several, and the first one that defines it wins."""
    names = set(found.constituents or [found.name])
    return next((c["name"] for c in classes if c["name"] in names and (c["name"] == name or c[field] is not None)), None)
