import os
import subprocess
import sys
import tempfile

from host.errors import UserError
from host.tool import Tool, command
from kipy.util.board_layer import canonical_name, is_copper_layer
from pcb.footprints import read_footprints
from pcb.outline import bounds_mm, read_edges

from .config import FILENAME, PROJECT_FOLDER, read_config, write_config
from .exporter import Exporter
from .jobs import Source, read_paper
from .managers.board_reader import read_board
from .managers.bom_manager import BOMManager
from .managers.pnp_manager import PickAndPlaceManager
from .managers.project_manager import ProjectManager
from .models.configs import BOM_CONFIG_FILENAME, OUTPUT_FORMATS, PNP_CONFIG_FILENAME
from .outputs import BOM, KINDS, PNP, check_config, default_config, new_output, source_of
from .utils.errors import ExportError
from .utils.output_path import join_folder
from .utils.variable_resolver import resolve_variables, variable_values

TABLE_FILES = {BOM: BOM_CONFIG_FILENAME, PNP: PNP_CONFIG_FILENAME}
PNP_OPTIONS = (
    "include_top_components", "include_bottom_components", "smd_only", "exclude_dnp",
    "coordinate_units", "rotation_format", "selected_origin", "invert_x", "invert_y",
)
# The order of the KiCad layers panel: inner copper goes between these two.
FIRST_LAYERS = ("F.Cu", "B.Cu", "F.Adhes", "B.Adhes", "F.Paste", "B.Paste", "F.SilkS", "B.SilkS", "F.Mask", "B.Mask",
                "Dwgs.User", "Cmts.User", "Eco1.User", "Eco2.User", "Edge.Cuts", "Margin", "F.CrtYd", "B.CrtYd",
                "F.Fab", "B.Fab")


