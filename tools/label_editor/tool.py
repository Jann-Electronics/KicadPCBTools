from host.tool import Tool, command, poll

from .design import read_templates, write_templates
from .fonts import installed_fonts
from .manager import LabelManager


class LabelEditorTool(Tool):
    """The design is edited in the interface; here the board and fonts are read, and the label is written."""

    id = "label-editor"

    def __init__(self, host):
        super().__init__(host)
        self.manager = LabelManager(host.get_board)

    @command
    def open(self) -> dict:
        folder = self.host.get_board().get_project().path
        grid = {"step": self.host.settings["labelGrid"], "own": self.host.settings["labelGrids"]}
        return {"folder": folder, "fonts": installed_fonts(), "templates": read_templates(folder), "grid": grid}

    @command
    def set_grid(self, step: float, own: list[float]) -> None:
        # An integer would be saved as another type, and discarded when read.
        self.host.settings.update(labelGrid=float(step), labelGrids=[float(s) for s in own])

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
    def place(
        self, steps: list[dict], items: list[dict], origin: list[float], back: bool, replace: str, select: bool = True
    ) -> dict:
        return self.manager.place(steps, items, origin, back, replace, select)

    @command
    def remove(self, label: str) -> None:
        self.manager.remove(label)

    @command
    def save(self, folder: str, templates: list[dict]) -> None:
        """'folder' is the one of the project the templates came from: KiCad may have switched to another."""
        write_templates(folder, templates)
