import os
from dataclasses import asdict
from typing import List

from tools.project_exporter.managers.project_manager import ProjectManager
from tools.project_exporter.models.components import MOUNTING_SMD, Component
from tools.project_exporter.models.configs import (
    CONFIG_VERSION, COORDINATE_UNITS, OUTPUT_FORMATS, PNP_CONFIG_FILENAME, ROTATION_FORMATS,
    OriginConfig, Output, Placement,
)
from tools.project_exporter.models.field_item import FieldItem
from tools.project_exporter.models.origin import Coordinates, ORIGIN_DRILL, ORIGIN_GRID, ORIGINS_VALUES
from tools.project_exporter.models.table_data import TableData
from tools.project_exporter.utils.config_io import ConfigValidator, read_config, write_config
from tools.project_exporter.utils.errors import ExportError
from tools.project_exporter.utils.output_path import build_output_file
from tools.project_exporter.utils.table_data_exporter import export_table
from tools.project_exporter.utils.text import format_number, natural_key

MM_PER_INCH = 25.4


class PickAndPlaceManager:
    """Manager for Pick & Place data processing"""

    def __init__(self, project: ProjectManager):
        self._project = project

        self._parameters: List[FieldItem] = [
            FieldItem(index=0, parameter="Reference", show=True, rename=""),
            FieldItem(index=1, parameter="Footprint", show=True, rename=""),
            FieldItem(index=2, parameter="PosX", show=True, rename=""),
            FieldItem(index=3, parameter="PosY", show=True, rename=""),
            FieldItem(index=4, parameter="Rotation", show=True, rename=""),
            FieldItem(index=5, parameter="Side", show=True, rename=""),
        ]

        self._placement = Placement()
        self._origin = OriginConfig()
        self._output = Output(format=0, name=self.default_output_name(), path="")

        self._total_count = 0
        self._top_count = 0
        self._bottom_count = 0

        self._table_data = TableData(headers=self._headers(), components=[])

        # Errors when loading the configuration saved in the project (shown by the UI)
        self.load_errors: list[str] = []

        config_path = project.get_config_path(PNP_CONFIG_FILENAME)
        if config_path and os.path.isfile(config_path):
            try:
                self.import_configs(config_path)
            except ExportError as e:
                self.load_errors.append(str(e))

        self._update_table_data()

    def set_project(self, project: ProjectManager) -> None:
        """Switch to a new read of the board while keeping the configuration."""
        name_was_default = self._output.name == self.default_output_name()
        self._project = project
        if name_was_default:
            self._output.name = self.default_output_name()
        self._update_table_data()

    # ---------------------------------------------------------------------------- #
    #                                    Config                                    #
    # ---------------------------------------------------------------------------- #
    def get_include_top_components(self) -> bool:
        return self._placement.include_top

    def set_include_top_components(self, include: bool):
        self._placement.include_top = include
        self._update_table_data()

    def get_include_bottom_components(self) -> bool:
        return self._placement.include_bottom

    def set_include_bottom_components(self, include: bool):
        self._placement.include_bottom = include
        self._update_table_data()

    def get_smd_only(self) -> bool:
        return self._placement.smd_only

    def set_smd_only(self, smd_only: bool):
        self._placement.smd_only = smd_only
        self._update_table_data()

    def get_exclude_dnp(self) -> bool:
        return self._placement.exclude_dnp

    def set_exclude_dnp(self, exclude: bool):
        self._placement.exclude_dnp = exclude
        self._update_table_data()

    def get_coordinate_units(self) -> int:
        return self._placement.coordinate_units

    def set_coordinate_units(self, units: int):
        if 0 <= units < len(COORDINATE_UNITS):
            self._placement.coordinate_units = units
            self._update_table_data()

    def get_coordinate_units_list(self) -> List[str]:
        return COORDINATE_UNITS

    def get_rotation_format(self) -> int:
        return self._placement.rotation_format

    def set_rotation_format(self, rotation_format: int):
        if 0 <= rotation_format < len(ROTATION_FORMATS):
            self._placement.rotation_format = rotation_format
            self._update_table_data()

    def get_rotation_format_list(self) -> List[str]:
        return ROTATION_FORMATS

    # ---------------------------------------------------------------------------- #
    #                                 Preview table                                #
    # ---------------------------------------------------------------------------- #
    def _headers(self) -> list[str]:
        return [item.rename if item.rename else item.parameter for item in self._parameters]

    def _is_exported(self, comp: Component, is_bottom: bool) -> bool:
        placement = self._placement

        if is_bottom and not placement.include_bottom:
            return False
        if not is_bottom and not placement.include_top:
            return False
        if placement.smd_only and comp.attributes.mounting_style != MOUNTING_SMD:
            return False
        if placement.exclude_dnp and comp.attributes.do_not_populate:
            return False
        # "Exclude from position files" is the attribute that applies to this file;
        # "Exclude from BOM" must not affect it (e.g. fiducials: placed but not bought)
        if comp.attributes.exclude_from_position_files:
            return False
        return True

    def _update_table_data(self):
        components = sorted(
            self._project.get_all_components().values(),
            key=lambda c: natural_key(c.fields.get("Reference", "")),
        )

        origin = self._origin_coordinates()
        scale = 1.0 / MM_PER_INCH if self._placement.coordinate_units == 1 else 1.0

        self._total_count = len(components)
        self._top_count = 0
        self._bottom_count = 0
        rows = []

        for comp in components:
            is_bottom = comp.position.bottom
            if is_bottom:
                self._bottom_count += 1
            else:
                self._top_count += 1

            if not self._is_exported(comp, is_bottom):
                continue

            # KiCad uses Y downward internally; position files (and kicad-cli)
            # use Y upward, so the Y relative to the origin is negated
            x = (comp.position.x - origin.x) * scale
            y = -(comp.position.y - origin.y) * scale

            if self._origin.invert_x:
                x = -x
            if self._origin.invert_y:
                y = -y

            if self._placement.rotation_format == 1:  # Radians
                rotation = comp.position.angle.radians
            else:  # Degrees
                rotation = comp.position.angle.degrees

            rows.append([
                str(comp.fields.get("Reference", "")),
                str(comp.fields.get("Footprint", "")),
                format_number(x, 5),
                format_number(y, 5),
                format_number(rotation, 3),
                "Bottom" if is_bottom else "Top",
            ])

        self._table_data = TableData(headers=self._headers(), components=rows)

    def get_table_data(self) -> TableData:
        """Gets the current preview table data"""
        return self._table_data

    def modify_rename_from_preview_table(self, column: int, rename: str):
        """Rename the given column from the preview header"""
        if not 0 <= column < len(self._parameters):
            return
        self._parameters[column].rename = rename
        self._update_table_data()

    # ---------------------------------------------------------------------------- #
    #                                 Output format                                #
    # ---------------------------------------------------------------------------- #
    def set_output_format(self, file_format: int):
        if 0 <= file_format < len(OUTPUT_FORMATS):
            self._output.format = file_format

    def get_output_format(self) -> int:
        return self._output.format

    def get_output_format_list(self) -> List[str]:
        return OUTPUT_FORMATS

    def set_output_name(self, name: str):
        self._output.name = name

    def get_output_name(self) -> str:
        return self._output.name

    def set_output_path(self, path: str):
        self._output.path = path

    def get_output_path(self) -> str:
        return self._output.path

    # ---------------------------------------------------------------------------- #
    #                                    Origins                                   #
    # ---------------------------------------------------------------------------- #
    def _origin_coordinates(self) -> Coordinates:
        origins = self._project.get_origins()
        return origins.grid if self._origin.selected == ORIGIN_GRID else origins.drill

    def get_origins_list(self) -> List[str]:
        return ORIGINS_VALUES

    def get_selected_origin(self) -> int:
        return self._origin.selected

    def set_selected_origin(self, index: int):
        if 0 <= index < len(ORIGINS_VALUES):
            self._origin.selected = index
            self._update_table_data()

    def get_invert_x(self) -> bool:
        return self._origin.invert_x

    def set_invert_x(self, invert: bool):
        self._origin.invert_x = invert
        self._update_table_data()

    def get_invert_y(self) -> bool:
        return self._origin.invert_y

    def set_invert_y(self, invert: bool):
        self._origin.invert_y = invert
        self._update_table_data()

    # ---------------------------------------------------------------------------- #
    #                                   Counters                                   #
    # ---------------------------------------------------------------------------- #
    def get_total_components_count(self) -> int:
        """All footprints of the board (no filters)."""
        return self._total_count

    def get_top_components_count(self) -> int:
        return self._top_count

    def get_bottom_components_count(self) -> int:
        return self._bottom_count

    def get_output_components_count(self) -> int:
        """Components left in the file after applying the filters."""
        return len(self._table_data.components)

    # ---------------------------------------------------------------------------- #
    #                                Utility methods                               #
    # ---------------------------------------------------------------------------- #
    def get_project_manager(self) -> ProjectManager:
        return self._project

    def default_output_name(self) -> str:
        name = self._project.get_project_name()
        return f"{name}-PNP" if name else "PNP"

    def export_configs(self, path: str) -> str:
        """Save the current configuration to path and return the path written."""
        output = asdict(self._output)
        output["name_modified"] = self._output.name != self.default_output_name()

        data = {
            "version": CONFIG_VERSION,
            "parameters": [{"field": item.parameter, "rename": item.rename} for item in self._parameters],
            "config": asdict(self._placement),
            "output": output,
            "origin": asdict(self._origin),
        }
        return write_config(path, data)

    def save_to_project(self) -> str:
        path = self._project.get_config_path(PNP_CONFIG_FILENAME)
        if not path:
            raise ExportError("The board is not saved. Save it before keeping the configuration in the project.")
        return self.export_configs(path)

    def import_configs(self, path: str) -> None:
        """Load a configuration. If it is not valid nothing changes and ExportError is raised."""
        data = read_config(path)

        validator = ConfigValidator()
        version = validator.version(data)
        legacy = version < 2
        parameters = validator.parameters(data)

        config = validator.section(data, "config")
        defaults = Placement()
        placement = Placement(
            include_top=validator.boolean(config, "include_top", defaults.include_top, "config."),
            include_bottom=validator.boolean(config, "include_bottom", defaults.include_bottom, "config."),
            smd_only=validator.boolean(config, "smd_only", defaults.smd_only, "config."),
            exclude_dnp=validator.boolean(config, "exclude_dnp", defaults.exclude_dnp, "config."),
            coordinate_units=validator.index(config, "coordinate_units", COORDINATE_UNITS, defaults.coordinate_units, "config."),
            rotation_format=validator.index(config, "rotation_format", ROTATION_FORMATS, defaults.rotation_format, "config."),
        )

        origin_data = validator.section(data, "origin")
        # In format 1 the default value was 0 (which then meant the drill origin)
        origin = OriginConfig(
            selected=validator.index(origin_data, "selected", ORIGINS_VALUES, 0 if legacy else ORIGIN_DRILL, "origin."),
            invert_x=validator.boolean(origin_data, "invert_x", False, "origin."),
            invert_y=validator.boolean(origin_data, "invert_y", False, "origin."),
        )

        output = validator.output(data, self._output, self.default_output_name())
        validator.raise_if_errors(path)

        if legacy:
            # Format 1 had the origins swapped and did not negate Y. Translate the
            # values so an old configuration still gives exactly the same
            # coordinates as before (now with the right labels).
            origin.selected = ORIGIN_GRID if origin.selected == ORIGIN_DRILL else ORIGIN_DRILL
            origin.invert_y = not origin.invert_y

        # Apply: the JSON is the only source of truth for renames
        renames = {param.field: param.rename for param in parameters}
        for field in self._parameters:
            field.rename = renames.get(field.parameter, "")

        self._placement = placement
        self._origin = origin
        self._output = output
        self._update_table_data()

    def generate_file(self) -> str:
        """Write the Pick & Place file and return its path. Raises ExportError."""
        if not self._table_data.components:
            raise ExportError("No components match the current filters.")

        file_format = OUTPUT_FORMATS[self._output.format]
        file_path = build_output_file(
            self._project, self._output.path, self._output.name, self.default_output_name(), file_format
        )
        return export_table(file_path, self._table_data, file_format)
