"""Footprints and groups as protobuf messages.

kipy's wrappers raise on any footprint with a child type they do not know, such as a
reference point, and its get_groups and update_items wrap footprints too.
"""
from kipy.proto.board.board_types_pb2 import FootprintInstance, Group
from kipy.proto.common.commands.editor_commands_pb2 import (
    AddToSelection,
    GetItems,
    GetItemsResponse,
    GetSelection,
    ItemStatusCode,
    SelectionResponse,
    UpdateItems,
    UpdateItemsResponse,
)
from kipy.proto.common.types import KiCadObjectType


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


def update_footprints(board, footprints: list[FootprintInstance]) -> None:
    """Inside a commit, so a rejection leaves the board as it was."""
    command = _command(board, UpdateItems)
    for footprint in footprints:
        command.items.add().Pack(footprint)
    results = board.client.send(command, UpdateItemsResponse).updated_items
    if len(results) != len(footprints) or any(r.status.code != ItemStatusCode.ISC_OK for r in results):
        raise RuntimeError("KiCad did not accept the change to the components, so nothing was changed.")


def select_footprints(board, footprints: list[FootprintInstance]) -> None:
    add_to_selection(board, [fp.id for fp in footprints])


def add_to_selection(board, ids: list) -> None:
    """Updating a footprint removes it and its pads from the selection."""
    command = _command(board, AddToSelection)
    command.items.extend(ids)
    board.client.send(command, SelectionResponse)
