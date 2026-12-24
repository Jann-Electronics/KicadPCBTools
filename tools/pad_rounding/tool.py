from dataclasses import asdict

from host.tool import Tool, command, poll
from pcb.footprints import replace_selection
from pcb.pads import read_selection
from pcb.refill import refill_after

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
    def select(self, ids: list[str]) -> None:
        replace_selection(self.host.get_board(), ids)

    @command
    def apply(self, options: dict, scope: str, refill: str, progress) -> dict:
        result = self.manager.apply(Options(**options), Scope(scope))
        if result.rounded + result.squared and self.manager.has_zones():
            refill_after(self.host.get_board(), result, refill, lambda: self.manager.changed, progress)
        return asdict(result)
