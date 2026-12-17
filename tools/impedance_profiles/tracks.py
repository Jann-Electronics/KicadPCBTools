"""Routed tracks of a class: how they measure and how to change their width and gap."""
from collections import defaultdict

from kipy.board_types import ArcTrack, Track
from kipy.geometry import Vector2
from kipy.proto.board.board_types_pb2 import BoardLayer
from kipy.proto.common.commands.editor_commands_pb2 import (
    CreateItems,
    CreateItemsResponse,
    ItemStatusCode,
    UpdateItems,
    UpdateItemsResponse,
)

from host.errors import UserError
from pcb.commits import commit
from pcb.footprints import add_to_selection
from pcb.geometry import mm_to_nm

from .board_settings import mm, read_net_classes
from .pairs import Coupling, Path, couple, spread

# Farther apart than this, in track widths, two tracks barely couple.
MAX_GAP_WIDTHS = 3


class LayerTracks:
    """The tracks of the class on a layer, with their partner if they run as a pair."""

    def __init__(self, tracks: list, pair: bool, class_gap: int):
        self.tracks = tracks
        self.paths = [Path(t.net.name, _xy(t.start), _xy(t.end), t.width, _xy(t.mid) if isinstance(t, ArcTrack) else None)
                      for t in tracks]
        self.couplings: dict[int, Coupling] = (
            couple(self.paths, lambda width: max(MAX_GAP_WIDTHS * width, 2 * class_gap)) if pair else {})

    def gap(self, index: int) -> float | None:
        """Gap to the partner in mm, to the micron. None if the track runs alone."""
        coupling = self.couplings.get(index)
        if not coupling:
            return None
        other = self.paths[coupling.partners[0]].width
        return round((coupling.distance - (self.paths[index].width + other) / 2) / 1e6, 3)


def read_widths(board, name: str, field: str) -> list[dict]:
    """How many tracks of the class there are of each width and gap on each layer, in mm."""
    found = []
    for layer, here in sorted(_layers_of(board, name, field).items()):
        groups = defaultdict(list)
        for index, path in enumerate(here.paths):
            groups[mm(path.width), here.gap(index)].append(path.length)
        # Those that run alone, at the end.
        for (width, gap), lengths in sorted(groups.items(), key=lambda g: (g[0][1] is None, g[0][0], g[0][1] or 0)):
            found.append({"layer": BoardLayer.Name(layer), "width": width, "gap": gap,
                          "count": len(lengths), "length": round(sum(lengths) / 1e6, 2)})
    return found


def select(board, name: str, field: str, group: dict | None) -> int:
    """Selects in KiCad the tracks of the class, or only those of {"layer", "width", "gap"}. Returns how many."""
    ids = []
    for layer, here in _layers_of(board, name, field).items():
        for index, path in enumerate(here.paths):
            if group is None or (BoardLayer.Name(layer), mm(path.width), here.gap(index)) == (group["layer"], group["width"], group["gap"]):
                ids.append(here.tracks[index].id)
    board.clear_selection()
    if ids:
        add_to_selection(board, ids)
    return len(ids)


def resize(board, name: str, field: str, changes: list[dict]) -> tuple[int, int]:
    """Each change is {"layer", "width", "gap", "toWidth", "toGap"}, with the gaps as None if not in a pair.

    Returns how many tracks changed and how many stayed the same because there was no way to move them.
    """
    if not all(c["toWidth"] > 0 and (c["gap"] is None or c["toGap"] > 0) for c in changes):
        raise UserError("Widths and gaps must be greater than zero.")
    wanted = {(BoardLayer.Value(c["layer"]), c["width"], c["gap"]): c for c in changes}
    layers = {
        layer: (here, {i: wanted[key] for i, path in enumerate(here.paths) if (key := (layer, mm(path.width), here.gap(i))) in wanted})
        for layer, here in _layers_of(board, name, field).items()
    }
    fixed = _fixed_points(board) if any(c["gap"] is not None for c in changes) else set()
    updated, joints, resized, stuck = [], [], 0, 0
    for here, chosen in layers.values():
        widths = {i: mm_to_nm(change["toWidth"]) for i, change in chosen.items()}
        centres = {}
        for i, change in chosen.items():
            if i in here.couplings:
                other = here.couplings[i].partners[0]
                centres[i] = (widths[i] + widths.get(other, here.paths[other].width)) / 2 + mm_to_nm(change["toGap"])
        moves = spread(here.paths, here.couplings, centres, fixed)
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
            _send(board, UpdateItems(), updated, UpdateItemsResponse, "updated_items")
            if joints:
                _send(board, CreateItems(), joints, CreateItemsResponse, "created_items")
    return resized, stuck


def _send(board, command, items: list, response_type, field: str) -> None:
    command.header.document.CopyFrom(board.document)
    for item in items:
        command.items.add().Pack(item.proto)
    results = getattr(board.client.send(command, response_type), field)
    if len(results) != len(items) or any(r.status.code != ItemStatusCode.ISC_OK for r in results):
        raise RuntimeError("KiCad did not accept the new tracks, so no track was changed.")


def _joint(beside: Track, start, end) -> Track:
    joint = Track()
    joint.proto.net.CopyFrom(beside.proto.net)
    joint.layer, joint.width = beside.layer, beside.width
    joint.start, joint.end = Vector2.from_xy(*start), Vector2.from_xy(*end)
    return joint


def _fixed_points(board) -> set:
    return {(item.net.name, _xy(item.position)) for item in (*board.get_pads(), *board.get_vias())}


def _xy(point) -> tuple[int, int]:
    return point.x, point.y


def _layers_of(board, name: str, field: str) -> dict[int, LayerTracks]:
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
    gaps = [c["pairGap"] for c in classes if c["name"] in (name, "Default") and c["pairGap"] is not None]
    class_gap = mm_to_nm(gaps[0]) if gaps else 0
    return {layer: LayerTracks(here, field == "pairWidth", class_gap) for layer, here in layers.items()}


def _owner(found, classes: list[dict], name: str, field: str) -> str | None:
    """The class a net takes the width from. A net may have several, and the first one that defines it wins."""
    names = set(found.constituents or [found.name])
    return next((c["name"] for c in classes if c["name"] in names and (c["name"] == name or c[field] is not None)), None)
