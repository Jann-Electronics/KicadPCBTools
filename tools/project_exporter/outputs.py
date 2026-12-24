"""The outputs that can be exported, with their default options and their validation."""
import copy
from dataclasses import dataclass, field

BOM = "bom"
PNP = "pnp"
DEFAULT_BASE = "outputs"
FABRICATION_LAYERS = ["F.Paste", "B.Paste", "F.SilkS", "B.SilkS", "F.Mask", "B.Mask", "Edge.Cuts"]


@dataclass(frozen=True)
class Kind:
    folder: str
    file: str
    options: dict
    # The options that only accept these values.
    choices: dict = field(default_factory=dict)
    # File on disk it reads: 'board' or 'schematic'. BOM and Pick and Place come from the open board.
    source: str = ""


KINDS: dict[str, Kind] = {
    "schematic-pdf": Kind("doc", "${PROJECTNAME}-schematic", {"blackAndWhite": False, "sheet": ""}, source="schematic"),
    "layers-pdf": Kind("doc", "${PROJECTNAME}-layers", {
        "pages": [], "border": True, "blackAndWhite": False, "scale": "fit", "drillMarks": "small",
        "references": True, "values": False, "sheet": "",
    }, {"scale": ("fit", "1", "1.5", "2", "3"), "drillMarks": ("none", "small", "actual")}, "board"),
    "views-3d": Kind("doc", "${PROJECTNAME}-3d", {
        "views": ["top", "bottom", "isometric"], "format": "pdf", "quality": "high", "preset": "", "logo": "",
    }, {"format": ("pdf", "png"), "quality": ("basic", "high")}, "board"),
    "gerbers": Kind("cam", "${PROJECTNAME}-gerbers", {
        "layers": [], "zip": True, "drills": True, "origin": "drill", "protelNames": True, "x2": False,
        "netAttributes": False, "apertureMacros": False, "subtractMask": True, "drillFormat": "excellon",
        "drillUnits": "mm", "ovalHoles": "route", "separateHoles": False, "drillMap": False, "refill": True,
    }, {
        "origin": ("drill", "absolute"), "drillFormat": ("excellon", "gerber"), "drillUnits": ("mm", "in"),
        "ovalHoles": ("route", "alternate"),
    }, "board"),
    "odb": Kind("cam", "${PROJECTNAME}-odb", {"units": "mm", "refill": True}, {"units": ("mm", "in")}, "board"),
    "ipc2581": Kind("cam", "${PROJECTNAME}-ipc2581", {"units": "mm", "version": "C"},
                    {"units": ("mm", "in"), "version": ("B", "C")}, "board"),
    "dxf": Kind("cam", "${PROJECTNAME}-outline", {"layers": ["Edge.Cuts"], "units": "mm"},
                {"units": ("mm", "in")}, "board"),
    BOM: Kind("assembly", "${PROJECTNAME}-BOM", {"format": "csv"}, {"format": ("csv", "xlsx", "txt")}),
    PNP: Kind("assembly", "${PROJECTNAME}-PNP", {"format": "csv"}, {"format": ("csv", "xlsx", "txt")}),
    "model-3d": Kind("3d", "${PROJECTNAME}", {
        "format": "step", "components": True, "dnp": True, "copper": False, "silkscreen": False,
    }, {"format": ("step", "glb", "pdf", "stl")}, "board"),
    "netlist": Kind("reports", "${PROJECTNAME}", {"format": "kicad"}, {"format": ("kicad", "spice", "ipc-d-356")},
                    "schematic"),
    "drc": Kind("reports", "${PROJECTNAME}-drc", {"format": "report", "warnings": True, "parity": True, "refill": True},
                {"format": ("report", "json")}, "board"),
    "erc": Kind("reports", "${PROJECTNAME}-erc", {"format": "report", "warnings": True},
                {"format": ("report", "json")}, "schematic"),
}
VIEWS = ("top", "bottom", "isometric", "front", "back", "left", "right")
INITIAL = ("schematic-pdf", "layers-pdf", "views-3d", "gerbers", BOM, PNP)
INITIAL_OFF = ("model-3d", "drc")

_EXTENSIONS = {
    "schematic-pdf": "pdf", "layers-pdf": "pdf", "gerbers": "zip", "odb": "zip", "ipc2581": "xml", "dxf": "dxf",
}
_FORMAT_EXTENSIONS = {"kicad": "net", "spice": "cir", "ipc-d-356": "d356", "report": "rpt"}


