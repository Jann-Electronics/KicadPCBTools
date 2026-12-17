import os
from typing import TYPE_CHECKING

from tools.project_exporter.utils.errors import ExportError
from tools.project_exporter.utils.text import sanitize_filename
from tools.project_exporter.utils.variable_resolver import resolve_variables

if TYPE_CHECKING:
    from tools.project_exporter.managers.project_manager import ProjectManager


def join_folder(base: str, folder: str) -> str:
    """The folder of an output inside the common folder, unless it is absolute or starts with ${KIPRJMOD}."""
    folder = folder.strip()
    if folder.startswith("${KIPRJMOD}") or os.path.isabs(folder):
        return folder
    return "/".join(part for part in (base.strip().rstrip("\\/"), folder) if part)


def build_output_file(
    project: "ProjectManager",
    path_template: str,
    name_template: str,
    default_name: str,
    extension: str,
) -> str:
    """Build the absolute path of the output file.

    - Empty path: project folder.
    - Relative path: relative to the project folder.
    - If the board is not saved there is no project folder, so only
      an absolute path is accepted (before, it wrote to the KiCad working directory).
    """
    project_path = project.get_project_path()
    directory = resolve_variables(path_template, project).strip()

    if not directory:
        if not project_path:
            raise ExportError(
                "The board is not saved, so there is no project folder to write in. "
                "Save the board or choose a full path."
            )
        directory = project_path
    elif not os.path.isabs(directory):
        if not project_path:
            raise ExportError(
                f"The output folder '{directory}' is relative to the project, but the board is not saved. "
                "Save the board or choose a full path."
            )
        directory = os.path.join(project_path, directory)

    name = sanitize_filename(resolve_variables(name_template, project)) or sanitize_filename(default_name)

    suffix = f".{extension}"
    if name.lower().endswith(suffix):
        name = name[: -len(suffix)]

    return os.path.normpath(os.path.join(directory, name + suffix))
