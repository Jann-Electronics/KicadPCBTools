"""What is drawn and not placed yet, in the file of the project: closing the window does not lose it."""
from host.project_file import has_section, read_section, write_sections

SECTION = "differential-pairs"
VERSION = 1


def read_draft(folder: str) -> dict | None:
    def check(data) -> dict:
        if not isinstance(data, dict) or not isinstance(data.get("sketch"), dict):
            raise ValueError("it has no drawing of differential pairs.")
        if data.get("version") != VERSION:
            raise ValueError(f"version {data.get('version')} is not supported.")
        return data["sketch"]

    return read_section(folder, SECTION, check) or None


def write_draft(folder: str, sketch: dict | None) -> None:
    if sketch is not None:
        write_sections(folder, {SECTION: {"version": VERSION, "sketch": sketch}})
    elif folder and has_section(folder, SECTION):
        write_sections(folder, {SECTION: None})
