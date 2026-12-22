from dataclasses import asdict

from host.tool import Tool, command, poll
from pcb.footprints import read_selected_footprints

from .manager import Action, Scope, ToggleReferencesManager


class ToggleReferencesTool(Tool):
    id = "toggle-references"

    def __init__(self, host):
        super().__init__(host)
        self.manager = ToggleReferencesManager(host.get_board)

    @command
    def drawing(self) -> dict:
        return self.manager.read_drawing()

    @poll
    def selection(self) -> list[str]:
        return [fp.id.value for fp in read_selected_footprints(self.host.get_poll_board())]

    @command
    def apply(self, action: str, scope: str, skip_types: list[str]) -> dict:
        return asdict(self.manager.apply_action(Action(action), Scope(scope), skip_types))
