from dataclasses import dataclass
from enum import Enum

from kipy.proto.board.board_types_pb2 import BoardLayer, FootprintInstance
from kipy.proto.common.commands import editor_commands_pb2

from pcb.commits import commit
from pcb.footprints import read_footprints, read_selected_footprints, select_footprints, update_footprints
from pcb.geometry import nm_to_mm
from pcb.outline import bounds_mm, read_edges, svg_path


class Action(Enum):
    TOGGLE = "toggle"
    SHOW = "show"
    HIDE = "hide"


class Scope(Enum):
    ALL = "all"
    SELECTION = "selection"


@dataclass
class ActionResult:
    processed: int
    hidden: int = 0  # References that were visible and no longer are.
    shown: int = 0


class ToggleReferencesManager:
    def __init__(self, get_board):
        """get_board returns the board open now; it is asked again for every operation."""
        self._get_board = get_board

    @staticmethod
    def _footprints_in_scope(board, scope: Scope) -> list[FootprintInstance]:
        if scope == Scope.SELECTION:
            return read_selected_footprints(board)
        return read_footprints(board)

    def apply_action(self, action: Action, scope: Scope) -> ActionResult:
        board = self._get_board()
        footprints = self._footprints_in_scope(board, scope)
        if not footprints:
            raise ValueError("No components found to process")

        modified: list[FootprintInstance] = []
        for fp in footprints:
            # Sending back a reference the footprint did not have can crash the editor.
            if not fp.HasField("reference_field"):
                continue
            visible = fp.reference_field.visible
            wanted = not visible if action == Action.TOGGLE else action == Action.SHOW
            if wanted != visible:
                fp.reference_field.visible = wanted
                modified.append(fp)

        if modified:
            with commit(board, f"Toggle References ({action.value})"):
                update_footprints(board, modified)
            if scope == Scope.SELECTION:
                select_footprints(board, modified)

        shown = sum(fp.reference_field.visible for fp in modified)
        return ActionResult(processed=len(footprints), hidden=len(modified) - shown, shown=shown)

    def read_drawing(self) -> dict:
        """Components and board edge in mm, to preview the result without touching KiCad."""
        board = self._get_board()
        footprints = read_footprints(board)
        boxes = self._bounding_boxes(board, footprints)
        edges = read_edges(board, footprints)
        parts = []
        for fp in footprints:
            box = boxes.get(fp.id.value)
            if box is None or not fp.HasField("reference_field"):
                continue
            parts.append({
                "id": fp.id.value,
                "reference": fp.reference_field.text.text.text,
                "visible": fp.reference_field.visible,
                "back": fp.layer == BoardLayer.BL_B_Cu,
                "box": [nm_to_mm(v) for v in (box.position.x_nm, box.position.y_nm, box.size.x_nm, box.size.y_nm)],
            })
        return {"parts": parts, "outline": svg_path(edges), "bounds": bounds_mm(edges)}

    @staticmethod
    def _bounding_boxes(board, footprints) -> dict:
        command = editor_commands_pb2.GetBoundingBox()
        command.header.document.CopyFrom(board.document)
        command.mode = editor_commands_pb2.BoundingBoxMode.BBM_ITEM_ONLY
        command.items.extend(fp.id for fp in footprints)
        response = board.client.send(command, editor_commands_pb2.GetBoundingBoxResponse)
        return {item.value: box for item, box in zip(response.items, response.boxes)}
