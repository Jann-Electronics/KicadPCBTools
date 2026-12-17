from dataclasses import dataclass, field
from typing import Dict

from tools.project_exporter.models.components import Component
from tools.project_exporter.models.origin import BoardOrigins, Coordinates


@dataclass
class BoardSnapshot:
    """The board as plain data, already in millimetres. It does not depend on kipy.

    project_path, project_name and filename are empty if the board is not saved.
    """

    project_path: str = ""
    project_name: str = ""
    filename: str = ""
    title: str = ""
    company: str = ""
    revision: str = ""
    origins: BoardOrigins = field(
        default_factory=lambda: BoardOrigins(grid=Coordinates(0.0, 0.0), drill=Coordinates(0.0, 0.0))
    )
    components: Dict[str, Component] = field(default_factory=dict)  # by footprint UUID
