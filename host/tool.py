"""What a tool offers to the interface."""
from typing import TYPE_CHECKING, Callable

if TYPE_CHECKING:
    from .session import Host


def command(method: Callable) -> Callable:
    """Lets the interface call the method. Commands run one at a time."""
    method.exposed = "command"
    return method


def poll(method: Callable) -> Callable:
    """Like command, but uses the poll connection and does not wait for the running operation."""
    method.exposed = "poll"
    return method


def local(method: Callable) -> Callable:
    """Like command, but for what does not use KiCad: it does not wait for the running operation, which can be changing the same data."""
    method.exposed = "local"
    return method


class Tool:
    """Receives and returns only data that can be written as JSON."""

    id = ""

    def __init__(self, host: "Host"):
        self.host = host

    def close(self) -> None:
        """Leaves the editor as it was. Called when the window closes."""
