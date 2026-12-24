import re
from dataclasses import dataclass

from kipy.proto.board.board_types_pb2 import BoardLayer, TeardropType
from kipy.proto.common.types import KiCadObjectType

from pcb.items import update_items

from .geometry import DEFAULT_MAX_ERROR_NM, flatten_arc


NOT_A_TEARDROP = (TeardropType.TDT_UNKNOWN, TeardropType.TDT_NONE)

_LOCKED = re.compile(r"\(locked\s+yes\)")
_HATCH_SMOOTHING = re.compile(r"\(hatch_smoothing_level\s+[1-9]\d*\)")


@dataclass
class UnsendableAttributes:
    """Attributes that KiCad erases when a zone is sent again through the API."""
    locked: bool = False
    hatch_smoothing: bool = False


def dedupe_consecutive(points: list) -> list:
    """Removes consecutive duplicate vertices (including the closing one)."""
    if not points:
        return points
    out = [points[0]]
    for p in points[1:]:
        if p != out[-1]:
            out.append(p)
    # Closing: if the last == first, remove it (the outline is already closed).
    if len(out) > 1 and out[-1] == out[0]:
        out.pop()
    return out


def read_outer_outline(zone) -> list:
    """Returns the vertices of the OUTER outline (no holes) as a list (x_nm, y_nm).

    A real arc arrives as a single node: it is converted to points, like the
    arcs this plugin generates, so it can be recognized as a rounded corner.
    """
    polygons = zone.proto.outline.polygons
    return _points_of(polygons[0].outline) if polygons else []


def read_holes(zone) -> list[list]:
    """The holes of the outline that read_outer_outline returns."""
    polygons = zone.proto.outline.polygons
    return [_points_of(hole) for hole in polygons[0].holes] if polygons else []


def _points_of(line) -> list:
    points: list = []
    for node in line.nodes:
        if node.HasField("arc"):
            arc = node.arc
            points.extend(flatten_arc(
                (arc.start.x_nm, arc.start.y_nm),
                (arc.mid.x_nm, arc.mid.y_nm),
                (arc.end.x_nm, arc.end.y_nm),
                DEFAULT_MAX_ERROR_NM,
            ))
        else:
            points.append((node.point.x_nm, node.point.y_nm))
    return dedupe_consecutive(points)


def write_outer_outline(zone, new_points_nm: list) -> None:
    """Replaces the nodes of the first outline in the local object; KiCad does not change yet.

    It edits the proto directly: the kipy Zone.outline setter would erase the
    holes and the other outlines.
    """
    cleaned = dedupe_consecutive([(int(x), int(y)) for x, y in new_points_nm])
    if len(cleaned) < 3:
        raise RuntimeError(f"Degenerate outline after removing duplicates ({len(cleaned)} points)")
    polygons = zone.proto.outline.polygons
    line = polygons[0].outline if polygons else polygons.add().outline
    line.ClearField("nodes")
    for x, y in cleaned:
        node = line.nodes.add()
        node.point.x_nm = x
        node.point.y_nm = y
    line.closed = True


def clear_fill(zone) -> None:
    """Clears the fill in the local object: editing the outline does not invalidate it by itself."""
    zone.proto.ClearField("filled_polygons")
    zone.proto.filled = False


def commit_zone(board, zone) -> None:
    """Without a commit: a single update is already one undo step."""
    update_items(board, [zone.proto], "KiCad did not accept the change to the zone, so nothing was changed.")


def zone_uuid(zone) -> str:
    return zone.id.value


def describe_zone(zone) -> str:
    """For example 'GND on F.Cu, B.Cu'."""
    layers = ", ".join(BoardLayer.Name(layer).removeprefix("BL_").replace("_", ".") for layer in zone.proto.layers)
    net = zone.proto.copper_settings.net.name if zone.proto.HasField("copper_settings") else ""
    return f"{net or 'No net'} on {layers}"


def zone_side(zone) -> str:
    """'front', 'back' or 'inner': the color of the zone in the preview."""
    layers = zone.proto.layers
    if BoardLayer.BL_F_Cu in layers:
        return "front"
    return "back" if BoardLayer.BL_B_Cu in layers else "inner"


def find_zone_by_uuid(board, uuid: str):
    """Returns the zone of the board with that UUID, or None if it is no longer there."""
    for zone in board.get_zones():
        if zone_uuid(zone) == uuid:
            return zone
    return None


def is_teardrop(zone) -> bool:
    return (zone.proto.WhichOneof("settings") == "copper_settings"
            and zone.proto.copper_settings.teardrop.type not in NOT_A_TEARDROP)


def get_selected_zones(board) -> list:
    """No rule areas or teardrops: KiCad regenerates the latter, and an edited outline would not last."""
    return [z for z in board.get_selection(KiCadObjectType.KOT_PCB_ZONE)
            if not z.is_rule_area() and not is_teardrop(z)]


def read_unsendable_attributes(board, uuid: str) -> UnsendableAttributes:
    """Reads from the board text what the zone proto does not expose.

    Both attributes come before the first (polygon. If that part is not found,
    it fails instead of assuming the zone can be written without losing anything.
    """
    text = board.get_as_string()
    uuid_at = text.find(f'(uuid "{uuid}")')
    start = text.rfind("(zone", 0, uuid_at) if uuid_at >= 0 else -1
    end = text.find("(polygon", uuid_at) if uuid_at >= 0 else -1
    if start < 0 or end < 0:
        raise RuntimeError("Could not read the zone's attributes from the PCB, so it was not changed.")
    header = text[start:end]
    return UnsendableAttributes(
        locked=_LOCKED.search(header) is not None,
        hatch_smoothing=_HATCH_SMOOTHING.search(header) is not None,
    )
