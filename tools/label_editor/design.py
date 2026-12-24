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
# 'drawings' are the other labels.
CUT = {"pads": bool, "silk": bool, "loose": bool, "drawings": bool, "edge": bool, "clearance": float}
NO_CUT = {"pads": False, "silk": False, "loose": False, "drawings": False, "edge": False, "clearance": 0.2}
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
    # Those made before each option was there.
    before = {"loose": True, "drawings": False, "edge": True}
    checked = check_fields(cut, CUT, "a cut", set(before))
    for key, value in before.items():
        if checked[key] is None:
            checked[key] = value
    if checked["clearance"] < 0:
        raise ValueError("the space of a cut cannot be negative.")
    return checked


def is_cut(cut: dict) -> bool:
    return any(cut[key] for key, kind in CUT.items() if kind is bool)


def check_draft(data) -> dict | None:
    """The drawings that did not reach the board and the ids of those left to delete, or None if it cannot be read."""
    if isinstance(data, dict) and "items" in data:
        # Up to version 1.1.0 only one drawing was edited at a time.
        data = {"drawings": [data], "removed": []}
    try:
        draft = check_fields(data, {"drawings": list, "removed": list}, "a draft")
        if not all(isinstance(uid, str) for uid in draft["removed"]):
            return None
        return {**draft, "drawings": [_check_drawing(d) for d in draft["drawings"]]}
    except ValueError:
        return None


def _check_drawing(data) -> dict:
    fields = {"items": list, "origin": list, "back": bool, "reference": str, "label": dict, "cut": dict}
    drawing = check_fields(data, fields, "a draft", {"label", "cut", "reference"})
    del drawing["reference"]
    if not _is_point(drawing["origin"]):
        raise ValueError("the place of a draft is not valid.")
    if drawing["label"] is not None:
        drawing["label"] = check_fields(drawing["label"], {"id": str, "pose": dict}, "a draft")
        drawing["label"]["pose"] = check_fields(drawing["label"]["pose"], POSE, "a draft")
    return {**drawing, "cut": check_cut(drawing["cut"] or NO_CUT), "items": check_items(drawing["items"])}


def read_templates(folder: str) -> list[dict]:
    return read_section(folder, SECTION, _check_templates)


def write_templates(folder: str, templates: list[dict]) -> None:
    data = {"version": VERSION, "templates": templates}
    _check_templates(data)
    write_sections(folder, {SECTION: data})


def _check_templates(data) -> list[dict]:
    templates = [
        check_fields(t, {"id": str, "name": str, "items": list, "cut": dict}, "a template", {"cut"})
        for t in check_list(data, "templates", VERSION)
    ]
    for template in templates:
        template["items"] = check_items(template["items"])
        # Up to version 1.1.0 it was not kept.
        if template["cut"] is None:
            del template["cut"]
        else:
            template["cut"] = check_cut(template["cut"])
    return templates
