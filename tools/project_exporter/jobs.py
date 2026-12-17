"""How each output is made with kicad-cli. Everything is written first to a temporary folder."""
import datetime
import os
import re
import zipfile
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from typing import Callable

from .kicad_cli import KiCadCli
from .outputs import extension
from .pdf import PageSource, join_pages, write_views
from .utils.errors import ExportError

SCALE_STEP = 0.05
# Margins in mm left free by the automatic scale: the frame and, at the bottom, the KiCad title block.
FRAME_MARGIN = 15
TITLE_BLOCK_MARGIN = 47
PAPERS = {
    "A5": (210, 148), "A4": (297, 210), "A3": (420, 297), "A2": (594, 420), "A1": (841, 594), "A0": (1189, 841),
    "A": (279.4, 215.9), "B": (431.8, 279.4), "C": (558.8, 431.8), "D": (863.6, 558.8), "E": (1117.6, 863.6),
    "USLetter": (279.4, 215.9), "USLegal": (355.6, 215.9), "USLedger": (431.8, 279.4),
}
DRILL_MARKS = {"none": "0", "small": "1", "actual": "2"}
VIEWS = {
    "top": ("Top view", ["--side", "top"]),
    "bottom": ("Bottom view", ["--side", "bottom"]),
    "isometric": ("Isometric view", ["--side", "top", "--rotate", "-45,0,45", "--perspective", "--zoom", "0.85"]),
    "front": ("Front view", ["--side", "front"]),
    "back": ("Back view", ["--side", "back"]),
    "left": ("Left view", ["--side", "left"]),
    "right": ("Right view", ["--side", "right"]),
}


@dataclass
class Source:
    """What needs to be known about the project to export it."""

    board: str
    schematic: str
    layers: list[str]
    copper: list[str]
    size: tuple[float, float] | None = None
    paper: tuple[float, float] = PAPERS["A4"]
    title: str = ""
    subtitle: str = ""


@dataclass
class Made:
    """'files' son pares (ruta temporal, nombre final)."""

    files: list[tuple[str, str]]
    notes: list[str] = field(default_factory=list)


def read_paper(text: str) -> tuple[float, float]:
    """Sheet size, in mm, from the start of a .kicad_pcb."""
    found = re.search(r'\(paper "([^"]+)"(?: ([\d.]+) ([\d.]+))?( portrait)?\)', text)
    if not found:
        return PAPERS["A4"]
    name, width, height, portrait = found.groups()
    size = (float(width), float(height)) if width else PAPERS.get(name, PAPERS["A4"])
    return (size[1], size[0]) if portrait else size


def fit_scale(size: tuple[float, float] | None, paper: tuple[float, float]) -> float:
    """The largest scale that does not cover the frame or the title block."""
    if not size or min(size) <= 0:
        return 1
    scale = min((paper[0] - 2 * FRAME_MARGIN) / size[0], (paper[1] - 2 * TITLE_BLOCK_MARGIN) / size[1])
    return max(SCALE_STEP, int(scale / SCALE_STEP) * SCALE_STEP)


