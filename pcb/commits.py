"""Commits that name their document.

KiCad 10 added an ItemHeader "header" to BeginCommit and EndCommit, which
kicad-python 0.8.0 does not know yet. Without it, KiCad rejects the commit when the
schematic editor is open too ("BeginCommit without a document specified is not
allowed..."), so Board.begin_commit/push_commit/drop_commit cannot be used.
"""
from contextlib import contextmanager, suppress

from google.protobuf.message import Message
from kipy.errors import ApiError, ConnectionError
from kipy.proto.common.commands.editor_commands_pb2 import (
    BeginCommit,
    BeginCommitResponse,
    CommitAction,
    EndCommit,
    EndCommitResponse,
)
from kipy.proto.common.types import DocumentSpecifier, base_types_pb2

BEGIN_COMMIT_HEADER_FIELD = 1
END_COMMIT_HEADER_FIELD = 4
PROTOBUF_WIRE_TYPE_LEN = 2


def _encode_varint(value: int) -> bytes:
    out = bytearray()
    while value > 0x7F:
        out.append((value & 0x7F) | 0x80)
        value >>= 7
    out.append(value)
    return bytes(out)


def set_document_header(command: Message, field_number: int, document: DocumentSpecifier) -> None:
    """Adds the header as raw bytes; protobuf keeps unknown fields when serializing."""
    header = base_types_pb2.ItemHeader()
    header.document.CopyFrom(document)
    payload = header.SerializeToString()
    tag = _encode_varint((field_number << 3) | PROTOBUF_WIRE_TYPE_LEN)
    command.MergeFromString(tag + _encode_varint(len(payload)) + payload)


@contextmanager
def commit(board, message: str):
    """Everything sent inside is one undo step; an exception drops it."""
    begin = BeginCommit()
    set_document_header(begin, BEGIN_COMMIT_HEADER_FIELD, board.document)
    commit_id = board.client.send(begin, BeginCommitResponse).id
    try:
        yield
        _end(board, commit_id, CommitAction.CMA_COMMIT, message)
    except BaseException:
        # A failed drop must not hide the error that caused it.
        with suppress(ApiError, ConnectionError):
            _end(board, commit_id, CommitAction.CMA_DROP)
        raise


def _end(board, commit_id, action: CommitAction.ValueType, message: str = "") -> None:
    command = EndCommit()
    command.id.CopyFrom(commit_id)
    command.action = action
    command.message = message
    set_document_header(command, END_COMMIT_HEADER_FIELD, board.document)
    board.client.send(command, EndCommitResponse)
