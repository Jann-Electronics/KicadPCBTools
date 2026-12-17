from host.errors import UserError
from host.tool import Tool, command, poll

from .board_settings import read_net_classes, read_stackup, write_net_class
from .storage import read_profiles, write_profiles
from .tracks import read_widths, resize, select


class ImpedanceProfilesTool(Tool):
    """The calculation runs in the interface; here the board and profiles are read, and the classes are written."""

    id = "impedance-profiles"

    def _state(self, board) -> dict:
        return {"folder": board.get_project().path, "stackup": read_stackup(board), "classes": read_net_classes(board)}

    @command
    def open(self) -> dict:
        state = self._state(self.host.get_board())
        return {**state, "profiles": read_profiles(state["folder"])}

    @poll
    def state(self) -> dict:
        return self._state(self.host.get_poll_board())

    @command
    def save(self, folder: str, profiles: list[dict]) -> None:
        """'folder' is the one of the project the profiles came from: KiCad may have switched to another."""
        write_profiles(folder, profiles)

    @poll
    def tracks(self, name: str, field: str) -> list[dict]:
        """'field' is the width the profile uses: trackWidth or pairWidth."""
        return read_widths(self.host.get_poll_board(), name, field)

    @command
    def select(self, name: str, field: str, group: dict | None) -> int:
        """Without 'group', selects all tracks of the class."""
        return select(self.host.get_board(), name, field, group)

    @command
    def apply(self, folder: str, name: str, create: bool, values: dict[str, float], field: str, tracks: list[dict]) -> dict:
        """Writes the class and changes the width and gap of its routed tracks."""
        board = self.host.get_board()
        if board.get_project().path != folder:
            raise UserError("Another board is open in KiCad now. Nothing was changed.")
        write_net_class(self.host.kicad, board, name, create, values)
        resized, stuck = resize(board, name, field, tracks) if tracks else (0, 0)
        return {"classes": read_net_classes(board), "resized": resized, "stuck": stuck}
