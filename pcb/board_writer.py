"""Changes the open board over KiCad's IPC API. Each change is one commit, so one Ctrl+Z."""
import time

from kipy.board_types import Group, Via
from kipy.errors import ApiError
from kipy.geometry import Vector2
from kipy.proto.board import board_types_pb2
from kipy.proto.common.envelope_pb2 import ApiStatusCode
from kipy.proto.common.types import base_types_pb2

from .commits import commit
from .footprints import read_groups
from .geometry import XY
from .items import create_items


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
        """Creates items and returns their ids."""
        return [self._id_of(item) for item in create_items(self.board, messages)]

    @staticmethod
    def _id_of(any_item) -> str:
        name = any_item.type_url.rsplit(".", 1)[-1]
        message = getattr(board_types_pb2, name)()
        any_item.Unpack(message)
        return message.id.value

    def place_vias(self, positions: list[XY], net, diameter: int, drill: int, replaced: list[str] = ()) -> list[str]:
        """'replaced' are items to delete in the same commit."""
        vias = []
        for x, y in positions:
            via = Via()
            via.position = Vector2.from_xy(x, y)
            via.net = net
            via.diameter = diameter
            via.drill_diameter = drill
            vias.append(via.proto)
        with commit(self.board, self.label):
            if replaced:
                self.board.remove_items_by_id([_kiid(i) for i in replaced])
            return self._create(vias)

    def group_items(self, name: str, item_ids: list[str]) -> str:
        """Groups items that are already on the board.

        Its own commit: KiCad 10 refuses a group whose items are created in the
        same commit, because they are not on the board yet and the group then has
        no layers.
        """
        return self.create_groups([(name, item_ids)])[0]

    def create_groups(self, groups: list[tuple[str, list[str]]]) -> list[str]:
        """Like group_items, with several groups in the same commit."""
        messages = []
        for name, item_ids in groups:
            group = Group()
            group.proto.name = name
            group.proto.items.extend(_kiid(i) for i in item_ids)
            messages.append(group.proto)
        with commit(self.board, f"{self.label}: group"):
            return self._create(messages)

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
                read_groups(self.board)  # Not a Ping: KiCad answers it even while busy.
                return
            except IOError:
                continue  # Transport timeout while KiCad is filling.
            except ApiError as e:
                if e.code == ApiStatusCode.AS_BUSY:
                    continue
                raise
        raise TimeoutError("KiCad took too long to refill the zones.")


def refill_after(writer: BoardWriter, result, progress=None) -> None:
    """Sets result.refilled or result.refill_error: the change is already on the board and B still refills it."""
    if progress:
        progress("Refilling zones...", can_cancel=False)
    try:
        writer.refill_zones()
        result.refilled = True
    except Exception as e:
        result.refill_error = str(e) or type(e).__name__
