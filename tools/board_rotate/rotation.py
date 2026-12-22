"""Rotates API messages, with everything they carry inside."""
import math

from google.protobuf.any_pb2 import Any
from google.protobuf.message import Message
from kipy.proto.board.board_types_pb2 import (
    BoardGraphicShape,
    BoardText,
    BoardTextBox,
    Dimension,
    Field,
    Pad,
    Zone,
)
from kipy.proto.common.types.base_types_pb2 import AxisAlignment

POSITIONS = {
    "position", "start", "mid", "end", "point", "center", "radius_point", "control1", "control2",
    "top_left", "bottom_right", "text_position",
}
# Their sizes are relative to the pad or the zone, or KiCad does not rotate them either.
RELATIVE = {"DrillProperties", "PadStackLayer", "ThermalSpokeSettings", "HatchFillSettings"}
# What a footprint carries inside. The 3D models follow the footprint.
CHILDREN = (Pad, BoardGraphicShape, BoardText, BoardTextBox, Field, Zone, Dimension)


def normalize(degrees: float) -> float:
    """The same angle in (-180, 180]."""
    turned = math.fmod(degrees, 360)
    if turned <= -180:
        turned += 360
    elif turned > 180:
        turned -= 360
    return round(turned, 9) + 0.0


def quarter_of(angle: float) -> int:
    """The quarter turn closest to a board angle, off exact halves so that a rounding at 45 degrees does not matter."""
    return round(angle / 90 - 0.01)


def is_tilted(box: BoardTextBox) -> bool:
    """The API does not give the corners of a tilted text box: sending it again breaks it."""
    return normalize(box.textbox.attributes.angle.value_degrees) % 90 != 0


class Rotation:
    """Counterclockwise degrees on screen, as in KiCad, around a point in nm.

    'quarters' is how many quarter turns the horizontal and vertical dimensions take.
    """

    def __init__(self, degrees: float, center: tuple[int, int], quarters: int = 0):
        self.degrees = degrees
        self.center = center
        self.quarters = quarters % 4
        self.is_square = normalize(degrees) % 90 == 0
        radians = math.radians(degrees)
        self._cos, self._sin = math.cos(radians), math.sin(radians)

    def point(self, x: float, y: float) -> tuple[int, int]:
        dx, dy = x - self.center[0], y - self.center[1]
        return (round(self.center[0] + dx * self._cos + dy * self._sin),
                round(self.center[1] - dx * self._sin + dy * self._cos))

    def turn(self, message: Message) -> None:
        kind = message.DESCRIPTOR.name
        if kind in RELATIVE:
            return
        if kind == "TextBox":
            self._turn_text_box(message)
            return
        if kind == "OrthogonalDimensionAttributes":
            self._turn_axis(message)
        if kind == "GraphicShape" and message.WhichOneof("geometry") == "rectangle" and not self.is_square:
            _to_polygon(message)
        for field, value in message.ListFields():
            if field.message_type is None or field.message_type.name == "Angle":
                continue
            for part in [value] if isinstance(value, Message) else value:
                self._turn_field(field.name, part)
        # ListFields skips the angles that are not set, and without a value they are 0 degrees.
        for field in message.DESCRIPTOR.fields:
            if field.message_type is not None and field.message_type.name == "Angle":
                self._turn_angle(getattr(message, field.name))

    def _turn_axis(self, dimension: Message) -> None:
        for _ in range(self.quarters):
            if dimension.alignment == AxisAlignment.AA_Y_AXIS:
                dimension.alignment = AxisAlignment.AA_X_AXIS
                dimension.height.value_nm = -dimension.height.value_nm
            else:
                dimension.alignment = AxisAlignment.AA_Y_AXIS

    def _turn_angle(self, angle: Message) -> None:
        angle.value_degrees = normalize(angle.value_degrees + self.degrees)

    def _turn_field(self, name: str, value: Message) -> None:
        kind = value.DESCRIPTOR.name
        if kind == "Vector2":
            if name in POSITIONS:
                value.x_nm, value.y_nm = self.point(value.x_nm, value.y_nm)
        elif isinstance(value, Any):
            self._turn_child(value)
        else:
            self.turn(value)

    def _turn_child(self, packed: Any) -> None:
        for cls in CHILDREN:
            child = cls()
            if packed.Unpack(child):
                self.turn(child)
                packed.Pack(child)
                return

    def _turn_text_box(self, box: Message) -> None:
        a, b = box.top_left, box.bottom_right
        if self.is_square:
            (ax, ay), (bx, by) = self.point(a.x_nm, a.y_nm), self.point(b.x_nm, b.y_nm)
            self._turn_angle(box.attributes.angle)
        else:
            # The API only accepts upright boxes: it moves, but does not tilt.
            center = (a.x_nm + b.x_nm) / 2, (a.y_nm + b.y_nm) / 2
            x, y = self.point(*center)
            ax, ay, bx, by = (round(v) for v in (a.x_nm + x - center[0], a.y_nm + y - center[1],
                                                 b.x_nm + x - center[0], b.y_nm + y - center[1]))
        a.x_nm, a.y_nm, b.x_nm, b.y_nm = ax, ay, bx, by


def _to_polygon(shape: Message) -> None:
    """A tilted rectangle has to be a polygon, the same as when rotating it in KiCad."""
    rect = shape.rectangle
    x0, x1 = sorted((rect.top_left.x_nm, rect.bottom_right.x_nm))
    y0, y1 = sorted((rect.top_left.y_nm, rect.bottom_right.y_nm))
    radius = rect.corner_radius.value_nm
    outline = shape.polygon.polygons.add().outline
    # Each corner with the inward directions, in outline order.
    for x, y, dx, dy in ((x0, y0, 1, 1), (x1, y0, -1, 1), (x1, y1, -1, -1), (x0, y1, 1, -1)):
        node = outline.nodes.add()
        if not radius:
            node.point.x_nm, node.point.y_nm = x, y
            continue
        ends = [(x, y + dy * radius), (x + dx * radius, y)]
        if dx != dy:
            ends.reverse()
        bend = round(radius * (1 - math.sqrt(0.5)))
        arc = node.arc
        (arc.start.x_nm, arc.start.y_nm), (arc.end.x_nm, arc.end.y_nm) = ends
        arc.mid.x_nm, arc.mid.y_nm = x + dx * bend, y + dy * bend
    outline.closed = True
