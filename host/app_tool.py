from pcb.footprints import read_footprints
from pcb.outline import bounds_mm, read_edges

from .project_file import file_problem
from .tool import Tool, command, local, poll


# Boards whose ignored warnings are remembered.
BOARDS_KEPT = 50


class AppTool(Tool):
    """What the window needs that belongs to no tool."""

    id = "app"

    @command
    def start(self) -> dict:
        return {"theme": self.host.settings["theme"], "kicadTheme": self.host.kicad_theme()}

    @command
    def set_theme(self, theme: str) -> None:
        self.host.settings.update(theme=theme)

    @local
    def on_top(self) -> bool:
        return self.host.settings["onTop"]

    @local
    def set_on_top(self, on: bool) -> None:
        self.host.dialogs.keep_on_top(on)
        self.host.settings.update(onTop=on)

    @command
    def panel_width(self) -> int:
        return self.host.settings["panel"]

    @command
    def set_panel_width(self, width: int) -> None:
        self.host.settings.update(panel=width)

    @command
    def refill(self) -> str:
        return self.host.settings["refill"]

    @command
    def refill_notice(self) -> bool:
        """Whether it is off in every tool because it was in one, and the user has not chosen since."""
        return self.host.settings["refillNotice"]

    @command
    def set_refill(self, mode: str) -> None:
        self.host.settings.update(refill=mode, refillNotice=False)

    @poll
    def board(self) -> dict:
        """The cheap reads: requested each time the screen changes."""
        board = self.host.get_poll_board()
        return {
            "file": board.name,
            "project": board.document.project.path,
            "kicad": self.host.poll_kicad.get_version().full_version,
        }

    @poll
    def file_problem(self) -> str:
        """All the tools keep their data in the same file, so it is said once."""
        return file_problem(self.host.get_poll_board().document.project.path)

    @command
    def ignored(self, board: str) -> list[str]:
        """The warnings of that board the user does not want to see. 'board' and what they say are of the interface."""
        return self.host.settings["ignored"].get(board, [])

    @command
    def set_ignored(self, board: str, warnings: list[str]) -> None:
        kept = {k: v for k, v in self.host.settings["ignored"].items() if k != board}
        if warnings:
            kept[board] = warnings
        self.host.settings.update(ignored=dict(list(kept.items())[-BOARDS_KEPT:]))

    @command
    def board_details(self) -> dict:
        board = self.host.get_board()
        footprints = read_footprints(board)
        bounds = bounds_mm(read_edges(board, footprints))
        return {
            "size": [bounds[2] - bounds[0], bounds[3] - bounds[1]] if bounds else None,
            "layers": board.get_copper_layer_count(),
            "components": len(footprints),
        }
