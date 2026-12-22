from dataclasses import asdict

from host.tool import Tool, command, poll
from pcb.board_writer import BoardWriter, refill_after
from pcb.pads import read_selection

from .manager import Options, PadRoundingManager, Scope


class PadRoundingTool(Tool):
    id = "pad-rounding"

    def __init__(self, host):
        super().__init__(host)
        self.manager = PadRoundingManager(host.get_board)

    @command
    def drawing(self) -> dict:
        return self.manager.read_drawing()

    @poll
    def selection(self) -> list[str]:
        return sorted(read_selection(self.host.get_poll_board())[1])

    @command
    def apply(self, options: dict, scope: str, refill: bool, progress) -> dict:
        result = self.manager.apply(Options(**options), Scope(scope))
        if refill and result.rounded + result.squared and self.manager.has_zones():
            refill_after(BoardWriter(self.host.get_board(), "Pad Rounding"), result, progress)
        return asdict(result)
