"""Changes the open board over KiCad's IPC API. Each change is one commit, so one Ctrl+Z."""
import time

from google.protobuf.empty_pb2 import Empty
from kipy.board_types import Group, Via
from kipy.errors import ApiError
from kipy.geometry import Vector2
from kipy.proto.board import board_types_pb2
from kipy.proto.common.commands import Ping, editor_commands_pb2
from kipy.proto.common.envelope_pb2 import ApiStatusCode
from kipy.proto.common.types import base_types_pb2
from kipy.util import pack_any

from .commits import commit
from .geometry import XY


class WriteError(RuntimeError):
    """KiCad refused an item; nothing of that commit was kept."""


def _kiid(value: str) -> base_types_pb2.KIID:
    kiid = base_types_pb2.KIID()
    kiid.value = value
    return kiid


class BoardWriter:

    def __init__(self, board, label: str):
        """label names the undo steps in KiCad, normally the tool's name."""
        self.board = board
        self.label = label

    def _create(self, messages: list) -> list[str]:
        """Creates items and returns their ids. kipy's create_items hides refusals."""
        cmd = editor_commands_pb2.CreateItems()
        cmd.header.document.CopyFrom(self.board.document)
        cmd.items.extend(pack_any(m) for m in messages)
        response = self.board.client.send(cmd, editor_commands_pb2.CreateItemsResponse)
        ids = []
        for result in response.created_items:
            if result.status.code != editor_commands_pb2.ItemStatusCode.ISC_OK:
                raise WriteError(result.status.error_message or "KiCad refused the item")
            ids.append(self._id_of(result.item))
        return ids

    @staticmethod
    def _id_of(any_item) -> str:
        name = any_item.type_url.rsplit(".", 1)[-1]
        message = getattr(board_types_pb2, name)()
        any_item.Unpack(message)
        return message.id.value

    def place_vias(self, positions: list[XY], net, diameter: int, drill: int) -> list[str]:
        vias = []
        for x, y in positions:
            via = Via()
            via.position = Vector2.from_xy(x, y)
            via.net = net
            via.diameter = diameter
            via.drill_diameter = drill
            vias.append(via.proto)
        with commit(self.board, self.label):
            return self._create(vias)

    def group_items(self, name: str, item_ids: list[str]) -> str:
        """Groups items that are already on the board.

        Its own commit: KiCad 10 refuses a group whose items are created in the
        same commit, because they are not on the board yet and the group then has
        no layers.
        """
        group = Group()
        group.proto.name = name
        group.proto.items.extend(_kiid(i) for i in item_ids)
        with commit(self.board, f"{self.label}: group"):
            return self._create([group.proto])[0]

    def delete_items(self, item_ids: list[str]) -> None:
        ids = [_kiid(i) for i in item_ids]
        with commit(self.board, f"{self.label}: delete group"):
            self.board.remove_items_by_id(ids)

    def select_only(self, item_ids: list[str]) -> None:
        self.board.clear_selection()
        if not item_ids:
            return
        items = self.board.get_items_by_id([_kiid(i) for i in item_ids])
        if items:
            self.board.add_to_selection(items)

    def refill_zones(self, max_seconds: float = 600.0, poll_seconds: float = 0.25) -> None:
        """Refills every zone, as the B key does, and waits for KiCad to finish.

        KiCad answers AS_BUSY while it fills, and the fill cannot be cancelled.
        """
        self.board.refill_zones(block=False)
        deadline = time.monotonic() + max_seconds
        while time.monotonic() < deadline:
            time.sleep(poll_seconds)
            try:
                self.board.client.send(Ping(), Empty)
                return
            except IOError:
                continue  # Transport timeout while KiCad is filling.
            except ApiError as e:
                if e.code == ApiStatusCode.AS_BUSY:
                    continue
                raise
        raise TimeoutError("KiCad took too long to refill the zones.")
