"""Loose drawings and texts, and their strokes for the previews."""
from collections import defaultdict

from kipy.proto.board.board_types_pb2 import BoardGraphicShape, BoardLayer, BoardText
from kipy.proto.common.commands import base_commands_pb2
from kipy.proto.common.commands.editor_commands_pb2 import GetItems, GetItemsResponse
from kipy.proto.common.types import KiCadObjectType
from kipy.proto.common.types.base_types_pb2 import GraphicFillType

from .board_reader import shape_paths
from .geometry import nm_to_mm

FRONT, BACK = BoardLayer.BL_F_SilkS, BoardLayer.BL_B_SilkS
HAIRLINE_MM = 0.05


def graphics_in(items) -> list:
    """The BoardGraphicShape and BoardText among some packed items."""
    messages = []
    for item in items:
        for cls in (BoardGraphicShape, BoardText):
            message = cls()
            if item.Unpack(message):
                messages.append(message)
    return messages


def read_loose(board) -> list:
    """Drawings and texts that belong to the board and not to a component, on any layer."""
    command = GetItems()
    command.header.document.CopyFrom(board.document)
    command.types.extend([KiCadObjectType.KOT_PCB_SHAPE, KiCadObjectType.KOT_PCB_TEXT])
    return graphics_in(board.client.send(command, GetItemsResponse).items)


def straighten(item) -> None:
    """Gives a text the angle KiCad draws it with inside a component; loose ones are not straightened."""
    if isinstance(item, BoardText) and item.text.attributes.keep_upright:
        angle = item.text.attributes.angle
        if 90 < angle.value_degrees % 360 <= 270:
            angle.value_degrees = (angle.value_degrees + 180) % 360


def text_shapes(board, texts: list) -> list:
    """For each text, the shapes KiCad draws it with. One request for all."""
    if not texts:
        return []
    command = base_commands_pb2.GetTextAsShapes()
    for text in texts:
        command.text.add().text.CopyFrom(text)
    reply = board.client.send(command, base_commands_pb2.GetTextAsShapesResponse)
    return [entry.shapes.shapes for entry in reply.text_with_shapes]


def draw_items(board, groups: list[list]) -> list[list[tuple]]:
    """For each group, its items with the shapes KiCad draws them with."""
    texts = [item for group in groups for item in group if isinstance(item, BoardText)]
    shapes_of = {id(item): shapes for item, shapes in zip(texts, text_shapes(board, [t.text for t in texts]))}
    return [
        [(item, [item.shape] if isinstance(item, BoardGraphicShape) else shapes_of[id(item)]) for item in group]
        for group in groups
    ]


def draw_groups(board, groups: list[list]) -> list[dict]:
    """For each group, its strokes on each side."""
    return [side_strokes(drawn) for drawn in draw_items(board, groups)]


def side_strokes(drawn: list[tuple]) -> dict:
    """'drawn' is one group of draw_items."""
    sides = {FRONT: [], BACK: []}
    for item, shapes in drawn:
        sides[item.layer].extend(shapes)
    return {"front": strokes(sides[FRONT]), "back": strokes(sides[BACK])}


def strokes(shapes) -> list[dict]:
    """Data for the 'd' attribute of some <path>, one for each width and fill."""
    paths = defaultdict(list)
    for shape in shapes:
        width = nm_to_mm(shape.attributes.stroke.width.value_nm)
        lines, _ = shape_paths(shape)
        filled = shape.attributes.fill.fill_type == GraphicFillType.GFT_FILLED and (
            shape.WhichOneof("geometry") in ("circle", "rectangle", "polygon"))
        key = (width if filled else max(width, HAIRLINE_MM), filled)
        paths[key].extend(
            "M" + "L".join(f"{nm_to_mm(x):.3f} {nm_to_mm(y):.3f}" for x, y in line) + ("Z" if filled else "")
            for line in lines
        )
    return [{"d": "".join(d), "width": width, "filled": filled} for (width, filled), d in paths.items()]
