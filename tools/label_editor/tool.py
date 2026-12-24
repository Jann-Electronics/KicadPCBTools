import os
import re
from collections.abc import Callable

from host import clipboard
from host.errors import UserError
from host.tool import Tool, command, poll

from .design import check_cut, check_draft, read_templates, write_templates
from .fonts import installed_fonts
from .manager import LabelManager
from .tracing import merge, trace


DRAFTS_KEPT = 10
LARGEST_SVG_BYTES = 20_000_000
TOO_LARGE = "That drawing is too large. Simplify it in the program you made it with."
SVG_FORMAT = "image/svg+xml"
SVG_TEXT = re.compile(r"\s*<(svg\b|[?!].*?<svg\b)", re.DOTALL)


class LabelEditorTool(Tool):
    """The design is edited in the interface; here the board and fonts are read, and the label is written."""

    id = "label-editor"

    def __init__(self, host):
        super().__init__(host)
        self.manager = LabelManager(host.get_board)
        # Apart, so that a review does not change what the editor has read.
        self._reviewer = LabelManager(lambda: host.get_poll_board())
        self._copied_at: int | None = None

    @command
    def open(self) -> dict:
        board = self.host.get_board()
        folder = board.get_project().path
        path = _path_of(board)
        grid = {"step": self.host.settings["labelGrid"], "own": self.host.settings["labelGrids"]}
        return {
            "folder": folder,
            "fonts": installed_fonts(),
            "templates": read_templates(folder),
            "shared": read_templates(self.host.settings.folder),
            "grid": grid,
            "cut": check_cut(self.host.settings["labelCut"]),
            "path": path,
            "draft": check_draft(self.host.settings["labelDrafts"].get(path)),
        }

    @command
    def keep_draft(self, path: str, draft: dict | None) -> None:
        """'path' is the one 'open' gave: KiCad may have switched to another board. Without a draft it is forgotten."""
        drafts = {k: v for k, v in self.host.settings["labelDrafts"].items() if k != path}
        if path and draft:
            drafts[path] = draft
        self.host.settings.update(labelDrafts=dict(list(drafts.items())[-DRAFTS_KEPT:]))

    @command
    def set_grid(self, step: float, own: list[float]) -> None:
        # An integer would be saved as another type, and discarded when read.
        self.host.settings.update(labelGrid=float(step), labelGrids=[float(s) for s in own])

    @command
    def set_cut(self, cut: dict) -> None:
        """What new labels start with."""
        self.host.settings.update(labelCut=check_cut(cut))

    @command
    def drawing(self) -> dict:
        return self.manager.read_drawing()

    @poll
    def selection(self) -> list[str]:
        return LabelManager(self.host.get_poll_board).selection()

    @command
    def measure(self, texts: list[dict]) -> list[dict]:
        return self.manager.measure(texts)

    @command
    def open_svg(self) -> dict | None:
        """The name and content of the file chosen, or None."""
        path = self.host.dialogs.open_file(self.host.get_board().get_project().path, "svg")
        return _read_svg(path) if path else None

    @command
    def note_copy(self) -> None:
        """Something was copied in the editor: what other programs copied before is no longer the last."""
        self._copied_at = clipboard.change_count()

    @command
    def copied_svg(self) -> dict | None:
        """The SVG that another program copied, as code, as a drawing or as a file. None if there is something newer."""
        if clipboard.change_count() == self._copied_at:
            return None
        path = next((p for p in clipboard.read_files() if p.lower().endswith(".svg")), "")
        if path:
            return _read_svg(path)
        content = _decode(clipboard.read_format(SVG_FORMAT)).split("\0")[0] or clipboard.read_text()
        if not SVG_TEXT.match(content):
            return None
        if len(content) > LARGEST_SVG_BYTES:
            raise UserError(TOO_LARGE)
        return {"name": "Pasted drawing", "content": content}

    @command
    def trace(self, shapes: list[dict]) -> dict:
        return trace(shapes)

    @command
    def merge(self, pieces: list[list[dict]]) -> dict:
        return merge(pieces)

    @command
    def check(self, drawings: list[dict], own: list[str]) -> dict:
        return self.manager.check(drawings, own)

    @command
    def outdated(self, drawings: list[dict]) -> list[str]:
        return list(self.manager.outdated(drawings))

    @poll
    def placed(self) -> dict:
        return self._reviewer.read_placed()

    @poll
    def placed_outdated(self, drawings: list[dict]) -> dict[str, str]:
        """As 'outdated', but with the board that 'placed' read."""
        return self._reviewer.outdated(drawings)

    @command
    def write(self, path: str, drawings: list[dict], remove: list[str]) -> dict:
        """'path' is the one 'open' gave: the drawings are saved on their own, and KiCad may have switched to another board."""
        if path != _path_of(self.host.get_board()):
            raise UserError("KiCad has another board open now, so the last changes were not saved.")
        return self.manager.save(drawings, remove)

    @command
    def select(self, labels: list[str]) -> None:
        self.manager.select(labels)

    @command
    def keep_template(self, folder: str, template: dict) -> list[dict]:
        """
        'folder' is the one of the project 'open' gave, because KiCad may have switched to another, or '' for every project.
        It replaces the one with its id. As in the other two, the file is read again: another window may have changed it.
        """
        def keep(templates: list[dict]) -> list[dict]:
            _check_name(templates, template["id"], template["name"])
            if any(t["id"] == template["id"] for t in templates):
                return [template if t["id"] == template["id"] else t for t in templates]
            return [*templates, template]

        return self._change_templates(folder, keep)

    @command
    def rename_template(self, folder: str, template: str, name: str) -> list[dict]:
        def rename(templates: list[dict]) -> list[dict]:
            if all(t["id"] != template for t in templates):
                raise UserError("That template no longer exists. Reload the board to see the ones there are.")
            _check_name(templates, template, name)
            return [{**t, "name": name} if t["id"] == template else t for t in templates]

        return self._change_templates(folder, rename)

    @command
    def delete_template(self, folder: str, template: str) -> list[dict]:
        return self._change_templates(folder, lambda templates: [t for t in templates if t["id"] != template])

    def _change_templates(self, folder: str, change: Callable[[list[dict]], list[dict]]) -> list[dict]:
        if not folder:
            folder = self.host.settings.folder
            if not folder:
                raise UserError("KiCad did not say where the plugin keeps its files, so nothing was saved.")
            os.makedirs(folder, exist_ok=True)
        templates = change(read_templates(folder))
        write_templates(folder, templates)
        return templates


def _check_name(templates: list[dict], uid: str, name: str) -> None:
    if any(t["name"] == name and t["id"] != uid for t in templates):
        raise UserError(f"There is already a template called {name}. Use another name, or reload the board to see it.")


def _path_of(board) -> str:
    """'' if it was never saved: those cannot be told apart."""
    folder = board.get_project().path
    return os.path.join(folder, board.name) if folder and board.name else ""


def _read_svg(path: str) -> dict:
    try:
        if os.path.getsize(path) > LARGEST_SVG_BYTES:
            raise UserError(TOO_LARGE)
        with open(path, "rb") as file:
            content = file.read()
    except OSError as e:
        raise UserError(f"Could not read {path}: {e.strerror or e}") from None
    return {"name": os.path.splitext(os.path.basename(path))[0], "content": _decode(content)}


def _decode(content: bytes) -> str:
    return content.decode("utf-16" if content[:2] in (b"\xff\xfe", b"\xfe\xff") else "utf-8-sig", "replace")
