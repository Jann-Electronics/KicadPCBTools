from pcb.footprints import read_footprints
from pcb.outline import bounds_mm, read_edges

from .tool import Tool, command, poll


class AppTool(Tool):
    """What the window needs that belongs to no tool."""

    id = "app"

    @command
    def start(self) -> dict:
        return {"theme": self.host.settings["theme"], "kicadTheme": self.host.kicad_theme()}

    @command
    def set_theme(self, theme: str) -> None:
        self.host.settings.update(theme=theme)

    @command
    def panel_width(self) -> int:
        return self.host.settings["panel"]

    @command
    def set_panel_width(self, width: int) -> None:
        self.host.settings.update(panel=width)

    @poll
    def board(self) -> dict:
        """The cheap reads: requested each time the screen changes."""
        board = self.host.get_poll_board()
        return {
            "file": board.name,
            "project": board.document.project.path,
            "kicad": self.host.poll_kicad.get_version().full_version,
        }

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
