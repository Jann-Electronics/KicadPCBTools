from dataclasses import asdict

from host.tool import Tool, command, poll
from pcb.footprints import read_selected_footprints

from .manager import DetachSilkscreenManager, Scope


class DetachSilkscreenTool(Tool):
    id = "detach-silkscreen"

    def __init__(self, host):
        super().__init__(host)
        self.manager = DetachSilkscreenManager(host.get_board)

    @command
    def drawing(self) -> dict:
        return self.manager.read_drawing()

    @poll
    def selection(self) -> list[str]:
        return [fp.id.value for fp in read_selected_footprints(self.host.get_poll_board())]

    @command
    def apply(self, scope: str, keep_copy: bool) -> dict:
        return asdict(self.manager.detach(Scope(scope), keep_copy))
