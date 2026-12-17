"""Resolve ${VAR} placeholders in strings using project metadata.

Supported variables: KIPRJMOD (the project folder), PROJECTNAME, FILENAME, TITLE, COMPANY, REVISION, DATE, TIME.
"""
import datetime
import re
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from tools.project_exporter.managers.project_manager import ProjectManager


_PLACEHOLDER_RE = re.compile(r"\$\{([A-Z_]+)\}")


def resolve_variables(template: str, manager: "ProjectManager | None") -> str:
    """Replace ${VAR} in template. Unknown placeholders are left as is."""
    if not template or "${" not in template:
        return template

    values = variable_values(manager)

    def _sub(match: re.Match) -> str:
        key = match.group(1)
        return values.get(key, match.group(0))

    return _PLACEHOLDER_RE.sub(_sub, template)


def variable_values(manager: "ProjectManager | None") -> dict[str, str]:
    now = datetime.datetime.now()
    return {
        "KIPRJMOD": manager.get_project_path() if manager else "",
        "PROJECTNAME": manager.get_project_name() if manager else "",
        "FILENAME": manager.get_filename() if manager else "",
        "TITLE": manager.get_title() if manager else "",
        "COMPANY": manager.get_company() if manager else "",
        "REVISION": manager.get_revision() if manager else "",
        "DATE": now.strftime("%Y-%m-%d"),
        "TIME": now.strftime("%H-%M-%S"),
    }
