"""The exporter configuration, next to the project.

The BOM and Pick and Place columns and options stay in their usual files.
"""
import os
import re

from host.project_file import read_file, write_file

from .managers.bom_manager import BOMManager
from .managers.pnp_manager import PickAndPlaceManager
from .models.configs import OUTPUT_FORMATS
from .outputs import BOM, DEFAULT_BASE, PNP, check_config, default_config

FILENAME = "project_export.json"
VERSION = 1
PROJECT_FOLDER = "${KIPRJMOD}"

Managers = dict[str, BOMManager | PickAndPlaceManager]


def read_config(folder: str, managers: Managers, copper: list[str], schematic: bool = True) -> dict:
    """The one saved in 'folder' or, if none, the default with the folder BOM and Pick and Place already had."""
    return read_file(folder, FILENAME, _check) or _adopt(default_config(copper, schematic), managers)


def write_config(folder: str, config: dict) -> str:
    write_file(folder, FILENAME, {"version": VERSION, **config})
    return os.path.join(folder, FILENAME)


def _check(data) -> dict:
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
