"""Rotates the whole board to an angle counted from its home position."""
import shapely
from kipy.proto.board.board_commands_pb2 import BoardOriginType
from kipy.proto.board.board_types_pb2 import (
    Arc,
    BoardGraphicShape,
    BoardText,
    BoardTextBox,
    Dimension,
    FootprintInstance,
    ReferenceImage,
    Track,
    Via,
    Zone,
)
from kipy.proto.common.commands.editor_commands_pb2 import GetItems, GetItemsResponse
from kipy.proto.common.types import KiCadObjectType as Kind
from shapely.geometry import Point

from host.errors import UserError
from pcb.board_reader import EDGE_CUTS, edge_geometry, footprint_items
from pcb.commits import commit
from pcb.geometry import board_area, mm_to_nm, nm_to_mm
from pcb.items import update_items
from pcb.outline import bounds_mm, svg_path
from pcb.pads import draw_pad, pads_in
from pcb.scene import track_paths
from pcb.snapshot import TrackData

from .contents import count_contents
from .home import (
    FIXED,
    find_pivot,
    home_of,
    joined_pivot,
    places_of,
    read_angle,
    read_saved,
    remember_turn,
    rotation,
    same_angle,
    write_saved,
)
from .rotation import Rotation, normalize, quarter_of
from .sides import straight_sides

TURNED = {
    Kind.KOT_PCB_FOOTPRINT: FootprintInstance,
    Kind.KOT_PCB_SHAPE: BoardGraphicShape,
    Kind.KOT_PCB_TEXT: BoardText,
    Kind.KOT_PCB_TEXTBOX: BoardTextBox,
    Kind.KOT_PCB_DIMENSION: Dimension,
    Kind.KOT_PCB_REFERENCE_IMAGE: ReferenceImage,
    Kind.KOT_PCB_TRACE: Track,
    Kind.KOT_PCB_ARC: Arc,
    Kind.KOT_PCB_VIA: Via,
    Kind.KOT_PCB_ZONE: Zone,
}
# The pivot falls on this step and, so, does the board grid at 0 and 180 degrees.
PIVOT_GRID_MM = 0.5

UNCLEAR = "The components do not agree on how much the board is turned. Set the current position as home first."


