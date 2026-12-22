"""The options of each group, kept in the project, so the group can be edited."""
from typing import Callable

from host.project_file import check_fields, check_list, read_section, write_sections

VERSION = 1
# Groups that are not on the board stay in the file: Ctrl+Z can bring them back, and a project can have more boards.
MAX_GROUPS = 200
# 'clearance' is only in the groups made before 'extraClearance': it was the whole clearance.
_SHARED = {"id": str, "clearance": float, "extraClearance": float, "refill": bool}
_OPTIONAL = frozenset({"clearance", "extraClearance"})


class GroupStore:
    """The net and the size of the via are not kept: they come from the board."""

    def __init__(self, section: str, fields: dict[str, type], check: Callable[[dict], object],
                 added: dict | None = None):
        """fields are the ones only this tool has. check raises ValueError if the values of a group are not valid. Lists hold ids.

        added has the values for the groups made before those fields existed.
        """
        self.section = section
        self._fields = {**_SHARED, **fields}
        self._check_values = check
        self._added = added or {}

    def _check(self, data) -> list[dict]:
        groups = [check_fields({**self._added, **g} if isinstance(g, dict) else g, self._fields, "a group", _OPTIONAL)
                  for g in check_list(data, "groups", VERSION)]
        for group in groups:
            self._check_values(group)
            if not all(isinstance(i, str) for ids in group.values() if isinstance(ids, list) for i in ids):
                raise ValueError("the items of a group are not valid.")
        return groups

    def read(self, folder: str) -> dict[str, dict]:
        """Options by group id."""
        return {g["id"]: {k: v for k, v in g.items() if k != "id"} for g in read_section(folder, self.section, self._check)}

    def save(self, folder: str, group_id: str, options: dict) -> None:
        groups = self.read(folder)
        groups.pop(group_id, None)
        groups[group_id] = {k: options.get(k) if k in _OPTIONAL else options[k] for k in self._fields if k != "id"}
        kept = list(groups.items())[-MAX_GROUPS:]
        write_sections(folder, {self.section: {"version": VERSION, "groups": [{"id": i, **o} for i, o in kept]}})
