import os
from typing import Dict

from tools.project_exporter.models.board import BoardSnapshot
from tools.project_exporter.models.components import Component, FIELDS_DEFAULT
from tools.project_exporter.models.origin import BoardOrigins


class ProjectManager:
    """Board data already read (BoardSnapshot), in millimetres.

    It does not talk to KiCad: managers/board_reader.py does the reading. So the managers
    are tested without KiCad and the board is read again by creating another ProjectManager.
    """

    def __init__(self, snapshot: BoardSnapshot):
        self._snapshot = snapshot

        # Sort fields: first FIELDS_DEFAULT (in order), then the rest alphabetically
        unique_fields = {name for component in snapshot.components.values() for name in component.fields}
        rest = sorted(f for f in unique_fields if f not in FIELDS_DEFAULT)
        self._fields = list(FIELDS_DEFAULT) + rest

    def get_project_path(self) -> str:
        return self._snapshot.project_path

    def get_project_name(self) -> str:
        return self._snapshot.project_name

    def get_filename(self) -> str:
        return self._snapshot.filename

    def get_title(self) -> str:
        return self._snapshot.title

    def get_company(self) -> str:
        return self._snapshot.company

    def get_revision(self) -> str:
        return self._snapshot.revision

    def get_config_path(self, filename: str) -> str:
        """Path of a configuration file inside the project ("" if the board is not saved)."""
        project_path = self._snapshot.project_path
        return os.path.join(project_path, filename) if project_path else ""

    def get_all_components(self) -> Dict[str, Component]:
        return self._snapshot.components

    def get_all_unique_fields(self) -> list[str]:
        """Returns all unique fields present in the components."""
        return list(self._fields)

    def get_origins(self) -> BoardOrigins:
        return self._snapshot.origins