class BoardRotateManager:
    def __init__(self, get_board):
        """get_board returns the board open now; it is requested again on each operation."""
        self._get_board = get_board

    def read(self) -> dict:
        board = self._get_board()
        folder = board.get_project().path
        footprints = _read(board, Kind.KOT_PCB_FOOTPRINT)
        saved = read_saved(folder)
        reading = read_angle(footprints, saved)
        shapes, edges = _read_edges(board, footprints)
        pivot = find_pivot(footprints, saved, reading.angle)
        middle = _middle(edges, footprints, reading.angle, pivot)
        return {
            "folder": folder,
            "angle": reading.angle,
            "isClear": reading.clear,
            "hasComponents": bool(footprints),
            "homePivot": pivot or middle,
            "middle": middle,
            "grid": _origin(board, BoardOriginType.BOT_GRID),
            "drill": _origin(board, BoardOriginType.BOT_DRILL),
            "components": [_component(fp) for fp in footprints if _reference(fp) or pads_in(fp.definition.items)],
            "views": saved.views,
            "contents": count_contents(board, footprints, _read(board, Kind.KOT_PCB_TEXTBOX)),
            "sides": straight_sides(shapes, board_area(edges)),
            "outline": svg_path(edges),
            **_circle(edges or [Point(fp.position.x_nm, fp.position.y_nm) for fp in footprints]),
            "tracks": track_paths(_read_tracks(board)),
            "pads": [
                {**draw_pad(p), "id": p.id.value, "number": p.number, "component": fp.id.value}
                for fp in footprints for p in pads_in(fp.definition.items)
            ],
        }

    def angle(self) -> float:
        """Also 0 if unknown: it only serves to warn."""
        board = self._get_board()
        saved = read_saved(board.get_project().path)
        if not saved.home:
            return 0.0
        reading = read_angle(_read(board, Kind.KOT_PCB_FOOTPRINT), saved)
        return reading.angle if reading.clear and not same_angle(reading.angle, 0) else 0.0

    def turn(self, target: float, around: list[float] | None = None) -> int:
        """Rotated objects; 0 if the board was already at that angle.

        'around' is in mm, and without it the rotation is around the centre. Going home does not use it:
        the board always stays where it was.
        """
        target = round(normalize(target), 4)
        board = self._get_board()
        folder = _folder_of(board)
        items = {kind: _read(board, kind) for kind in TURNED}
        footprints = items[Kind.KOT_PCB_FOOTPRINT]
        if not footprints:
            raise UserError("The board needs at least one component, to know later how much it is turned.")
        saved = read_saved(folder)
        reading = read_angle(footprints, saved)
        if not reading.clear:
            raise UserError(UNCLEAR)
        if same_angle(target, reading.angle):
            return 0
        contents = count_contents(board, footprints, items[Kind.KOT_PCB_TEXTBOX])
        if contents["tuningPatterns"]:
            raise UserError("This board has length tuning patterns, and they would not turn with their tracks. "
                            "Ungroup them in KiCad first.")
        if contents["tiltedTextBoxes"]:
            raise UserError("This board has tilted text boxes, and KiCad's API would break them.")
        if saved.pivot != FIXED and not same_angle(reading.angle, 0):
            raise UserError("The old Board Rotate plugin turned this board around another point. "
                            "Turn it back to 0 degrees there first.")
        saved.pivot = FIXED
        pivot = find_pivot(footprints, saved, reading.angle)
        middle = _middle(_read_edges(board, footprints)[1], footprints, reading.angle, pivot)
        pivot = pivot or middle
        # New components, and those moved by hand, are brought up to date.
        saved.home |= home_of(footprints, reading.angle)
        saved.home_xy |= places_of(footprints, reading.angle, pivot)
        if same_angle(target, 0):
            around = pivot
        else:
            around = around or middle
            remember_turn(saved, target, joined_pivot(reading.angle, pivot, target, around))

        turn = rotation(target - reading.angle, around, quarter_of(target) - quarter_of(reading.angle))
        turned = [item for group in items.values() for item in group]
        for item in turned:
            turn.turn(item)
        # Before rotating: the file describes home, which does not change if something fails later.
        write_saved(folder, saved)
        with commit(board, "Rotate Board"):
            update_items(board, turned, "KiCad did not accept part of the turned board, so nothing was changed.")
        return len(turned)

    def set_home(self) -> None:
        """The current position becomes 0 degrees."""
        board = self._get_board()
        folder = _folder_of(board)
        footprints = _read(board, Kind.KOT_PCB_FOOTPRINT)
        saved = read_saved(folder)
        # With this centre it is still possible to go back if undo reaches the previous position.
        saved.pivot_xy = find_pivot(footprints, saved, read_angle(footprints, saved).angle)
        saved.pivot = FIXED
        saved.home |= home_of(footprints, 0)
        saved.home_xy = places_of(footprints, 0, (0, 0))
        saved.turns = []
        write_saved(folder, saved)

    def save_views(self, folder: str, views: list[dict]) -> None:
        """'folder' is the one of the project the views came from: KiCad may have switched to another."""
        saved = read_saved(folder)
        saved.views = [{"name": str(v["name"]), "angle": float(v["angle"])} for v in views]
        write_saved(folder, saved)


def _folder_of(board) -> str:
    folder = board.get_project().path
    if not folder:
        raise UserError("Save the board first: its home position is kept next to the project.")
    return folder


def _read(board, kind) -> list:
    command = GetItems()
    command.header.document.CopyFrom(board.document)
    command.types.append(kind)
    messages = []
    for item in board.client.send(command, GetItemsResponse).items:
        message = TURNED[kind]()
        if item.Unpack(message):
            messages.append(message)
    return messages


