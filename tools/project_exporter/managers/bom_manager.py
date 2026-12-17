import os
from typing import List

from tools.project_exporter.managers.project_manager import ProjectManager
from tools.project_exporter.models.components import Component
from tools.project_exporter.models.configs import BOM_CONFIG_FILENAME, CONFIG_VERSION, OUTPUT_FORMATS, Output
from tools.project_exporter.models.field_item import FieldItem
from tools.project_exporter.models.table_data import TableData
from tools.project_exporter.utils.config_io import ConfigValidator, read_config, write_config
from tools.project_exporter.utils.errors import ExportError
from tools.project_exporter.utils.output_path import build_output_file
from tools.project_exporter.utils.table_data_exporter import export_table
from tools.project_exporter.utils.text import natural_key

NO_GROUPING = -1
DEFAULT_COLUMNS = ("Reference", "Value", "Footprint")


class BOMManager:
    def __init__(self, project: ProjectManager):
        self._project = project

        # Special quantity column (always visible, first column)
        self._quantity_column = FieldItem(index=-1, parameter="Qty", show=True, rename="")
        # Index in _available_fields of the grouping field (NO_GROUPING if none)
        self._grouping_index: int = NO_GROUPING
        # Available fields of the project
        self._available_fields: list[FieldItem] = [
            FieldItem(i, param, False, "") for i, param in enumerate(project.get_all_unique_fields())
        ]
        self._output = Output(format=0, name=self.default_output_name(), path="")
        self._table_data = TableData(headers=[], components=[])

        # Errors when loading the configuration saved in the project (shown by the UI)
        self.load_errors: list[str] = []

        config_path = project.get_config_path(BOM_CONFIG_FILENAME)
        if config_path and os.path.isfile(config_path):
            try:
                self.import_configs(config_path)
            except ExportError as e:
                self.load_errors.append(str(e))

        self._update_table_data()

    def use_default_columns(self) -> None:
        """For a project without saved configuration: without columns there is nothing to export."""
        for item in self._available_fields:
            item.show = item.parameter in DEFAULT_COLUMNS
        self._update_table_data()

    def set_project(self, project: ProjectManager) -> None:
        """Switch to a new read of the board while keeping the configuration.

        Visible columns, renames and grouping are kept by field
        name; fields that no longer exist on the board disappear.
        """
        previous = {item.parameter: item for item in self._available_fields}
        grouping = (
            self._available_fields[self._grouping_index].parameter
            if self._grouping_index != NO_GROUPING else ""
        )
        name_was_default = self._output.name == self.default_output_name()

        self._project = project
        self._available_fields = []
        self._grouping_index = NO_GROUPING
        for i, param in enumerate(project.get_all_unique_fields()):
            old = previous.get(param)
            item = FieldItem(i, param, old.show if old else False, old.rename if old else "")
            self._available_fields.append(item)
            if param == grouping and item.show:
                self._grouping_index = i

        if name_was_default:
            self._output.name = self.default_output_name()
        self._update_table_data()

    # ---------------------------------------------------------------------------- #
    #                                 Config table                                 #
    # ---------------------------------------------------------------------------- #
    def get_visible_fields(self) -> list[FieldItem]:
        """Get the visible fields in the preview table"""
        return [item for item in self._available_fields if item.show]

    def get_available_fields(self) -> list[FieldItem]:
        """Get all current configuration data"""
        return self._available_fields.copy()

    def modify_item_from_config_table(self, row: int, show: bool, rename: str):
        """Update a specific configuration item"""
        if not 0 <= row < len(self._available_fields):
            return

        self._available_fields[row].show = show
        self._available_fields[row].rename = rename

        # The grouping list only offers visible fields: if the grouped field is hidden,
        # remove the grouping so the UI and the data match
        if not show and row == self._grouping_index:
            self._grouping_index = NO_GROUPING

        self._update_table_data()

    # ---------------------------------------------------------------------------- #
    #                                 Preview table                                #
    # ---------------------------------------------------------------------------- #
    def _bom_components(self) -> list[Component]:
        """Components that go to the BOM (no DNP or 'Exclude from BOM'), in natural order."""
        components = [
            c for c in self._project.get_all_components().values()
            if not c.attributes.do_not_populate and not c.attributes.exclude_from_bom
        ]
        components.sort(key=lambda c: natural_key(c.fields.get("Reference", "")))
        return components

    def _update_table_data(self):
        """Recalculate the preview table data"""
        items = [self._quantity_column] + self.get_visible_fields()
        headers = [item.rename if item.rename else item.parameter for item in items]

        # Without visible fields (only Qty), show only the header to avoid a blank table
        if len(items) == 1:
            self._table_data = TableData(headers=headers, components=[])
            return

        components = self._bom_components()
        rows = []

        if self._grouping_index != NO_GROUPING:
            group_param = self._available_fields[self._grouping_index].parameter

            # dict keeps insertion order: groups come out sorted by their
            # first reference, because the components are already sorted
            grouped: dict[str, list[Component]] = {}
            for component in components:
                key = str(component.fields.get(group_param, ""))
                grouped.setdefault(key, []).append(component)

            for comps in grouped.values():
                row = []
                for item in items:
                    if item is self._quantity_column:
                        row.append(str(len(comps)))
                    else:
                        values = {str(c.fields.get(item.parameter, "")) for c in comps}
                        row.append(", ".join(sorted((v for v in values if v), key=natural_key)))
                rows.append(row)
        else:
            for comp in components:
                row = []
                for item in items:
                    if item is self._quantity_column:
                        row.append("1")
                    else:
                        row.append(str(comp.fields.get(item.parameter, "")))
                rows.append(row)

        self._table_data = TableData(headers=headers, components=rows)

    def get_table_data(self) -> TableData:
        """Get the current preview table data"""
        return self._table_data

    def modify_rename_from_preview_table(self, column: int, rename: str):
        """Rename from the preview header.

        Column 0 is Qty; the rest match, in order, the visible fields.
        """
        if column == 0:
            self._quantity_column.rename = rename
        else:
            fields = self.get_visible_fields()
            if not 0 < column <= len(fields):
                return
            self._available_fields[fields[column - 1].index].rename = rename

        self._update_table_data()

    # ---------------------------------------------------------------------------- #
    #                                 Grouping list                                #
    # ---------------------------------------------------------------------------- #
    def set_grouping(self, index: int):
        """index is the position in get_grouping_list() (0 = No grouping)."""
        fields = self.get_visible_fields()
        if index <= 0 or index > len(fields):
            self._grouping_index = NO_GROUPING
        else:
            self._grouping_index = fields[index - 1].index

        self._update_table_data()

    def get_grouping(self) -> int:
        """Position of the current grouping in get_grouping_list()."""
        for i, item in enumerate(self.get_visible_fields()):
            if item.index == self._grouping_index:
                return i + 1  # +1 for "No grouping"
        return 0

    def get_grouping_list(self) -> List[str]:
        """Get the list of grouping options"""
        return ["No grouping"] + [item.rename if item.rename else item.parameter for item in self.get_visible_fields()]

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
    #                                Utility methods                               #
    # ---------------------------------------------------------------------------- #
    def get_project_manager(self) -> ProjectManager:
        return self._project

    def default_output_name(self) -> str:
        name = self._project.get_project_name()
        return f"{name}-BOM" if name else "BOM"

    def export_configs(self, path: str) -> str:
        """Save the current configuration to path and return the path written."""
        grouping = self._available_fields[self._grouping_index].parameter if self._grouping_index != NO_GROUPING else ""

        data = {
            "version": CONFIG_VERSION,
            "parameters": [{"field": item.parameter, "rename": item.rename} for item in self.get_visible_fields()],
            "grouped_by": grouping,
            "quantity_rename": self._quantity_column.rename,
            "output": {
                "format": self._output.format,
                "name": self._output.name,
                "path": self._output.path,
                "name_modified": self._output.name != self.default_output_name(),
            },
        }
        return write_config(path, data)

    def save_to_project(self) -> str:
        path = self._project.get_config_path(BOM_CONFIG_FILENAME)
        if not path:
            raise ExportError("The board is not saved. Save it before keeping the configuration in the project.")
        return self.export_configs(path)

    def import_configs(self, path: str) -> None:
        """Load a configuration. If it is not valid nothing changes and ExportError is raised."""
        data = read_config(path)

        validator = ConfigValidator()
        validator.version(data)
        parameters = validator.parameters(data)
        grouped_by = validator.string(data, "grouped_by", "")
        quantity_rename = validator.string(data, "quantity_rename", "")
        output = validator.output(data, self._output, self.default_output_name())
        validator.raise_if_errors(path)

        # Apply: the JSON is the only source of truth for columns and renames
        self._quantity_column.rename = quantity_rename

        by_param = {item.parameter: item for item in self._available_fields}
        for item in self._available_fields:
            item.show = False
            item.rename = ""

        for param in parameters:
            item = by_param.get(param.field)
            if item:
                item.show = True
                item.rename = param.rename

        group_item = by_param.get(grouped_by) if grouped_by else None
        self._grouping_index = group_item.index if group_item and group_item.show else NO_GROUPING

        self._output = output
        self._update_table_data()

    def generate_file(self) -> str:
        """Write the BOM and return the file path. Raises ExportError."""
        if not self.get_visible_fields():
            raise ExportError("Choose at least one column for the BOM.")

        if not self._table_data.components:
            raise ExportError(
                "There are no components for the BOM. "
                "DNP components and those marked 'Exclude from bill of materials' are left out."
            )

        file_format = OUTPUT_FORMATS[self._output.format]
        file_path = build_output_file(
            self._project, self._output.path, self._output.name, self.default_output_name(), file_format
        )
        return export_table(file_path, self._table_data, file_format)