class ProjectExporterTool(Tool):
    """'file' is always 'bom' or 'pnp'. The interface has the output configuration and sends it when exporting or saving."""

    id = "project-exporter"

    def __init__(self, host):
        super().__init__(host)
        self._project: ProjectManager | None = None
        self._managers: dict = {}
        self._layers: list[dict] = []
        # Files that could not be read: exporting does not overwrite them, only saving by hand.
        self._unreadable: set[str] = set()

    # Reading

    @command
    def open(self) -> dict:
        """'warnings' reports a saved configuration that could not be loaded."""
        self._read_project(keep=False)
        folder = self._project.get_project_path()
        warnings = [error for m in self._managers.values() for error in m.load_errors]
        if not os.path.isfile(os.path.join(folder, BOM_CONFIG_FILENAME)):
            self._managers[BOM].use_default_columns()
        self._unreadable = {TABLE_FILES[file] for file, m in self._managers.items() if m.load_errors}
        try:
            config = read_config(folder, self._managers, self._copper(), bool(self._schematic()))
        except UserError as e:
            warnings.append(str(e))
            self._unreadable.add(FILENAME)
            config = default_config(self._copper(), bool(self._schematic()))
        return {
            "folder": folder,
            "config": config,
            "kinds": {kind: new_output(kind, self._copper()) for kind in KINDS},
            "warnings": warnings,
            **self._board_state(),
        }

    @command
    def reload(self) -> dict:
        """Reads the board again without touching the configuration."""
        self._read_project()
        return self._board_state()

    @command
    def check(self) -> dict:
        """What changes in KiCad without the window noticing."""
        return {"unsaved": self._is_unsaved(self.host.get_board()), "schematicOpen": self._is_schematic_open()}

    def _board_state(self) -> dict:
        return {
            "layers": self._layers,
            "variables": variable_values(self._project),
            "hasSchematic": bool(self._schematic()),
            **self.check(),
            BOM: self._state(BOM),
            PNP: self._state(PNP),
        }

    def _read_project(self, keep: bool = True) -> None:
        board = self.host.get_board()
        project = ProjectManager(read_board(board))
        if keep and self._managers:
            for manager in self._managers.values():
                manager.set_project(project)
        else:
            self._managers = {BOM: BOMManager(project), PNP: PickAndPlaceManager(project)}
        self._project = project
        layers = sorted(board.get_enabled_layers(), key=_layer_order)
        self._layers = [{"name": canonical_name(layer), "label": board.get_layer_name(layer)} for layer in layers]

    def _copper(self) -> list[str]:
        return [layer["name"] for layer in self._layers if layer["name"].endswith(".Cu")]

    def _board_file(self) -> str:
        return os.path.join(self._project.get_project_path(), self._project.get_filename())

    def _schematic(self) -> str:
        path = self._project.get_config_path(f"{self._project.get_project_name()}.kicad_sch")
        return path if path and os.path.isfile(path) else ""

    def _is_schematic_open(self) -> bool:
        path = self._schematic()
        return bool(path) and os.path.exists(os.path.join(os.path.dirname(path), f"~{os.path.basename(path)}.lck"))

    def _is_unsaved(self, board) -> bool:
        """The API does not say it, so the file is compared with a copy of what is in the editor."""
        path = self._board_file()
        if not self._project.get_filename() or not os.path.isfile(path):
            return True
        with tempfile.TemporaryDirectory(prefix="pcb-tools-", ignore_cleanup_errors=True) as temp:
            copy = os.path.join(temp, "copy.kicad_pcb")
            board.save_as(copy, include_project=False)
            with open(copy, encoding="utf-8") as current, open(path, encoding="utf-8") as saved:
                return current.read() != saved.read()

    # BOM and Pick and Place

    def _state(self, file: str) -> dict:
        m = self._managers[file]
        table = m.get_table_data()
        state = {"headers": table.headers, "rows": table.components}
        if file == BOM:
            state["fields"] = [{"name": f.parameter, "show": f.show, "rename": f.rename} for f in m.get_available_fields()]
            state["groupings"] = m.get_grouping_list()
            state["grouping"] = m.get_grouping()
            state["notes"] = m.get_notes()
        else:
            state["options"] = {name: getattr(m, f"get_{name}")() for name in PNP_OPTIONS}
            state["origins"] = m.get_origins_list()
            state["total"] = m.get_total_components_count()
        return state

    @command
    def set_field(self, row: int, show: bool, rename: str) -> dict:
        self._managers[BOM].modify_item_from_config_table(row, show, rename)
        return self._state(BOM)

    @command
    def set_grouping(self, index: int) -> dict:
        self._managers[BOM].set_grouping(index)
        return self._state(BOM)

    @command
    def set_pnp_option(self, name: str, value: bool | int) -> dict:
        if name not in PNP_OPTIONS:
            raise ValueError(f"Unknown option: {name}")
        getattr(self._managers[PNP], f"set_{name}")(value)
        return self._state(PNP)

    @command
    def rename_column(self, file: str, column: int, rename: str) -> dict:
        self._managers[file].modify_rename_from_preview_table(column, rename)
        return self._state(file)

    @command
    def export_table_config(self, file: str, config: dict) -> str:
        """Path written, or '' if the dialog was cancelled."""
        self._apply(check_config(config))
        path = self.host.dialogs.save_json(self._project.get_project_path(), TABLE_FILES[file])
        if not path:
            return ""
        if not path.lower().endswith(".json"):
            path += ".json"
        return self._managers[file].export_configs(path)

    @command
    def import_table_config(self, file: str) -> dict | None:
        """Brings columns, options and format. The folder and the name stay as they were."""
        path = self.host.dialogs.open_json(self._project.get_project_path())
        if not path:
            return None
        m = self._managers[file]
        m.import_configs(path)
        return {**self._state(file), "format": OUTPUT_FORMATS[m.get_output_format()]}

    def _apply(self, config: dict) -> None:
        """The managers write the full folder to their file, so the previous plugin understands it."""
        for output in config["outputs"]:
            if output["kind"] in self._managers:
                m = self._managers[output["kind"]]
                m.set_output_format(OUTPUT_FORMATS.index(output["options"]["format"]))
                m.set_output_name(output["file"])
                m.set_output_path(join_folder(config["base"], output["folder"]))

    # Configuration

    @command
    def save(self, config: dict) -> str:
        self._unreadable.clear()
        return self._save(check_config(config))

    def _save(self, config: dict) -> str:
        folder = self._project.get_project_path()
        if not folder:
            raise ExportError("The board is not saved. Save it before keeping the configuration in the project.")
        self._apply(config)
        kinds = {output["kind"] for output in config["outputs"]}
        for file, m in self._managers.items():
            if file in kinds and TABLE_FILES[file] not in self._unreadable:
                m.save_to_project()
        if FILENAME not in self._unreadable:
            write_config(folder, config)
        return os.path.join(folder, FILENAME)

    @command
    def copy_config(self) -> dict | None:
        """The configuration of another project, or None if the dialog was cancelled. It is not saved by itself."""
        folder = self.host.dialogs.folder(os.path.dirname(self._project.get_project_path()))
        if not folder:
            return None
        found = [name for name in (FILENAME, *TABLE_FILES.values()) if os.path.isfile(os.path.join(folder, name))]
        if not found:
            raise ExportError(f"There is no export configuration in {folder}.")
        for file, name in TABLE_FILES.items():
            if name in found:
                self._managers[file].import_configs(os.path.join(folder, name))
        config = read_config(folder, self._managers, self._copper(), bool(self._schematic()))
        return {"config": config, BOM: self._state(BOM), PNP: self._state(PNP)}

    @command
    def pick_folder(self, base: str, current: str, is_base: bool = False) -> str | None:
        """Chosen folder, written relative to the base or to the project if it is inside. None if cancelled."""
        project = self._project.get_project_path()
        template = current if is_base else join_folder(base, current)
        start = os.path.normpath(os.path.join(project, resolve_variables(template, self._project)))
        while start and not os.path.isdir(start) and os.path.dirname(start) != start:
            start = os.path.dirname(start)
        path = self.host.dialogs.folder(start)
        if not path:
            return None
        if not project:
            return path
        if not is_base:
            inside = _inside(path, os.path.normpath(os.path.join(project, resolve_variables(base, self._project))))
            if inside is not None:
                return inside
        inside = _inside(path, project)
        if inside is None:
            return path
        return inside if is_base else "/".join(filter(None, (PROJECT_FOLDER, inside)))

    @command
    def pick_file(self, kind: str) -> str:
        """'kind' is 'sheet' or 'image'. Inside the project, the path stays relative to it."""
        project = self._project.get_project_path()
        path = self.host.dialogs.open_file(project, kind)
        inside = _inside(path, project) if path and project else None
        return path if inside is None else f"{PROJECT_FOLDER}/{inside}"

    # Export

    @command
    def export(self, config: dict, ids: list[str], names: dict[str, str], save: bool, progress) -> dict:
        """Exports the outputs 'ids'. If there are unsaved changes and 'save' is false, it does nothing and reports it."""
        config = check_config(config)
        outputs = [output for output in config["outputs"] if output["id"] in ids]
        if not outputs:
            raise ExportError("Choose at least one output.")
        progress("Reading the board...")
        self._read_project()
        if not self._project.get_project_path():
            raise ExportError("The board is not saved. Save it in KiCad first.")
        board = self.host.get_board()
        if any(source_of(output) == "board" for output in outputs) and self._is_unsaved(board):
            if not save:
                return {"results": [], "state": {**self._board_state(), "unsaved": True}}
            progress("Saving the board...", False)
            board.save()
        self._apply(config)
        tables = {file: manager.generate_file for file, manager in self._managers.items()}
        exporter = Exporter(self._project, self._source(board), tables, progress, self._table_notes(config, ids))
        results = exporter.run(config["base"], outputs, names, self._cli_path())
        warning = ""
        try:
            self._save(config)
        except UserError as e:
            warning = str(e)
        return {"results": results, "state": self._board_state(), "warning": warning}

    def _table_notes(self, config: dict, ids: list[str]) -> dict[str, list[str]]:
        origins = {output["options"]["origin"] for output in config["outputs"]
                   if output["kind"] == "gerbers" and (output["enabled"] or output["id"] in ids)}
        pnp = [note for origin in sorted(origins) for note in self._managers[PNP].get_notes(origin == "drill")]
        return {BOM: self._managers[BOM].get_notes(), PNP: pnp}

    def _source(self, board) -> Source:
        bounds = bounds_mm(read_edges(board, read_footprints(board)))
        path = self._board_file()
        with open(path, encoding="utf-8") as file:
            paper = read_paper(file.read(4000))
        project = self._project
        revision = f"Rev {project.get_revision()}" if project.get_revision() else ""
        return Source(
            board=path, schematic=self._schematic(), layers=[layer["name"] for layer in self._layers], copper=self._copper(),
            size=(bounds[2] - bounds[0], bounds[3] - bounds[1]) if bounds else None, paper=paper,
            title=project.get_project_name(),
            unfilled=sum(not zone.is_rule_area() and any(map(is_copper_layer, zone.layers))
                         and not (zone.filled and zone.filled_polygons) for zone in board.get_zones()),
            subtitle=", ".join(part for part in (project.get_title(), revision, project.get_company()) if part),
        )

    def _cli_path(self) -> str:
        return self.host.kicad.get_kicad_binary_path("kicad-cli")

    @command
    def open_folder(self, base: str) -> None:
        folder = os.path.normpath(os.path.join(self._project.get_project_path(), resolve_variables(base, self._project)))
        if not os.path.isdir(folder):
            folder = self._project.get_project_path()
        if sys.platform == "win32":
            os.startfile(folder)
        else:
            subprocess.Popen(["open" if sys.platform == "darwin" else "xdg-open", folder])


def _layer_order(layer) -> tuple[float, int]:
    name = canonical_name(layer)
    if name in FIRST_LAYERS:
        return FIRST_LAYERS.index(name), 0
    if is_copper_layer(layer):
        return 0.5, int("".join(filter(str.isdigit, name)))
    return len(FIRST_LAYERS), layer


def _inside(path: str, folder: str) -> str | None:
    """'path' relative to 'folder', with forward slashes, or None if it is outside."""
    try:
        relative = os.path.relpath(path, folder)
    except ValueError:
        return None  # Another disk drive.
    if relative == os.curdir:
        return ""
    return None if relative.split(os.sep)[0] == os.pardir else relative.replace(os.sep, "/")
