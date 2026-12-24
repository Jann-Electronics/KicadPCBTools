"""Tool registry. To add one: its folder here, its class in TOOLS and its screen in ui/."""
from host.tool import Tool

from .board_rotate.tool import BoardRotateTool
from .detach_silkscreen.tool import DetachSilkscreenTool
from .differential_pairs.tool import DifferentialPairsTool
from .impedance_profiles.tool import ImpedanceProfilesTool
from .label_editor.tool import LabelEditorTool
from .pad_rounding.tool import PadRoundingTool
from .project_exporter.tool import ProjectExporterTool
from .route_shielding.tool import RouteShieldingTool
from .toggle_references.tool import ToggleReferencesTool
from .via_stitching.tool import ViaStitchingTool
from .zone_corner_rounding.tool import ZoneCornerRoundingTool

TOOLS: list[type[Tool]] = [
    ViaStitchingTool,
    RouteShieldingTool,
    DifferentialPairsTool,
    BoardRotateTool,
    ZoneCornerRoundingTool,
    PadRoundingTool,
    ImpedanceProfilesTool,
    ToggleReferencesTool,
    LabelEditorTool,
    DetachSilkscreenTool,
    ProjectExporterTool,
]
