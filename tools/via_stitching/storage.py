"""The options of each group, in via_groups.json next to the project, so the group can be edited."""
from host.project_file import check_fields, check_list, read_file, write_file

from .types import PatternKind

FILENAME = "via_groups.json"
VERSION = 1
# Groups that are not on the board stay in the file: Ctrl+Z can bring them back, and a project can have more boards.
MAX_GROUPS = 200
_FIELDS = {"id": str, "clearance": float, "grid": float, "pattern": str, "refill": bool,
           "skipZones": list, "crossZones": list, "singleZones": list}


def _check(data) -> list[dict]:
    groups = [check_fields(g, _FIELDS, "a group") for g in check_list(data, "groups", VERSION)]
    for group in groups:
        PatternKind(group["pattern"])
        if not all(isinstance(i, str) for i in group["skipZones"] + group["crossZones"] + group["singleZones"]):
            raise ValueError("the zones of a group are not valid.")
    return groups


def read_groups(folder: str) -> dict[str, dict]:
    """Options by group id. The net and the size of the via come from the board."""
    return {g["id"]: {k: v for k, v in g.items() if k != "id"} for g in read_file(folder, FILENAME, _check)}


def save_group(folder: str, group_id: str, options: dict) -> None:
    groups = read_groups(folder)
    groups.pop(group_id, None)
    groups[group_id] = {k: options[k] for k in _FIELDS if k != "id"}
    kept = list(groups.items())[-MAX_GROUPS:]
    write_file(folder, FILENAME, {"version": VERSION, "groups": [{"id": i, **o} for i, o in kept]})
