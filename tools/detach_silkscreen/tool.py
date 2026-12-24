from dataclasses import asdict

from host.tool import Tool, command, poll
from pcb.footprints import read_selected_footprints, replace_selection

from .manager import DetachSilkscreenManager, Scope


class DetachSilkscreenTool(Tool):
    id = "detach-silkscreen"

    def __init__(self, host):
        super().__init__(host)
        self.manager = DetachSilkscreenManager(host.get_board)

    @command
    def drawing(self) -> dict:
        return self.manager.read_drawing()

    @command
    def group(self) -> bool:
        """Whether the drawings were grouped the last time."""
        return self.host.settings["groupSilkscreen"]

    @poll
    def selection(self) -> list[str]:
        return [fp.id.value for fp in read_selected_footprints(self.host.get_poll_board())]

    @command
    def select(self, ids: list[str]) -> None:
        replace_selection(self.host.get_board(), ids)

    @command
    def apply(self, scope: str, keep_copy: bool, group: bool) -> dict:
        self.host.settings.update(groupSilkscreen=group)
        return asdict(self.manager.detach(Scope(scope), keep_copy, group))
