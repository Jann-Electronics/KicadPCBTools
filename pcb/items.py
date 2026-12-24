"""Creates and updates items, checking that KiCad accepted each one: kipy's own calls ignore rejections."""
from kipy.proto.common.commands.editor_commands_pb2 import (
    CreateItems,
    CreateItemsResponse,
    DeleteItems,
    DeleteItemsResponse,
    ItemDeletionStatus,
    ItemStatusCode,
    UpdateItems,
    UpdateItemsResponse,
)


class WriteError(RuntimeError):
    """KiCad refused an item; nothing of that commit was kept."""


def new_command(board, command_type):
    """A command that names the open board."""
    command = command_type()
    command.header.document.CopyFrom(board.document)
    return command


def create_items(board, messages: list, refused: str = "") -> list:
    """The created items, still packed. Without 'refused', the error is the reason KiCad gives."""
    return _send(board, CreateItems, messages, CreateItemsResponse, "created_items", refused)


def update_items(board, messages: list, refused: str = "") -> None:
    _send(board, UpdateItems, messages, UpdateItemsResponse, "updated_items", refused)


def delete_items(board, ids: list[str]) -> None:
    command = new_command(board, DeleteItems)
    for uid in ids:
        command.item_ids.add().value = uid
    results = board.client.send(command, DeleteItemsResponse).deleted_items
    if any(result.status != ItemDeletionStatus.IDS_OK for result in results):
        raise WriteError("KiCad did not delete some of the items")


def _send(board, command_type, messages: list, response_type, field: str, refused: str) -> list:
    command = new_command(board, command_type)
    for message in messages:
        command.items.add().Pack(message)
    results = getattr(board.client.send(command, response_type), field)
    failed = next((r for r in results if r.status.code != ItemStatusCode.ISC_OK), None)
    if failed or len(results) != len(messages):
        reason = failed.status.error_message if failed else ""
        raise WriteError(refused or reason or "KiCad refused the item")
    return [r.item for r in results]
