from host.tool import Tool, command

from .manager import BoardRotateManager


class BoardRotateTool(Tool):
    id = "board-rotate"

    def __init__(self, host):
        super().__init__(host)
        self.manager = BoardRotateManager(host.get_board)

    @command
    def read(self) -> dict:
        return self.manager.read()

    @command
    def angle(self) -> float:
        return self.manager.angle()

    @command
    def turn(self, angle: float, around: list[float] | None = None) -> int:
        return self.manager.turn(angle, around)

    @command
    def set_home(self) -> None:
        self.manager.set_home()

    @command
    def save_views(self, folder: str, views: list[dict]) -> None:
        self.manager.save_views(folder, views)
