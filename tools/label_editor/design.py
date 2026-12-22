"""Shape of the data of a design. Saved in the label and in the templates, and edited by the interface."""
from host.project_file import check_fields, check_list, is_number, read_file, write_file

FILENAME = "label_templates.json"
VERSION = 1

CORNER = {"shape": str, "size": float, "angle": float}
ITEMS = {
    "rect": {"x": float, "y": float, "width": float, "height": float, "corners": list, "fill": str,
             "stroke": float, "fit": dict},
    "poly": {"points": list, "corners": list, "fill": str, "stroke": float},
    "line": {"points": list, "width": float},
    "text": {"x": float, "y": float, "text": str, "font": str, "size": float, "bold": bool, "angle": float,
             "look": str, "margin": float},
}
FIT = {"text": str, "margin": float}
POSE = {"x": float, "y": float, "angle": float, "back": bool}
OPTIONAL = {"fit", "group", "turned"}
CHOICES = {"fill": ("solid", "hatch", "outline", "cut"), "look": ("boxed", "cut", "plain")}


def check_items(items) -> list[dict]:
    if not isinstance(items, list):
        raise ValueError("a design has no list of items.")
    return [_check_item(item) for item in items]


def _check_item(item) -> dict:
    kind = item.get("kind") if isinstance(item, dict) else None
    if kind not in ITEMS:
        raise ValueError(f"'{kind}' is not a kind of item.")
    checked = check_fields(item, {"id": str, "kind": str, "group": str, "turned": float, **ITEMS[kind]}, f"a {kind}", OPTIONAL)
    for key in ("group", "turned"):
        if checked[key] is None:
            del checked[key]
    for key, values in CHOICES.items():
        if key in checked and checked[key] not in values:
            raise ValueError(f"'{key}' of a {kind} cannot be '{checked[key]}'.")
    if "points" in checked:
        points = checked["points"]
        if len(points) < (3 if kind == "poly" else 2) or not all(_is_point(p) for p in points):
            raise ValueError(f"the points of a {kind} are not valid.")
    if "corners" in checked:
        checked["corners"] = [check_fields(c, CORNER, f"a corner of a {kind}") for c in checked["corners"]]
        if len(checked["corners"]) != (4 if kind == "rect" else len(checked["points"])):
            raise ValueError(f"a {kind} does not have one entry for each corner.")
    if checked.get("fit") is not None:
        checked["fit"] = check_fields(checked["fit"], FIT, "a rect")
    return checked


def _is_point(point) -> bool:
    return isinstance(point, list) and len(point) == 2 and all(is_number(v) for v in point)


def check_draft(data) -> dict | None:
    """A label that was not placed, or None if it cannot be read."""
    try:
        draft = check_fields(
            data, {"items": list, "origin": list, "back": bool, "reference": str, "label": dict}, "a draft", {"label"}
        )
        if not _is_point(draft["origin"]):
            return None
        if draft["label"] is not None:
            draft["label"] = check_fields(draft["label"], {"id": str, "pose": dict}, "a draft")
            draft["label"]["pose"] = check_fields(draft["label"]["pose"], POSE, "a draft")
        return {**draft, "items": check_items(draft["items"])}
    except ValueError:
        return None


def read_templates(folder: str) -> list[dict]:
    return read_file(folder, FILENAME, _check_templates)


def write_templates(folder: str, templates: list[dict]) -> None:
    data = {"version": VERSION, "templates": templates}
    _check_templates(data)
    write_file(folder, FILENAME, data)


def _check_templates(data) -> list[dict]:
    templates = [
        check_fields(t, {"id": str, "name": str, "items": list}, "a template")
        for t in check_list(data, "templates", VERSION)
    ]
    return [{**template, "items": check_items(template["items"])} for template in templates]
