"""What the tools keep in the project: one JSON file next to it, with a section for each tool.

Inside the .kicad_pro is not possible: KiCad deletes what it does not know when saving.
"""
import json
import math
import os
from typing import Callable, TypeVar

from .errors import UserError

T = TypeVar("T")
FILENAME = "pcb_tools.json"
VERSION = 1
# Each section had its own file up to version 1.1.0. They are read while the section is missing, and never changed.
OLD_FILES = {
    "via-stitching": "via_groups.json",
    "route-shielding": "shielding_groups.json",
    "board-rotate": "slimeki-rotate.json",
    "impedance-profiles": "impedance_profiles.json",
    "label-editor": "label_templates.json",
    "project-exporter": "project_export.json",
    "bom": "bom_config.json",
    "pick-and-place": "pnp_config.json",
}


def read_section(folder: str, section: str, check: Callable[[object], T]) -> T | list:
    """What 'check' returns with the content, or an empty list if nothing was saved."""
    if not folder:
        return []
    path = os.path.join(folder, FILENAME)
    sections = _read_sections(folder)
    if section in sections:
        data = sections[section]
    else:
        path = os.path.join(folder, OLD_FILES.get(section, ""))
        if not os.path.isfile(path):
            return []
        data = _read_json(path)
    try:
        return check(data)
    except ValueError as e:
        # Without the data loaded nothing is saved, so the file is not overwritten.
        raise _unreadable(path, e) from None


def has_section(folder: str, section: str) -> bool:
    """Whether it is in the file of the project, and not only in the old one."""
    return section in _read_sections(folder)


def file_problem(folder: str) -> str:
    """Why the file of the project cannot be read, or ''."""
    try:
        _read_sections(folder)
    except UserError as e:
        return str(e)
    return ""


def write_sections(folder: str, sections: dict[str, object]) -> None:
    """The other sections stay as they are. None takes a section away."""
    if not os.path.isdir(folder):
        raise UserError("The folder of the project no longer exists, so nothing was saved.")
    path = os.path.join(folder, FILENAME)
    data = {"version": VERSION, "tools": {
        name: content for name, content in {**_read_sections(folder), **sections}.items() if content is not None}}
    try:
        write_json(path, data)
    except OSError as e:
        raise UserError(f"The changes could not be saved in {path}: {e.strerror or e}") from None


def write_json(path: str, data) -> None:
    """The file changes only once everything is written: cut half way, the one from before stays."""
    partial = path + ".tmp"
    with open(partial, "w", encoding="utf-8") as file:
        json.dump(data, file, indent=2, ensure_ascii=False)
    os.replace(partial, path)


def _read_sections(folder: str) -> dict:
    path = os.path.join(folder, FILENAME)
    if not os.path.isfile(path):
        return {}
    data = _read_json(path)
    if not isinstance(data, dict) or not isinstance(data.get("tools"), dict):
        raise _unreadable(path, "it has no list of tools.")
    if data.get("version") != VERSION:
        raise _unreadable(path, f"version {data.get('version')} is not supported.")
    return data["tools"]


def _read_json(path: str):
    try:
        with open(path, encoding="utf-8-sig") as file:
            return json.load(file)
    except (OSError, ValueError) as e:
        raise _unreadable(path, e) from None


def _unreadable(path: str, reason) -> UserError:
    return UserError(f"Could not read {path}: {reason}\nFix or move that file and try again.")


def check_list(data, key: str, version: int) -> list:
    if not isinstance(data, dict) or not isinstance(data.get(key), list):
        raise ValueError(f"it has no list of {key}.")
    if data.get("version") != version:
        raise ValueError(f"version {data.get('version')} is not supported.")
    return data[key]


def check_fields(data, fields: dict[str, type], owner: str, optional: set[str] = frozenset()) -> dict:
    """Only the requested fields, if all have their type. Those in 'optional' may be missing."""
    if not isinstance(data, dict):
        raise ValueError(f"{owner} is not valid.")
    for key, kind in fields.items():
        value = data.get(key)
        if value is None and key in optional:
            continue
        if kind is float:
            valid = is_number(value)
        else:
            valid = type(value) is kind
        if not valid:
            raise ValueError(f"'{key}' is missing or not valid in {owner}.")
    return {key: data.get(key) for key in fields}


def is_number(value) -> bool:
    return type(value) in (int, float) and math.isfinite(value)
