from dataclasses import asdict

from host.tool import Tool, command, poll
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
    def apply(self, options: dict, scope: str) -> dict:
        return asdict(self.manager.apply(Options(**options), Scope(scope)))
