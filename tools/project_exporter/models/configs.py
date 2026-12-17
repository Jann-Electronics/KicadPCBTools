from dataclasses import dataclass

from tools.project_exporter.models.origin import ORIGIN_DRILL

# Format version of the configuration JSON files.
# 1: no "version" field; origins swapped and Y axis not negated.
# 2: right origins and Y axis upward as in KiCad.
CONFIG_VERSION = 2

BOM_CONFIG_FILENAME = "bom_config.json"
PNP_CONFIG_FILENAME = "pnp_config.json"

OUTPUT_FORMATS = ["csv", "xlsx", "txt"]
COORDINATE_UNITS = ["mm", "in"]
ROTATION_FORMATS = ["degrees", "radians"]


@dataclass
class Output:
    format: int
    name: str
    path: str
    name_modified: bool = False


@dataclass
class Parameter:
    field: str
    rename: str


@dataclass
class Placement:
    include_top: bool = True
    include_bottom: bool = True
    smd_only: bool = False
    exclude_dnp: bool = True
    coordinate_units: int = 0
    rotation_format: int = 0


@dataclass
class OriginConfig:
    selected: int = ORIGIN_DRILL
    invert_x: bool = False
    invert_y: bool = False
