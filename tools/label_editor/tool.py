import os

from host.errors import UserError
from host.tool import Tool, command, poll

from .design import NO_CUT, check_cut, check_draft, read_templates, write_templates
from .fonts import installed_fonts
from .manager import LabelManager


DRAFTS_KEPT = 10


class LabelEditorTool(Tool):
    """The design is edited in the interface; here the board and fonts are read, and the label is written."""

    id = "label-editor"

    def __init__(self, host):
        super().__init__(host)
        self.manager = LabelManager(host.get_board)

    @command
    def open(self) -> dict:
        board = self.host.get_board()
        folder = board.get_project().path
        # Boards that were never saved cannot be told apart.
        path = os.path.join(folder, board.name) if folder and board.name else ""
        grid = {"step": self.host.settings["labelGrid"], "own": self.host.settings["labelGrids"]}
        return {
            "folder": folder,
            "fonts": installed_fonts(),
            "templates": read_templates(folder),
            "shared": read_templates(self.host.settings.folder),
            "grid": grid,
            "cut": self.host.settings["labelCut"],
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
    def check(self, steps: list[dict], origin: list[float], back: bool, own: str, cut: dict = NO_CUT) -> dict:
        return self.manager.check(steps, origin, back, own, cut)

    @command
    def place(
        self, steps: list[dict], items: list[dict], origin: list[float], back: bool, replace: str, select: bool = True,
        cut: dict = NO_CUT,
    ) -> dict:
        return self.manager.place(steps, items, origin, back, replace, select, cut)

    @command
    def remove(self, label: str) -> None:
        self.manager.remove(label)

    @command
    def select(self, label: str) -> None:
        self.manager.select(label)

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
