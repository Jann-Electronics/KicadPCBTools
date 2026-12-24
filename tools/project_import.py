"""Brings to this project what the tools kept in another one."""
import os
from dataclasses import dataclass
from typing import Callable
from uuid import uuid4

from host.errors import UserError
from host.project_file import read_section, write_sections
from host.tool import Tool, command

from .board_rotate.home import read_saved, write_saved
from .impedance_profiles.storage import read_profiles, write_profiles
from .label_editor.design import read_templates, write_templates
from .project_exporter.config import SECTION as OUTPUTS_SECTION
from .project_exporter.config import check_section, section_of
from .project_exporter.managers.bom_manager import BOMManager
from .project_exporter.managers.pnp_manager import PickAndPlaceManager
from .project_exporter.managers.project_manager import ProjectManager
from .project_exporter.models.board import BoardSnapshot
from .project_exporter.models.configs import BOM_SECTION, PNP_SECTION


@dataclass(frozen=True)
class Part:
    """'write' gets the project folder and what 'read' returned from the other one, and says what was done."""

    id: str
    tool: str
    name: str
    read: Callable[[str], object]
    detail: Callable[[object], str]
    write: Callable[[str, object], str]
    replaces: bool = False


def _table(section: str, manager_type) -> Callable[[str], dict]:
    def check(data) -> dict:
        manager_type(ProjectManager(BoardSnapshot())).import_data(data)
        return data

    return lambda folder: read_section(folder, section, check)


def _replace(section: str, wrap: Callable = lambda data: data) -> Callable[[str, object], str]:
    def write(folder: str, data) -> str:
        write_sections(folder, {section: wrap(data)})
        return "imported"

    return write


def _add(read: Callable, save: Callable) -> Callable[[str, list[dict]], str]:
    def write(folder: str, new: list[dict]) -> str:
        own = read(folder)
        joined = join(own, new)
        added = len(joined) - len(own)
        if added:
            save(folder, joined)
        return f"{added} added" + (f", {len(new) - added} already here" if added < len(new) else "")

    return write


def join(own: list[dict], new: list[dict]) -> list[dict]:
    """Nothing of the project changes: what is equal is not repeated, and a name in use gets a number."""
    def content(item: dict) -> dict:
        return {key: value for key, value in item.items() if key != "id"}

    joined = list(own)
    for item in new:
        if any(content(item) == content(other) for other in joined):
            continue
        item = dict(item)
        if "id" in item and any(item["id"] == other["id"] for other in joined):
            item["id"] = str(uuid4())
        names = {other["name"] for other in joined}
        name, number = item["name"], 2
        while item["name"] in names:
            item["name"] = f"{name} ({number})"
            number += 1
        joined.append(item)
    return joined


def _names(items: list[dict]) -> str:
    more = f" and {len(items) - 4} more" if len(items) > 4 else ""
    return ", ".join(item["name"] for item in items[:4]) + more


def _columns(data: dict) -> str:
    grouped = data.get("grouped_by")
    return ", ".join(p["rename"] or p["field"] for p in data.get("parameters", [])) + (f". Grouped by {grouped}" if grouped else "")


def _write_views(folder: str, views: list[dict]) -> None:
    saved = read_saved(folder)
    saved.views = views
    write_saved(folder, saved)


def _views(folder: str) -> list[dict]:
    return read_saved(folder).views


# The groups of vias and the home of Board Rotate are left out: they belong to the items of one board.
PARTS = [
    Part("outputs", "project-exporter", "Project Exporter outputs",
         lambda folder: read_section(folder, OUTPUTS_SECTION, check_section),
         lambda config: f"{len(config['outputs'])} outputs with their folders and options",
         _replace(OUTPUTS_SECTION, section_of), replaces=True),
    Part("bom", "project-exporter", "BOM", _table(BOM_SECTION, BOMManager), _columns, _replace(BOM_SECTION), replaces=True),
    Part("pnp", "project-exporter", "Pick and Place", _table(PNP_SECTION, PickAndPlaceManager),
         lambda _data: "Column names, origin, units and filters", _replace(PNP_SECTION), replaces=True),
    Part("profiles", "impedance-profiles", "Impedance profiles", read_profiles, _names, _add(read_profiles, write_profiles)),
    Part("templates", "label-editor", "Silkscreen Art templates", read_templates, _names, _add(read_templates, write_templates)),
    Part("views", "board-rotate", "Board Rotate views", _views, _names, _add(_views, _write_views)),
]


class ImportTool(Tool):
    id = "import"

    @command
    def find(self) -> dict | None:
        """What can be brought from the folder the user chooses, or None if cancelled."""
        folder = self._project()
        source = self.host.dialogs.folder(os.path.dirname(folder))
        if not source:
            return None
        if os.path.normcase(os.path.realpath(source)) == os.path.normcase(os.path.realpath(folder)):
            raise UserError("That is the folder of this project. Choose the one of another project.")
        found = [item for part in PARTS if (item := _look(part, source, folder))]
        if not found:
            raise UserError(f"There is nothing to import in {source}. Choose the folder that has the .kicad_pro file.")
        return {"folder": folder, "source": source, "parts": found}

    @command
    def run(self, folder: str, source: str, ids: list[str]) -> list[dict]:
        """One result per part: one failing does not stop the others."""
        if self._project() != folder:
            raise UserError("KiCad switched to another project, so nothing was imported.")
        results = []
        for part in PARTS:
            if part.id not in ids:
                continue
            result = {"id": part.id, "name": part.name, "tool": part.tool, "done": "", "error": ""}
            try:
                result["done"] = part.write(folder, part.read(source))
            except UserError as e:
                result["error"] = str(e)
            results.append(result)
        return results

    def _project(self) -> str:
        folder = self.host.get_board().document.project.path
        if not folder:
            raise UserError("Save the board in KiCad first: what is imported is kept next to it.")
        return folder


def _look(part: Part, source: str, folder: str) -> dict | None:
    item = {"id": part.id, "name": part.name, "detail": "", "replaces": False, "error": ""}
    try:
        data = part.read(source)
        if not data:
            return None
        item["detail"] = part.detail(data)
    except UserError as e:
        return {**item, "error": str(e)}
    if part.replaces:
        try:
            item["replaces"] = bool(part.read(folder))
        except UserError:
            item["replaces"] = True
    return item
