import os
import re

from host import clipboard
from host.errors import UserError
from host.tool import Tool, command, poll

from .design import check_cut, check_draft, read_templates, write_templates
from .fonts import installed_fonts
from .manager import LabelManager
from .tracing import trace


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
    def check(self, drawings: list[dict], own: list[str]) -> dict:
        return self.manager.check(drawings, own)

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
    def save(self, folder: str, templates: list[dict]) -> None:
        """'folder' is the one of the project the templates came from: KiCad may have switched to another."""
        write_templates(folder, templates)

    @command
    def share(self, template: dict) -> list[dict]:
        """Keeps a template for every project. The file is read again: another window may have changed it."""
        others = [t for t in read_templates(self._shared_folder()) if t["name"] != template["name"]]
        return self._write_shared([*others, template])

    @command
    def unshare(self, template: str) -> list[dict]:
        return self._write_shared([t for t in read_templates(self._shared_folder()) if t["id"] != template])

    def _shared_folder(self) -> str:
        folder = self.host.settings.folder
        if not folder:
            raise UserError("KiCad did not say where the plugin keeps its files, so nothing was saved.")
        return folder

    def _write_shared(self, templates: list[dict]) -> list[dict]:
        folder = self._shared_folder()
        os.makedirs(folder, exist_ok=True)
        write_templates(folder, templates)
        return templates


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
