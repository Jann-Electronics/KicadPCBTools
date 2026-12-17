from dataclasses import dataclass
from typing import Any, Dict

FIELDS_DEFAULT = ["Reference", "Value", "Datasheet", "Footprint"]

# Model convention for the mounting type
MOUNTING_THROUGH_HOLE = 0
MOUNTING_SMD = 1
MOUNTING_UNKNOWN = 2


@dataclass
class Angle:
    degrees: float
    radians: float


@dataclass
class Position:
    x: float  # mm, board coordinates (Y downward)
    y: float
    angle: Angle
    bottom: bool  # True if the footprint is on the bottom side (B.Cu)


@dataclass
class Attributes:
    do_not_populate: bool
    exclude_from_bom: bool
    exclude_from_position_files: bool
    mounting_style: int  # MOUNTING_THROUGH_HOLE, MOUNTING_SMD or MOUNTING_UNKNOWN


@dataclass
class Component:
    fields: Dict[str, Any]  # A single dict with all the fields of the component
    position: Position
    attributes: Attributes
