"""Shape of the data of a design. Saved in the label and in the templates, and edited by the interface."""
from host.project_file import check_fields, check_list, is_number, read_section, write_sections

SECTION = "label-editor"
VERSION = 1

CORNER = {"shape": str, "size": float, "angle": float}
ITEMS = {
    "rect": {"x": float, "y": float, "width": float, "height": float, "corners": list, "fill": str,
             "stroke": float, "fit": dict},
    "ellipse": {"x": float, "y": float, "width": float, "height": float, "fill": str, "stroke": float, "fit": dict},
    "poly": {"points": list, "corners": list, "fill": str, "stroke": float},
    "line": {"points": list, "width": float},
    "text": {"x": float, "y": float, "text": str, "font": str, "size": float, "bold": bool, "angle": float,
             "look": str, "margin": float},
    "art": {"x": float, "y": float, "width": float, "height": float, "rings": list, "fill": str, "stroke": float,
            "name": str, "inverted": bool},
}
HATCH = {"angle": float, "gap": float, "crossed": bool, "outline": bool}
HATCHED = ("rect", "ellipse", "poly", "art")
FIT = {"text": str, "margin": float}
POSE = {"x": float, "y": float, "angle": float, "back": bool}
CURVED = ("poly", "line")
# What the label is cut around, with the space left there in mm, and whether it is cut at the edge of the board.
CUT = {"pads": bool, "silk": bool, "loose": bool, "edge": bool, "clearance": float}
NO_CUT = {"pads": False, "silk": False, "loose": False, "edge": False, "clearance": 0.2}
OPTIONAL = {"fit", "group", "turned", "bulges", "inverted", "hatch"}
CHOICES = {"fill": ("solid", "hatch", "outline", "cut"), "look": ("boxed", "cut", "plain")}


def check_items(items) -> list[dict]:
    if not isinstance(items, list):
        raise ValueError("a design has no list of items.")
    return [_check_item(item) for item in items]


def _check_item(item) -> dict:
    kind = item.get("kind") if isinstance(item, dict) else None
    if kind not in ITEMS:
        raise ValueError(f"'{kind}' is not a kind of item.")
    fields = {"id": str, "kind": str, "group": str, "turned": float, **ITEMS[kind]}
    if kind in CURVED:
        fields["bulges"] = list
    if kind in HATCHED:
        fields["hatch"] = dict
    checked = check_fields(item, fields, f"a {kind}", OPTIONAL)
    for key in ("group", "turned", "bulges", "inverted", "hatch"):
        if checked.get(key, "") is None:
            del checked[key]
    for key, values in CHOICES.items():
        if key in checked and checked[key] not in values:
            raise ValueError(f"'{key}' of a {kind} cannot be '{checked[key]}'.")
    if "points" in checked:
        points = checked["points"]
        if len(points) < (3 if kind == "poly" else 2) or not all(_is_point(p) for p in points):
            raise ValueError(f"the points of a {kind} are not valid.")
    if "rings" in checked:
        rings = checked["rings"]
        if not rings or not all(isinstance(r, list) and len(r) > 2 and all(_is_point(p) for p in r) for r in rings):
            raise ValueError("the outline of a drawing is not valid.")
    if "corners" in checked:
        checked["corners"] = [check_fields(c, CORNER, f"a corner of a {kind}") for c in checked["corners"]]
        if len(checked["corners"]) != (4 if kind == "rect" else len(checked["points"])):
            raise ValueError(f"a {kind} does not have one entry for each corner.")
    if "bulges" in checked:
        bulges = checked["bulges"]
        if len(bulges) != len(checked["points"]) or not all(is_number(b) for b in bulges):
            raise ValueError(f"the curves of a {kind} are not valid.")
    if "hatch" in checked:
        checked["hatch"] = check_fields(checked["hatch"], HATCH, f"the hatch of a {kind}")
        if checked["hatch"]["gap"] <= 0:
            raise ValueError("the lines of a hatch need space between them.")
    if checked.get("fit") is not None:
        checked["fit"] = check_fields(checked["fit"], FIT, f"a {kind}")
    return checked


def _is_point(point) -> bool:
    return isinstance(point, list) and len(point) == 2 and all(is_number(v) for v in point)


def check_cut(cut) -> dict:
    checked = check_fields(cut, CUT, "a cut", {"loose", "edge"})
    for key in ("loose", "edge"):
        if checked[key] is None:
            checked[key] = True
    if checked["clearance"] < 0:
        raise ValueError("the space of a cut cannot be negative.")
    return checked


def check_draft(data) -> dict | None:
    """A label that was not placed, or None if it cannot be read."""
    try:
        draft = check_fields(
            data, {"items": list, "origin": list, "back": bool, "reference": str, "label": dict, "cut": dict}, "a draft",
            {"label", "cut"},
        )
        if not _is_point(draft["origin"]):
            return None
        if draft["label"] is not None:
            draft["label"] = check_fields(draft["label"], {"id": str, "pose": dict}, "a draft")
            draft["label"]["pose"] = check_fields(draft["label"]["pose"], POSE, "a draft")
        draft["cut"] = check_cut(draft["cut"] or NO_CUT)
        return {**draft, "items": check_items(draft["items"])}
    except ValueError:
        return None


def read_templates(folder: str) -> list[dict]:
    return read_section(folder, SECTION, _check_templates)


def write_templates(folder: str, templates: list[dict]) -> None:
    data = {"version": VERSION, "templates": templates}
    _check_templates(data)
    write_sections(folder, {SECTION: data})


def _check_templates(data) -> list[dict]:
    templates = [
        check_fields(t, {"id": str, "name": str, "items": list}, "a template")
        for t in check_list(data, "templates", VERSION)
    ]
    return [{**template, "items": check_items(template["items"])} for template in templates]