def extension(output: dict) -> str:
    kind, options = output["kind"], output["options"]
    if kind in _EXTENSIONS:
        return _EXTENSIONS[kind]
    return _FORMAT_EXTENSIONS.get(options["format"], options["format"])


def source_of(output: dict) -> str:
    if output["kind"] == "netlist" and output["options"]["format"] == "ipc-d-356":
        return "board"
    return KINDS[output["kind"]].source


def new_output(kind: str, copper: list[str], enabled: bool = True) -> dict:
    """'copper' are the copper layers of the board, from top to bottom."""
    definition = KINDS[kind]
    options = copy.deepcopy(definition.options)
    if kind == "layers-pdf":
        options["pages"] = _default_pages(copper)
    elif kind == "gerbers":
        options["layers"] = [*copper, *FABRICATION_LAYERS]
    return {"id": kind, "kind": kind, "enabled": enabled, "folder": definition.folder, "file": definition.file,
            "options": options}


def default_config(copper: list[str], schematic: bool = True) -> dict:
    config = {
        "base": DEFAULT_BASE,
        "outputs": [new_output(kind, copper, kind in INITIAL) for kind in (*INITIAL, *INITIAL_OFF)],
    }
    if not schematic:
        config["outputs"] = [output for output in config["outputs"] if source_of(output) != "schematic"]
    return config


def _default_pages(copper: list[str]) -> list[dict]:
    def page(name: str, *layers: str, mirror: bool = False) -> dict:
        return {"name": name, "layers": [*layers, "Edge.Cuts"], "mirror": mirror}

    names = {"F.Cu": "Top copper", "B.Cu": "Bottom copper"}
    return [
        page("Assembly top", "F.Fab", "F.SilkS"),
        page("Assembly bottom", "B.Fab", "B.SilkS", mirror=True),
        *(page(names.get(layer, f"Inner copper {i}"), layer, mirror=layer == "B.Cu") for i, layer in enumerate(copper)),
    ]


def check_config(data) -> dict:
    """The configuration with only what is known. Raises ValueError if something does not have the expected type."""
    if not isinstance(data, dict) or not isinstance(data.get("outputs"), list):
        raise ValueError("it has no list of outputs.")
    outputs = [_check_output(output) for output in data["outputs"]]
    ids = [output["id"] for output in outputs]
    if len(set(ids)) != len(ids):
        raise ValueError("two outputs have the same id.")
    return {"base": _text(data, "base", DEFAULT_BASE), "outputs": outputs}


def _check_output(data) -> dict:
    if not isinstance(data, dict) or data.get("kind") not in KINDS:
        raise ValueError(f"unknown output: {data.get('kind') if isinstance(data, dict) else data!r}.")
    kind = data["kind"]
    definition = KINDS[kind]
    raw = data.get("options", {})
    if not isinstance(raw, dict):
        raise ValueError(f"the options of {kind} are not valid.")
    options = {name: _check_option(kind, name, raw.get(name, default)) for name, default in definition.options.items()}
    return {
        "id": _text(data, "id", kind),
        "kind": kind,
        "enabled": data.get("enabled", True) is True,
        "folder": _text(data, "folder", definition.folder),
        "file": _text(data, "file", definition.file),
        "options": options,
    }


def _check_option(kind: str, name: str, value):
    definition = KINDS[kind]
    if name == "pages":
        valid = isinstance(value, list) and all(_is_page(page) for page in value)
    elif name == "views":
        valid = isinstance(value, list) and all(view in VIEWS for view in value)
    elif name in definition.choices:
        valid = value in definition.choices[name]
    elif isinstance(definition.options[name], list):
        valid = _is_list_of_text(value)
    else:
        valid = type(value) is type(definition.options[name])
    if not valid:
        raise ValueError(f"'{name}' of {kind} is not valid.")
    return copy.deepcopy(value)


def _is_page(page) -> bool:
    return (isinstance(page, dict) and isinstance(page.get("name"), str) and isinstance(page.get("mirror"), bool)
            and _is_list_of_text(page.get("layers")))


def _is_list_of_text(value) -> bool:
    return isinstance(value, list) and all(isinstance(item, str) for item in value)


def _text(data: dict, key: str, default: str) -> str:
    value = data.get(key, default)
    if not isinstance(value, str):
        raise ValueError(f"'{key}' must be text.")
    return value
