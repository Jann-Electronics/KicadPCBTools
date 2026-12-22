"""Board minimums (Board Setup > Constraints).

The IPC API of KiCad 10 has no command that returns them, so they come from the
project file, which keeps them under board.design_settings.rules in mm. Changes
made in Board Setup reach that file only when the board is saved.
"""
import json
import os

from .geometry import mm_to_nm
from .types import DesignRules


# KiCad's defaults (BOARD_DESIGN_SETTINGS), used for keys the file does not have.
_DEFAULTS_MM = {
    "min_clearance": 0.0,
    "min_track_width": 0.2,
    "min_via_diameter": 0.5,
    "min_through_hole_diameter": 0.3,
    "min_via_annular_width": 0.1,
    "min_copper_edge_clearance": 0.5,
    "min_hole_clearance": 0.25,
    "min_hole_to_hole": 0.25,
}


def rules_from_mapping(values: dict, source: str = "") -> DesignRules:
    def nm(key: str) -> int:
        value = values.get(key, _DEFAULTS_MM[key])
        return mm_to_nm(float(value))

    return DesignRules(
        min_clearance=nm("min_clearance"),
        min_via_diameter=nm("min_via_diameter"),
        min_through_drill=nm("min_through_hole_diameter"),
        min_via_annular_width=nm("min_via_annular_width"),
        copper_edge_clearance=nm("min_copper_edge_clearance"),
        hole_clearance=nm("min_hole_clearance"),
        hole_to_hole=nm("min_hole_to_hole"),
        source=source,
        min_track_width=nm("min_track_width"),
    )


def project_file(project_dir: str, project_name: str) -> str:
    return os.path.join(project_dir, f"{project_name}.kicad_pro")


def read_design_rules(path: str) -> DesignRules:
    """Rules from a .kicad_pro file; KiCad's defaults if it does not exist.

    A file that exists but cannot be read raises: guessing the rules could place
    vias that break them.
    """
    if not os.path.isfile(path):
        return rules_from_mapping({})
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError) as e:
        raise RuntimeError(f"Could not read the design rules from {path}: {e}") from None
    rules = data.get("board", {}).get("design_settings", {}).get("rules", {})
    return rules_from_mapping(rules, source=path)