class Jobs:
    def __init__(self, cli: KiCadCli, source: Source):
        self._cli = cli
        self._source = source

    def make(self, output: dict, name: str, temp: str) -> Made:
        """'name' is the final name, without extension."""
        work: Callable = getattr(self, "_" + output["kind"].replace("-", "_"))
        if output["kind"] not in _SINGLE_FILE:
            return work(output["options"], name, temp)
        filename = f"{name}.{extension(output)}"
        path = os.path.join(temp, filename)
        notes = work(output["options"], path) or []
        if not os.path.isfile(path):
            raise ExportError("KiCad did not write the file.")
        return Made([(path, filename)], notes)

    # Documentation

    def _schematic_pdf(self, options: dict, path: str) -> None:
        args = ["sch", "export", "pdf", *_flag("--black-and-white", options["blackAndWhite"]), *_sheet(options)]
        self._cli.run(*args, "-o", path, self._schematic())

    def _layers_pdf(self, options: dict, path: str) -> None:
        pages = [{**page, "layers": self._existing(page["layers"])} for page in options["pages"]]
        pages = [page for page in pages if page["layers"]]
        if not pages:
            raise ExportError("Add at least one page with a layer of this board.")
        args = [
            "pcb", "export", "pdf", "--mode-multipage", "--scale", self._scale(options),
            "--drill-shape-opt", DRILL_MARKS[options["drillMarks"]],
            *_flag("--include-border-title", options["border"]), *_flag("--black-and-white", options["blackAndWhite"]),
            *_flag("--exclude-refdes", not options["references"]), *_flag("--exclude-value", not options["values"]),
            *_sheet(options),
        ]
        batches = _batches(pages, self._source.layers)

        def plot(number: int) -> list[PageSource]:
            batch = batches[number]
            target = os.path.join(os.path.dirname(path), f"batch{number}.pdf")
            self._cli.run(*args, "--layers", ",".join(batch.layers), "--common-layers", ",".join(batch.common),
                          *_flag("--mirror", batch.mirror), "-o", target, self._source.board)
            return [PageSource(pages[i]["name"] or f"Page {i + 1}", target, i - batch.first) for i in batch.pages]

        sources = self._parallel(plot, range(len(batches)))
        order = [i for batch in batches for i in batch.pages]
        join_pages([page for _, page in sorted(zip(order, sum(sources, [])), key=lambda pair: pair[0])], path)

    def _scale(self, options: dict) -> str:
        if options["scale"] != "fit":
            return options["scale"]
        # Without a frame there is nothing to cover, and KiCad fits the sheet better.
        return f"{fit_scale(self._source.size, self._source.paper):.2f}" if options["border"] else "0"

    def _views_3d(self, options: dict, name: str, temp: str) -> Made:
        chosen = [view for view in VIEWS if view in options["views"]]
        if not chosen:
            raise ExportError("Choose at least one view.")

        def render(view: str) -> str:
            path = os.path.join(temp, f"{name}-{view}.png")
            preset = ["--preset", options["preset"].strip()] if options["preset"].strip() else []
            self._cli.run("pcb", "render", "--quality", options["quality"], "--background", "transparent",
                          "--use-board-stackup-colors", "--width", "2400", "--height", "1600", *preset,
                          *VIEWS[view][1], "-o", path, self._source.board)
            return path

        paths = self._parallel(render, chosen)
        if options["format"] == "png":
            return Made([(path, os.path.basename(path)) for path in paths])
        target = os.path.join(temp, f"{name}.pdf")
        subtitle = ", ".join(part for part in (self._source.subtitle, datetime.date.today().isoformat()) if part)
        write_views(self._source.title, subtitle, [(VIEWS[view][0], path) for view, path in zip(chosen, paths)],
                    options["logo"].strip(), target)
        return Made([(target, f"{name}.pdf")])

    # Fabrication

    def _gerbers(self, options: dict, name: str, temp: str) -> Made:
        folder = os.path.join(temp, "gerbers")
        os.makedirs(folder)
        layers = self._existing(options["layers"])
        if not layers:
            raise ExportError("Choose at least one layer of this board.")
        self._cli.run(
            "pcb", "export", "gerbers", "--layers", ",".join(layers), "--precision", "6",
            *_flag("--no-x2", not options["x2"]), *_flag("--no-netlist", not options["netAttributes"]),
            *_flag("--disable-aperture-macros", not options["apertureMacros"]),
            *_flag("--subtract-soldermask", options["subtractMask"]),
            *_flag("--no-protel-ext", not options["protelNames"]),
            *_flag("--use-drill-file-origin", options["origin"] == "drill"), "-o", folder, self._source.board,
        )
        if options["drills"]:
            self._cli.run(
                "pcb", "export", "drill", "--format", options["drillFormat"],
                "--drill-origin", "plot" if options["origin"] == "drill" else "absolute",
                "--excellon-units", options["drillUnits"], "--excellon-oval-format", options["ovalHoles"],
                *_flag("--excellon-separate-th", options["separateHoles"]), *_flag("--generate-map", options["drillMap"]),
                "-o", folder + os.sep, self._source.board,
            )
        files = [(os.path.join(folder, file), file) for file in sorted(os.listdir(folder))]
        missing = [layer for layer in self._source.copper if layer not in layers]
        notes = [f"Without {', '.join(missing)}: those copper layers are not selected."] if missing else []
        if not options["zip"]:
            return Made(files, notes)
        target = os.path.join(temp, f"{name}.zip")
        with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
            for path, file in files:
                archive.write(path, file)
        return Made([(target, f"{name}.zip")], notes)

    def _odb(self, options: dict, path: str) -> None:
        self._cli.run("pcb", "export", "odb", "--compression", "zip", "--units", options["units"], "-o", path, self._source.board)

    def _ipc2581(self, options: dict, path: str) -> None:
        self._cli.run("pcb", "export", "ipc2581", "--version", options["version"], "--units", options["units"],
                      "-o", path, self._source.board)

    def _dxf(self, options: dict, path: str) -> None:
        layers = self._existing(options["layers"])
        if not layers:
            raise ExportError("Choose at least one layer of this board.")
        self._cli.run("pcb", "export", "dxf", "--mode-single", "--layers", ",".join(layers),
                      "--output-units", options["units"], "-o", path, self._source.board)

    # Models and reports

    def _model_3d(self, options: dict, path: str) -> None:
        copper = ("--include-tracks", "--include-pads", "--include-zones") if options["copper"] else ()
        silkscreen = ("--include-silkscreen", "--include-soldermask") if options["silkscreen"] else ()
        command = "3dpdf" if options["format"] == "pdf" else options["format"]
        self._cli.run("pcb", "export", command, "--force", "--subst-models", *copper, *silkscreen,
                      *_flag("--no-components", not options["components"]), *_flag("--no-dnp", not options["dnp"]),
                      "-o", path, self._source.board)

    def _netlist(self, options: dict, path: str) -> None:
        if options["format"] == "ipc-d-356":
            self._cli.run("pcb", "export", "ipcd356", "-o", path, self._source.board)
        else:
            name = {"kicad": "kicadsexpr"}.get(options["format"], options["format"])
            self._cli.run("sch", "export", "netlist", "--format", name, "-o", path, self._schematic())

    def _drc(self, options: dict, path: str) -> list[str]:
        parity = options["parity"] and bool(self._source.schematic)
        return self._check(["pcb", "drc", *_flag("--schematic-parity", parity)], options, path, self._source.board)

    def _erc(self, options: dict, path: str) -> list[str]:
        return self._check(["sch", "erc"], options, path, self._schematic())

    def _check(self, command: list[str], options: dict, path: str, source: str) -> list[str]:
        text = self._cli.run(*command, "--format", options["format"], "--severity-error",
                             *_flag("--severity-warning", options["warnings"]), "-o", path, source)
        found = [(int(number), what.strip()) for number, what in re.findall(r"Found (\d+) ([a-z ]+)", text)]
        return [f"{number} {what if number > 1 else what.removesuffix('s')}." for number, what in found if number]

    # Comunes

    def _schematic(self) -> str:
        if not self._source.schematic:
            raise ExportError("There is no schematic with the name of the board in the project folder.")
        return self._source.schematic

    def _existing(self, layers: list[str]) -> list[str]:
        return [layer for layer in layers if layer in self._source.layers]

    @staticmethod
    def _parallel(work: Callable, items) -> list:
        with ThreadPoolExecutor(max(1, len(items))) as pool:
            return list(pool.map(work, items))


