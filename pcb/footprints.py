"""Footprints and groups as protobuf messages.

kipy's wrappers raise on any footprint with a child type they do not know, such as a
reference point, and its get_groups and update_items wrap footprints too.
"""
import re

from kipy.proto.board.board_types_pb2 import FootprintInstance, Group
from kipy.proto.common.commands.editor_commands_pb2 import (
    AddToSelection,
    GetItems,
    GetItemsResponse,
    GetSelection,
    SelectionResponse,
)
from kipy.proto.common.types import KiCadObjectType

from .items import update_items

# At one tab, a footprint or any other item of the board; at two, what belongs to it.
_FOOTPRINT_PARTS = re.compile(r'^\t(?:(\()|\t\(uuid "([^"]+)"|\t(\(group) )', re.MULTILINE)


def _command(board, command_type):
    command = command_type()
    command.header.document.CopyFrom(board.document)
    return command


def _unpack(items, message_type) -> list:
    messages = []
    for item in items:
        message = message_type()
        if item.Unpack(message):
            messages.append(message)
    return messages


def read_footprints(board) -> list[FootprintInstance]:
    command = _command(board, GetItems)
    command.types.append(KiCadObjectType.KOT_PCB_FOOTPRINT)
    return _unpack(board.client.send(command, GetItemsResponse).items, FootprintInstance)


def read_selected_footprints(board) -> list[FootprintInstance]:
    command = _command(board, GetSelection)
    command.types.append(KiCadObjectType.KOT_PCB_FOOTPRINT)
    return _unpack(board.client.send(command, SelectionResponse).items, FootprintInstance)


def read_groups(board) -> list[Group]:
    command = _command(board, GetItems)
    command.types.append(KiCadObjectType.KOT_PCB_GROUP)
    return _unpack(board.client.send(command, GetItemsResponse).items, Group)


def footprints_with_groups(board) -> set[str]:
    """Ids of the footprints with groups inside. The API does not list those groups and loses them on an update."""
    found = set()
    uid, grouped = "", False
    for item, own_uid, group in _FOOTPRINT_PARTS.findall(board.get_as_string()):
        if item:
            uid, grouped = "", False
            continue
        uid, grouped = own_uid or uid, grouped or bool(group)
        if uid and grouped:
            found.add(uid)
    return found


def update_footprints(board, footprints: list[FootprintInstance]) -> None:
    """Inside a commit, so a rejection leaves the board as it was."""
    update_items(board, footprints, "KiCad did not accept the change to the components, so nothing was changed.")


def select_footprints(board, footprints: list[FootprintInstance]) -> None:
    add_to_selection(board, [fp.id for fp in footprints])


def add_to_selection(board, ids: list) -> None:
    """Updating a footprint removes it and its pads from the selection."""
    command = _command(board, AddToSelection)
    command.items.extend(ids)
    board.client.send(command, SelectionResponse)