def _read_edges(board, footprints) -> tuple[list, list]:
    """The edge drawings, and the same ones as geometry in nm."""
    drawings = _read(board, Kind.KOT_PCB_SHAPE) + footprint_items(footprints)["BoardGraphicShape"]
    shapes = [d.shape for d in drawings if d.layer == EDGE_CUTS]
    return shapes, [e for e in map(edge_geometry, shapes) if e is not None]


def _circle(shapes: list) -> dict:
    """Where the board fits at any rotation, in mm."""
    if not shapes:
        return {"center": [0, 0], "radius": 10}
    hull = shapely.convex_hull(shapely.union_all(shapes))
    middle = hull.centroid
    return {"center": [nm_to_mm(middle.x), nm_to_mm(middle.y)],
            "radius": max(nm_to_mm(shapely.hausdorff_distance(middle, hull)), 10)}


def _read_tracks(board) -> list[TrackData]:
    return [
        TrackData((t.start.x_nm, t.start.y_nm), (t.end.x_nm, t.end.y_nm), t.width.value_nm, 0,
                  mid=(t.mid.x_nm, t.mid.y_nm) if isinstance(t, Arc) else None, layer=t.layer)
        for t in _read(board, Kind.KOT_PCB_TRACE) + _read(board, Kind.KOT_PCB_ARC)
    ]


def _origin(board, kind) -> list[float]:
    origin = board.get_origin(kind)
    return [nm_to_mm(origin.x), nm_to_mm(origin.y)]


def _reference(footprint) -> str:
    return footprint.reference_field.text.text.text


def _component(footprint) -> dict:
    """The rectangle around its pads, turned as in SVG: the origin of a connector is often its pin 1. Without reference or pads it is only a drawing."""
    place = footprint.position.x_nm, footprint.position.y_nm
    angle = footprint.orientation.value_degrees
    straight, back = Rotation(-angle, place), Rotation(angle, place)
    corners, width, height = [], 0, 0
    for pad in map(draw_pad, pads_in(footprint.definition.items)):
        x, y = mm_to_nm(pad["x"]), mm_to_nm(pad["y"])
        # draw_pad gives the angle as an SVG uses it, the opposite of KiCad.
        tilt = Rotation(-pad["angle"], (x, y))
        dx, dy = mm_to_nm(pad["width"] / 2), mm_to_nm(pad["height"] / 2)
        corners += [straight.point(*tilt.point(x + i * dx, y + j * dy)) for i in (-1, 1) for j in (-1, 1)]
    if corners:
        xs, ys = zip(*corners)
        width, height = max(xs) - min(xs), max(ys) - min(ys)
        place = back.point((min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2)
    return {"id": footprint.id.value, "name": _reference(footprint) or "No reference", "x": nm_to_mm(place[0]), "y": nm_to_mm(place[1]),
            "width": nm_to_mm(width), "height": nm_to_mm(height), "angle": -angle}


def _middle(edges: list, footprints: list, angle: float, pivot) -> list[float] | None:
    """The board centre. It is rounded as if it were at home, so it does not change on each rotation."""
    if edges:
        area = board_area(edges)
        if area is not None:
            x, y = area.centroid.x, area.centroid.y
        else:
            x0, y0, x1, y1 = bounds_mm(edges)
            x, y = mm_to_nm((x0 + x1) / 2), mm_to_nm((y0 + y1) / 2)
    elif footprints:
        x, y = footprints[0].position.x_nm, footprints[0].position.y_nm
    else:
        return None
    pivot = pivot or (nm_to_mm(x), nm_to_mm(y))
    if edges:
        home = rotation(-angle, pivot).point(x, y)
        # The nm left by a rotation must not decide which way it rounds.
        rounded = [round(round(nm_to_mm(v), 3) / PIVOT_GRID_MM) * PIVOT_GRID_MM for v in home]
        x, y = rotation(angle, pivot).point(*map(mm_to_nm, rounded))
    return [nm_to_mm(x), nm_to_mm(y)]
