"""Moves the silkscreen of the components to the board, as loose drawings that can be edited."""
import uuid
from dataclasses import dataclass
from enum import Enum

from kipy.proto.board.board_types_pb2 import BoardGraphicShape, BoardText, FootprintInstance, Pad
from kipy.proto.common.commands.editor_commands_pb2 import CreateItems, CreateItemsResponse, ItemStatusCode

from pcb.commits import commit
from pcb.footprints import read_footprints, read_selected_footprints, select_footprints, update_footprints
from pcb.outline import bounds_mm, read_edges, svg_path
from pcb.pads import draw_pad, pads_in
from pcb.silkscreen import BACK, FRONT, draw_groups, graphics_in, read_loose

COPY_NAMESPACE = uuid.UUID("5f0c6d0e-6a3b-4d0e-9a55-3a8f3f1b7c21")
PREFIX_LENGTH = 18


class Scope(Enum):
    ALL = "all"
    SELECTION = "selection"
    RETURNED = "returned"  # Those that already have their copy and got the library silkscreen back.


@dataclass
class DetachResult:
    components: int
    copied: int  # Drawings moved to the board.
    deleted: int  # Drawings deleted without being copied.


@dataclass
class Component:
    footprint: FootprintInstance
    silk: list  # BoardGraphicShape and BoardText
    has_copy: bool

    @property
    def id(self) -> str:
        return self.footprint.id.value


def copy_prefix(footprint_id: str) -> str:
    """Start of the UUID of a component's copies: so they are recognized without saving anything apart."""
    return str(uuid.uuid5(COPY_NAMESPACE, footprint_id))[:PREFIX_LENGTH]


def _copy_id(footprint_id: str, index: int) -> str:
    return f"{copy_prefix(footprint_id)}-8000-{index:012x}"


def _is_movable(item) -> bool:
    if item.layer not in (FRONT, BACK):
        return False
    if isinstance(item, BoardGraphicShape):
        return True
    # ${REFERENCE} and ${VALUE} only resolve inside the component.
    return item.text.attributes.visible and "${" not in item.text.text


def footprint_silk(footprint: FootprintInstance) -> list:
    return [m for m in graphics_in(footprint.definition.items) if _is_movable(m)]


def without_silk(footprint: FootprintInstance) -> FootprintInstance:
    result = FootprintInstance()
    result.CopyFrom(footprint)
    del result.definition.items[:]
    result.definition.items.extend(
        item for item in footprint.definition.items if not any(_is_movable(m) for m in graphics_in([item]))
    )
    return result


def loose_copy(item, footprint_id: str, index: int):
    copy = type(item)()
    copy.CopyFrom(item)
    copy.id.value = _copy_id(footprint_id, index)
    copy.ClearField("parent")
    if isinstance(copy, BoardText) and copy.text.attributes.keep_upright:
        # KiCad only straightens texts that are inside a component.
        angle = copy.text.attributes.angle
        if 90 < angle.value_degrees % 360 <= 270:
            angle.value_degrees = (angle.value_degrees + 180) % 360
    return copy


class DetachSilkscreenManager:
    def __init__(self, get_board):
        """get_board returns the board open now; it is requested again on each operation."""
        self._get_board = get_board

    def detach(self, scope: Scope, keep_copy: bool) -> DetachResult:
        board = self._get_board()
        components = [c for c in self._in_scope(board, scope) if c.silk]
        copies = [
            loose_copy(item, c.id, i)
            for c in components if keep_copy and not c.has_copy
            for i, item in enumerate(c.silk)
        ]
        if components:
            with commit(board, "Detach Silkscreen"):
                self._create(board, copies)
                update_footprints(board, [without_silk(c.footprint) for c in components])
            if scope == Scope.SELECTION:
                select_footprints(board, [c.footprint for c in components])
        return DetachResult(len(components), len(copies), sum(len(c.silk) for c in components) - len(copies))

    def read_drawing(self) -> dict:
        """Board, pads and silkscreen in mm, for the preview."""
        board = self._get_board()
        loose = read_loose(board)
        components = self._components(read_footprints(board), loose)
        edges = read_edges(board, [c.footprint for c in components])
        groups = [c.silk for c in components] + [[item for item in loose if _is_movable(item)]]
        *silk, loose_silk = draw_groups(board, groups)
        return {
            "parts": [
                {
                    "id": c.id,
                    "reference": self._reference(c.footprint),
                    "isLogo": not self._has_pads(c.footprint),
                    "hasCopy": c.has_copy,
                    "items": len(c.silk),
                    "silk": drawn,
                    "pads": [draw_pad(p) for p in pads_in(c.footprint.definition.items)],
                }
                for c, drawn in zip(components, silk)
            ],
            "loose": loose_silk,
            "outline": svg_path(edges),
            "bounds": bounds_mm(edges),
        }

    def _in_scope(self, board, scope: Scope) -> list[Component]:
        footprints = read_selected_footprints(board) if scope == Scope.SELECTION else read_footprints(board)
        if not footprints:
            raise ValueError("No components found to process")
        components = self._components(footprints, read_loose(board))
        if scope == Scope.RETURNED:
            return [c for c in components if c.has_copy]
        if scope == Scope.ALL:
            # A logo is only silkscreen: moving it to the board would leave an empty component.
            return [c for c in components if self._has_pads(c.footprint)]
        return components

    @staticmethod
    def _components(footprints, loose) -> list[Component]:
        copies = {item.id.value[:PREFIX_LENGTH] for item in loose}
        return [Component(fp, footprint_silk(fp), copy_prefix(fp.id.value) in copies) for fp in footprints]

    @staticmethod
    def _has_pads(footprint) -> bool:
        return any(item.Is(Pad.DESCRIPTOR) for item in footprint.definition.items)

    @staticmethod
    def _reference(footprint) -> str:
        return footprint.reference_field.text.text.text

    @staticmethod
    def _create(board, items: list) -> None:
        if not items:
            return
        command = CreateItems()
        command.header.document.CopyFrom(board.document)
        for item in items:
            command.items.add().Pack(item)
        results = board.client.send(command, CreateItemsResponse).created_items
        if len(results) != len(items) or any(r.status.code != ItemStatusCode.ISC_OK for r in results):
            raise RuntimeError("KiCad did not accept a copy of the silkscreen, so nothing was changed.")
