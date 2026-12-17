"""JSON files of the tools, next to the project.

Inside the .kicad_pro is not possible: KiCad deletes what it does not know when saving.
"""
import json
import math
import os
from typing import Callable

from .errors import UserError


def read_file(folder: str, filename: str, check: Callable[[object], list]) -> list:
    """What 'check' returns with the content, or an empty list if there is no file."""
    path = os.path.join(folder, filename)
    if not folder or not os.path.isfile(path):
        return []
    try:
        with open(path, encoding="utf-8-sig") as file:
            return check(json.load(file))
    except (OSError, ValueError) as e:
        # Without the data loaded nothing is saved, so the file is not overwritten.
        raise UserError(f"Could not read {path}: {e}\nFix or move that file and try again.") from None


def write_file(folder: str, filename: str, data: dict) -> None:
    if not os.path.isdir(folder):
        raise UserError("The folder of the project no longer exists, so nothing was saved.")
    path = os.path.join(folder, filename)
    partial = path + ".tmp"
    try:
        with open(partial, "w", encoding="utf-8") as file:
            json.dump(data, file, indent=2, ensure_ascii=False)
        os.replace(partial, path)
    except OSError as e:
        raise UserError(f"The changes could not be saved in {path}: {e.strerror or e}") from None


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
