"""kipy to BoardSnapshot. It is the only manager module that talks to KiCad."""

import math
import os

from kipy.board import Board
from kipy.proto.board import board_types_pb2
from kipy.proto.board.board_commands_pb2 import BoardOriginType

from pcb.footprints import read_footprints
from pcb.geometry import nm_to_mm
from tools.project_exporter.models.board import BoardSnapshot
from tools.project_exporter.models.components import (
    MOUNTING_SMD, MOUNTING_THROUGH_HOLE, MOUNTING_UNKNOWN, Angle, Attributes, Component, Position,
)
from tools.project_exporter.models.origin import BoardOrigins, Coordinates

_FIELD_TYPE = board_types_pb2.Field.DESCRIPTOR.full_name

_MOUNTING_STYLES = {
    board_types_pb2.FootprintMountingStyle.FMS_SMD: MOUNTING_SMD,
    board_types_pb2.FootprintMountingStyle.FMS_THROUGH_HOLE: MOUNTING_THROUGH_HOLE,
}


def normalize_degrees(degrees: float) -> float:
    """Rotation normalized to (-180, 180], as KiCad writes it in position files."""
    normalized = ((degrees + 180.0) % 360.0) - 180.0
    return 180.0 if normalized == -180.0 else normalized


def _field_text(field: board_types_pb2.Field) -> str:
    # Field.text is a BoardText, whose .text is a Text with the string in .text
    return field.text.text.text


def footprint_to_component(fp: board_types_pb2.FootprintInstance) -> Component:
    # Fixed fields with their standard name (all four exist in every footprint)
    fields: dict[str, str] = {
        "Reference": _field_text(fp.reference_field),
        "Value": _field_text(fp.value_field),
        "Datasheet": _field_text(fp.datasheet_field),
        "Description": _field_text(fp.description_field),
    }

    # User fields: they come as Field inside the items of the definition
    for any_item in fp.definition.items:
        if any_item.type_url.rsplit("/", 1)[-1] == _FIELD_TYPE:
            field = board_types_pb2.Field()
            any_item.Unpack(field)
            fields[field.name] = _field_text(field)

    # Footprint name (lib:footprint, only the footprint name)
    fields["Footprint"] = fp.definition.id.entry_name

    degrees = normalize_degrees(fp.orientation.value_degrees)
    position = Position(
        x=nm_to_mm(fp.position.x_nm),
        y=nm_to_mm(fp.position.y_nm),
        angle=Angle(degrees=degrees, radians=math.radians(degrees)),
        bottom=fp.layer == board_types_pb2.BoardLayer.BL_B_Cu,
    )

    attrs = fp.attributes
    attributes = Attributes(
        do_not_populate=attrs.do_not_populate,
        exclude_from_bom=attrs.exclude_from_bill_of_materials,
        exclude_from_position_files=attrs.exclude_from_position_files,
        mounting_style=_MOUNTING_STYLES.get(attrs.mounting_style, MOUNTING_UNKNOWN),
    )
    return Component(fields=fields, position=position, attributes=attributes)


def _coordinates(vector) -> Coordinates:
    return Coordinates(x=nm_to_mm(vector.x), y=nm_to_mm(vector.y))


def _expand(board: Board, texts: list[str]) -> list[str]:
    """Replaces the text variables of the project. Unknown ones stay as they are."""
    pending = [i for i, text in enumerate(texts) if "${" in text]
    if pending:
        texts = list(texts)
        for i, text in zip(pending, board.expand_text_variables([texts[i] for i in pending])):
            texts[i] = text
    return texts


def read_board(board: Board) -> BoardSnapshot:
    """Read the open board. API exceptions (ApiError, ConnectionError) are propagated."""
    snapshot = BoardSnapshot()

    document = board.document
    if document.board_filename:
        # The API gives the file name and the project folder, which is where the board lives
        snapshot.filename = os.path.basename(document.board_filename)
        snapshot.project_name = os.path.splitext(snapshot.filename)[0]
        snapshot.project_path = document.project.path

    title_block = board.get_title_block_info()
    snapshot.title, snapshot.company, snapshot.revision = _expand(
        board, [title_block.title, title_block.company, title_block.revision])

    snapshot.origins = BoardOrigins(
        grid=_coordinates(board.get_origin(BoardOriginType.BOT_GRID)),
        # "Drill/Place file origin" in the KiCad UI
        drill=_coordinates(board.get_origin(BoardOriginType.BOT_DRILL)),
    )

    for fp in read_footprints(board):
        snapshot.components[fp.id.value] = footprint_to_component(fp)
    fields = [(c.fields, name) for c in snapshot.components.values() for name in c.fields]
    for (values, name), text in zip(fields, _expand(board, [values[name] for values, name in fields])):
        values[name] = text

    return snapshot
