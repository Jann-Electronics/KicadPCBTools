"""Footprints and groups as protobuf messages.

kipy's wrappers raise on any footprint with a child type they do not know, such as a
reference point, and its get_groups and update_items wrap footprints too.
"""
import re

from google.protobuf.empty_pb2 import Empty
from kipy.proto.board.board_types_pb2 import FootprintInstance, Group
from kipy.proto.common.commands.editor_commands_pb2 import (
    AddToSelection,
    BoundingBoxMode,
    ClearSelection,
    GetBoundingBox,
    GetBoundingBoxResponse,
    GetItems,
    GetItemsResponse,
    GetSelection,
    SelectionResponse,
)
from kipy.proto.common.types import KIID, KiCadObjectType

from .geometry import nm_to_mm
from .items import update_items

# At one tab, a footprint or any other item of the board; at two, what belongs to it.
_FOOTPRINT_PARTS = re.compile(
    r'^\t(?:(\()|\t\(uuid "([^"]+)"|\t\((group|dimension)\b|\t\t\(fill (?:\w+_)?(hatch)\))', re.MULTILINE)

# Losses that damage a drawing. Without a group, everything still looks the same.
_FRAGILE = {"dimension", "hatch"}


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


def read_boxes(board, footprints: list[FootprintInstance]) -> dict[str, list[float]]:
    """x, y, width and height in mm, by footprint id. One that is empty may have none."""
    command = _command(board, GetBoundingBox)
    command.mode = BoundingBoxMode.BBM_ITEM_ONLY
    command.items.extend(fp.id for fp in footprints)
    response = board.client.send(command, GetBoundingBoxResponse)
    return {item.value: [nm_to_mm(v) for v in (box.position.x_nm, box.position.y_nm, box.size.x_nm, box.size.y_nm)]
            for item, box in zip(response.items, response.boxes)}


def read_groups(board) -> list[Group]:
    command = _command(board, GetItems)
    command.types.append(KiCadObjectType.KOT_PCB_GROUP)
    return _unpack(board.client.send(command, GetItemsResponse).items, Group)


def read_losses(board, footprints: list[FootprintInstance]) -> dict[str, dict]:
    """What KiCad 10.0.9 would lose if a footprint is sent again: 'group', 'dimension' or 'hatch', by footprint id.

    The API does not say that a footprint has them, so they are looked up in the text of the board.
    """
    found = {}
    uid, kinds = "", set()
    for item, own_uid, child, hatch in _FOOTPRINT_PARTS.findall(board.get_as_string()):
        if item:
            uid, kinds = "", set()
            continue
        uid = own_uid or uid
        kinds.update(kind for kind in (child, hatch) if kind)
        if uid and kinds:
            found[uid] = kinds
    return {fp.id.value: {"reference": fp.reference_field.text.text.text, "kinds": sorted(found[fp.id.value])}
            for fp in footprints if fp.id.value in found}


def is_fragile(footprint: FootprintInstance, losses: dict[str, dict]) -> bool:
    """Whether KiCad would damage drawings of the footprint if it is sent again. 'losses' comes from read_losses."""
    return not _FRAGILE.isdisjoint(losses.get(footprint.id.value, {}).get("kinds", ()))


def update_footprints(board, footprints: list[FootprintInstance]) -> None:
    """Inside a commit, so a rejection leaves the board as it was."""
    update_items(board, footprints, "KiCad did not accept the change to the components, so nothing was changed.")


def select_footprints(board, footprints: list[FootprintInstance]) -> None:
    add_to_selection(board, [fp.id for fp in footprints])


def replace_selection(board, ids: list[str]) -> None:
    """Only these footprints or pads stay selected in KiCad."""
    board.client.send(_command(board, ClearSelection), Empty)
    if ids:
        add_to_selection(board, [KIID(value=uid) for uid in ids])


def add_to_selection(board, ids: list) -> None:
    """Updating a footprint removes it and its pads from the selection."""
    command = _command(board, AddToSelection)
    command.items.extend(ids)
    board.client.send(command, SelectionResponse)