_SINGLE_FILE = {"schematic-pdf", "layers-pdf", "odb", "ipc2581", "dxf", "model-3d", "netlist", "drc", "erc"}


@dataclass
class _Batch:
    """Pages that come from a single run. Sheet 'i' of the run is page 'first' + i."""

    layers: list[str]
    common: list[str]
    mirror: bool
    pages: list[int]
    first: int = 0


def _batches(pages: list[dict], available: list[str]) -> list[_Batch]:
    """Joins the pages that differ only in their first layer.

    KiCad numbers the sheets of each run. So that the title block shows the right page, each
    run draws as many sheets as there are pages, and those that are not its own are discarded.
    """
    groups: dict[tuple, list[int]] = {}
    for i, page in enumerate(pages):
        key = (page["mirror"], tuple(page["layers"][1:]))
        same = next((k for k in groups if k[:2] == key and all(pages[j]["layers"][0] != page["layers"][0] for j in groups[k])), None)
        groups.setdefault(same or (*key, i), []).append(i)
    batches = []
    for (mirror, common, _), numbers in groups.items():
        own = {i: pages[i]["layers"][0] for i in numbers}
        spare = [layer for layer in available if layer not in own.values() and layer not in common]
        if len(spare) + len(own) < len(pages):
            # More pages than layers: only the title block numbering is lost.
            batches += [_Batch([own[i]], list(common), mirror, [i], first=i) for i in numbers]
            continue
        layers = [own[i] if i in own else spare.pop() for i in range(len(pages))]
        batches.append(_Batch(layers, list(common), mirror, numbers))
    return batches


def _flag(name: str, on: bool) -> list[str]:
    return [name] if on else []


def _sheet(options: dict) -> list[str]:
    path = options["sheet"].strip()
    if not path:
        return []
    if not os.path.isfile(path):
        raise ExportError(f"The drawing sheet {path} does not exist.")
    return ["--drawing-sheet", path]
