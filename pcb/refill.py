"""Fills the zones after a change: all of them, only those it touches, or none."""
import time
from typing import Callable, Iterable

from kipy.errors import ApiError
from kipy.proto.board.board_types_pb2 import ZoneType
from kipy.proto.common.commands.editor_commands_pb2 import RunAction, RunActionResponse, RunActionStatus
from kipy.proto.common.envelope_pb2 import ApiStatusCode
from shapely.geometry.base import BaseGeometry

from .board_reader import polyset_area
from .footprints import read_groups
from .geometry import mm_to_nm

MODES = ("all", "touched", "none")
# What changes also moves the fill of the zones this close, whose clearance can be larger than that of the zone.
REACH = mm_to_nm(2)
MAX_SECONDS, POLL_SECONDS = 600.0, 0.25
FILL_SELECTED = "pcbnew.ZoneFiller.zoneFill"

# What changed: its layers, or None for all of them, and its shape in nm.
Changes = Iterable[tuple[Iterable[int] | None, BaseGeometry]]


def refill_after(board, result, mode: str, changes: Callable[[], Changes], progress=None) -> None:
    """Sets result.refilled or result.refill_error: the change is already on the board and B still refills it."""
    if mode not in MODES:
        raise ValueError(f"'{mode}' is not a way to refill the zones.")
    if mode == "none":
        return
    if progress:
        progress("Refilling zones...", can_cancel=False)
    try:
        if mode == "all":
            board.refill_zones(block=False)
            _wait(board)
            result.refilled = True
        else:
            zones = touched_zones(board, changes())
            if zones:
                _refill_only(board, zones)
            result.refilled = bool(zones)
    except Exception as e:
        result.refill_error = str(e) or type(e).__name__


def touched_zones(board, changes: Changes) -> list:
    changes = [(layers and set(layers), shape) for layers, shape in changes if not shape.is_empty]
    found = []
    for zone in board.get_zones():
        # KiCad updates the teardrops by itself.
        if zone.type not in (ZoneType.ZT_COPPER, ZoneType.ZT_GRAPHICAL):
            continue
        outline = polyset_area(zone.proto.outline)
        reach = max(REACH, zone.proto.copper_settings.clearance.value_nm)
        if any((layers is None or layers & set(zone.layers)) and outline.dwithin(shape, reach) for layers, shape in changes):
            found.append(zone)
    return found


def _refill_only(board, zones: list) -> None:
    """The API only refills all of them, but its action does it with the selected ones. The selection is given back."""
    selected = list(board.get_selection())
    board.clear_selection()
    try:
        board.add_to_selection(zones)
        command = RunAction()
        command.action = FILL_SELECTED
        try:
            status = board.client.send(command, RunActionResponse).status
        except IOError:
            _wait(board)  # It answers when it finishes, and it can take longer than the timeout.
        else:
            if status != RunActionStatus.RAS_OK:
                raise RuntimeError("KiCad did not refill them.")
    finally:
        board.clear_selection()
        if selected:
            board.add_to_selection(selected)


def _wait(board) -> None:
    """KiCad answers AS_BUSY while it fills, and the fill cannot be cancelled."""
    deadline = time.monotonic() + MAX_SECONDS
    while time.monotonic() < deadline:
        time.sleep(POLL_SECONDS)
        try:
            read_groups(board)  # Not a Ping: KiCad answers it even while busy.
            return
        except IOError:
            continue  # Transport timeout while KiCad is filling.
        except ApiError as e:
            if e.code != ApiStatusCode.AS_BUSY:
                raise
    raise TimeoutError("KiCad took too long to refill the zones.")
