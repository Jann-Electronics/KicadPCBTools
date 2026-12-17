"""Reading, writing and validation of the configuration JSON files."""

import json
import os
from typing import Sequence

from tools.project_exporter.utils.errors import ExportError
from tools.project_exporter.models.configs import CONFIG_VERSION, OUTPUT_FORMATS, Output, Parameter


def write_config(path: str, data: dict) -> str:
    try:
        directory = os.path.dirname(path)
        if directory:
            os.makedirs(directory, exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=4, ensure_ascii=False)
    except OSError as e:
        raise ExportError(f"Could not save the configuration in {path}: {e.strerror or e}") from e
    return path


def read_config(path: str) -> dict:
    try:
        with open(path, "r", encoding="utf-8-sig") as f:
            data = json.load(f)
    except OSError as e:
        raise ExportError(f"Could not read {path}: {e.strerror or e}") from e
    except (ValueError, UnicodeDecodeError) as e:
        raise ExportError(f"{path} is not a valid JSON file: {e}") from e

    if not isinstance(data, dict):
        raise ExportError(f"{path} does not contain a configuration.")

    return data


class ConfigValidator:
    """Reads values from a JSON checking types and ranges.

    It collects all errors to report them at once; the values that fail
    are replaced by the default value, but raise_if_errors() prevents applying them.
    """

    def __init__(self) -> None:
        self.errors: list[str] = []

    def raise_if_errors(self, path: str) -> None:
        if self.errors:
            raise ExportError(
                f"The configuration in {path} is not valid:\n- " + "\n- ".join(self.errors)
            )

    def version(self, data: dict) -> int:
        # Files without "version" are format 1 (before this fix)
        version = self.integer(data, "version", 1)
        if version > CONFIG_VERSION:
            self.errors.append(
                f"'version' = {version}: the file comes from a newer version of the plugin "
                f"(this one reads up to {CONFIG_VERSION})"
            )
        return version

    def section(self, data: dict, key: str) -> dict:
        value = data.get(key, {})
        if not isinstance(value, dict):
            self.errors.append(f"'{key}' must be an object")
            return {}
        return value

    def boolean(self, data: dict, key: str, default: bool, prefix: str = "") -> bool:
        if key not in data:
            return default
        value = data[key]
        if not isinstance(value, bool):
            self.errors.append(f"'{prefix}{key}' must be true or false")
            return default
        return value

    def string(self, data: dict, key: str, default: str, prefix: str = "") -> str:
        if key not in data:
            return default
        value = data[key]
        if not isinstance(value, str):
            self.errors.append(f"'{prefix}{key}' must be text")
            return default
        return value

    def integer(self, data: dict, key: str, default: int, prefix: str = "") -> int:
        if key not in data:
            return default
        value = data[key]
        if isinstance(value, bool) or not isinstance(value, int):
            self.errors.append(f"'{prefix}{key}' must be a whole number")
            return default
        return value

    def index(self, data: dict, key: str, options: Sequence[str], default: int, prefix: str = "") -> int:
        if key not in data:
            return default
        value = data[key]
        if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value < len(options):
            choices = ", ".join(f"{i} = {name}" for i, name in enumerate(options))
            self.errors.append(f"'{prefix}{key}' = {value!r} is not valid ({choices})")
            return default
        return value

    def parameters(self, data: dict, key: str = "parameters") -> list[Parameter]:
        raw = data.get(key, [])
        if not isinstance(raw, list):
            self.errors.append(f"'{key}' must be a list")
            return []

        result = []
        for i, item in enumerate(raw):
            prefix = f"{key}[{i}]."
            if not isinstance(item, dict):
                self.errors.append(f"'{key}[{i}]' must be an object")
                continue
            field = self.string(item, "field", "", prefix)
            rename = self.string(item, "rename", "", prefix)
            if not field:
                self.errors.append(f"'{prefix}field' cannot be empty")
                continue
            result.append(Parameter(field=field, rename=rename))
        return result

    def output(self, data: dict, current: Output, default_name: str) -> Output:
        """Read the "output" section; missing keys keep the current value."""
        section = self.section(data, "output")
        prefix = "output."

        file_format = self.index(section, "format", OUTPUT_FORMATS, current.format, prefix)
        name = self.string(section, "name", current.name, prefix)
        path = self.string(section, "path", current.path, prefix)
        # Without "name_modified" the file name is kept (same in BOM and P&P)
        name_modified = self.boolean(section, "name_modified", True, prefix)

        # name_modified=false: rebuild the name with the current project
        if not name_modified or not name.strip():
            name = default_name

        return Output(format=file_format, name=name, path=path, name_modified=name_modified)
