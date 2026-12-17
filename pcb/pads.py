"""Pads as protobuf messages, and their approximate shape for the previews."""
import math

from kipy.proto.board.board_types_pb2 import BoardLayer, FootprintInstance, Pad, PadStackShape
from kipy.proto.common.commands.editor_commands_pb2 import GetSelection, SelectionResponse
from kipy.proto.common.types import KIID, KiCadObjectType

from .geometry import nm_to_mm

ROUND = (PadStackShape.PSS_CIRCLE, PadStackShape.PSS_OVAL)


def pads_in(items) -> list[Pad]:
    pads = []
    for item in items:
        pad = Pad()
        if item.Unpack(pad):
            pads.append(pad)
    return pads


def read_selection(board) -> tuple[list[KIID], set[str]]:
    """Selected footprints and pads, and the ids of every pad they cover."""
    command = GetSelection()
    command.header.document.CopyFrom(board.document)
    command.types.extend([KiCadObjectType.KOT_PCB_FOOTPRINT, KiCadObjectType.KOT_PCB_PAD])
    items = board.client.send(command, SelectionResponse).items
    pads = pads_in(items)
    selected = [pad.id for pad in pads]
    for item in items:
        footprint = FootprintInstance()
        if item.Unpack(footprint):
            selected.append(footprint.id)
            pads.extend(pads_in(footprint.definition.items))
    return selected, {pad.id.value for pad in pads}


def draw_pad(pad: Pad) -> dict:
    stack = pad.pad_stack
    layer = stack.copper_layers[0] if stack.copper_layers else None
    size = layer.size if layer else stack.drill.diameter
    width, height = nm_to_mm(size.x_nm), nm_to_mm(size.y_nm)
    shortest = min(width, height)
    if layer is None or layer.shape in ROUND:
        radius = shortest / 2
    else:
        radius = shortest * layer.corner_rounding_ratio if layer.shape == PadStackShape.PSS_ROUNDRECT else 0
    x, y = pad.position.x_nm, pad.position.y_nm
    if layer is not None:
        # The copper can be away from the pad position, and that offset turns with the pad.
        angle = math.radians(stack.angle.value_degrees)
        x += layer.offset.x_nm * math.cos(angle) + layer.offset.y_nm * math.sin(angle)
        y += layer.offset.y_nm * math.cos(angle) - layer.offset.x_nm * math.sin(angle)
    return {
        "x": nm_to_mm(x),
        "y": nm_to_mm(y),
        "width": width,
        "height": height,
        "radius": radius,
        "angle": -stack.angle.value_degrees,
        "front": BoardLayer.BL_F_Cu in stack.layers,
        "back": BoardLayer.BL_B_Cu in stack.layers,
    }
