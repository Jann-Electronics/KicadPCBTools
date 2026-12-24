"""The list of outputs, kept in the project. The BOM and the Pick and Place have their own sections."""
import os
import re

from host.project_file import read_section

from .managers.bom_manager import BOMManager
from .managers.pnp_manager import PickAndPlaceManager
from .models.configs import OUTPUT_FORMATS
from .outputs import BOM, DEFAULT_BASE, PNP, check_config, default_config

SECTION = "project-exporter"
VERSION = 1
PROJECT_FOLDER = "${KIPRJMOD}"

Managers = dict[str, BOMManager | PickAndPlaceManager]


def read_config(folder: str, managers: Managers, copper: list[str], schematic: bool = True) -> dict:
    """The one saved in 'folder' or, if none, the default with the folder BOM and Pick and Place already had."""
    return read_section(folder, SECTION, check_section) or _adopt(default_config(copper, schematic), managers)


def section_of(config: dict) -> dict:
    return {"version": VERSION, **config}


def check_section(data) -> dict:
    if isinstance(data, dict) and data.get("version") != VERSION:
        raise ValueError(f"version {data.get('version')} is not supported.")
    return check_config(data)


def _adopt(config: dict, managers: Managers) -> dict:
    for output in config["outputs"]:
        if output["kind"] not in (BOM, PNP):
            continue
        manager = managers[output["kind"]]
        output["options"]["format"] = OUTPUT_FORMATS[manager.get_output_format()]
        if manager.get_output_name() != manager.default_output_name():
            output["file"] = manager.get_output_name()
        if manager.get_output_path().strip():
            output["folder"] = _relative_to_base(manager.get_output_path().strip())
    return config


def _relative_to_base(path: str) -> str:
    if os.path.isabs(path) or path.startswith("${"):
        return path
    first, *rest = re.split(r"[\\/]+", path.rstrip("\\/"))
    if first.lower() == DEFAULT_BASE and rest:
        return "/".join(rest)
    return "/".join([PROJECT_FOLDER, first, *rest])
