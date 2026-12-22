"""The options of each group, in a file next to the project, so the group can be edited."""
from typing import Callable

from host.project_file import check_fields, check_list, read_file, write_file

VERSION = 1
# Groups that are not on the board stay in the file: Ctrl+Z can bring them back, and a project can have more boards.
MAX_GROUPS = 200


class GroupStore:
    """The net and the size of the via are not kept: they come from the board."""

    def __init__(self, filename: str, fields: dict[str, type], check: Callable[[dict], object],
                 optional: frozenset[str] = frozenset()):
        """check raises ValueError if the values of a group are not valid. Lists hold ids."""
        self.filename = filename
        self._fields = {"id": str, **fields}
        self._check_values = check
        self._optional = optional

    def _check(self, data) -> list[dict]:
        groups = [check_fields(g, self._fields, "a group", self._optional) for g in check_list(data, "groups", VERSION)]
        for group in groups:
            self._check_values(group)
            if not all(isinstance(i, str) for ids in group.values() if isinstance(ids, list) for i in ids):
                raise ValueError("the items of a group are not valid.")
        return groups

    def read(self, folder: str) -> dict[str, dict]:
        """Options by group id."""
        return {g["id"]: {k: v for k, v in g.items() if k != "id"} for g in read_file(folder, self.filename, self._check)}

    def save(self, folder: str, group_id: str, options: dict) -> None:
        groups = self.read(folder)
        groups.pop(group_id, None)
        groups[group_id] = {k: options.get(k) if k in self._optional else options[k] for k in self._fields if k != "id"}
        kept = list(groups.items())[-MAX_GROUPS:]
        write_file(folder, self.filename, {"version": VERSION, "groups": [{"id": i, **o} for i, o in kept]})
