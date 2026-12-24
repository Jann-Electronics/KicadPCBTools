"""What the BOM and the Pick and Place share: a table, how it is kept in the project and the file it goes to."""
from host.errors import UserError
from host.project_file import read_section
from tools.project_exporter.managers.project_manager import ProjectManager
from tools.project_exporter.models.configs import OUTPUT_FORMATS, Output
from tools.project_exporter.models.table_data import TableData
from tools.project_exporter.utils.output_path import build_output_file
from tools.project_exporter.utils.table_data_exporter import export_table


class TableManager:
    SECTION = ""  # Where it is kept in the project.
    SUFFIX = ""   # Of the name of its file.

    def __init__(self, project: ProjectManager):
        self._project = project
        self._output = Output(format=0, name=self.default_output_name(), path="")
        self._table_data = TableData(headers=[], components=[])
        self.load_errors: list[str] = []  # What could not be loaded from the project, for the UI.
        self.loaded = False  # Whether the project had something saved.

    def _load(self) -> None:
        try:
            self.loaded = bool(read_section(self._project.get_project_path(), self.SECTION, self.import_data))
        except UserError as e:
            self.load_errors.append(str(e))

    def import_data(self, data) -> bool:
        raise NotImplementedError

    def get_table_data(self) -> TableData:
        return self._table_data

    def default_output_name(self) -> str:
        name = self._project.get_project_name()
        return f"{name}-{self.SUFFIX}" if name else self.SUFFIX

    def set_output_format(self, file_format: int):
        if 0 <= file_format < len(OUTPUT_FORMATS):
            self._output.format = file_format

    def get_output_format(self) -> int:
        return self._output.format

    def set_output_name(self, name: str):
        self._output.name = name

    def get_output_name(self) -> str:
        return self._output.name

    def set_output_path(self, path: str):
        self._output.path = path

    def get_output_path(self) -> str:
        return self._output.path

    def _write_table(self) -> str:
        file_format = OUTPUT_FORMATS[self._output.format]
        path = build_output_file(self._project, self._output.path, self._output.name, self.default_output_name(), file_format)
        return export_table(path, self._table_data, file_format)
