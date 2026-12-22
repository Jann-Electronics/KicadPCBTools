"""kicad-cli: builds the files from what is saved on disk, without keeping KiCad busy."""
import os
import subprocess
import tempfile
import threading
from typing import Callable

from .utils.errors import ExportError

MAX_PROCESSES = 4
CHECK_SECONDS = 0.2
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


class Cancelled(Exception):
    pass


class CliError(ExportError):
    """'output' is everything the program wrote."""

    def __init__(self, message: str, output: str):
        super().__init__(message)
        self.output = output


class KiCadCli:
    """Can be used from several threads: never more than MAX_PROCESSES run at once."""

    def __init__(self, path: str, is_cancelled: Callable[[], bool]):
        self._path = path
        self._is_cancelled = is_cancelled
        self._slots = threading.Semaphore(min(MAX_PROCESSES, os.cpu_count() or 1))

    def run(self, *args: str) -> str:
        """What the program wrote. Raises CliError if it fails and Cancelled if it was cancelled."""
        # KiCad does not delete its temporary PDF files, so it is given a folder that is deleted afterward.
        with self._slots, tempfile.TemporaryDirectory(prefix="pcb-tools-", ignore_cleanup_errors=True) as temp:
            if self._is_cancelled():
                raise Cancelled
            try:
                process = subprocess.Popen(
                    [self._path, *args], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                    text=True, encoding="utf-8", errors="replace", creationflags=NO_WINDOW,
                    env={**os.environ, "TEMP": temp, "TMP": temp, "TMPDIR": temp},
                )
            except OSError as e:
                raise ExportError(f"kicad-cli could not start: {e.strerror or e}") from e
            output = self._wait(process)
        if process.returncode:
            lines = [line.strip() for line in output.splitlines() if line.strip()]
            raise CliError("\n".join(lines[-3:]) or f"kicad-cli failed with code {process.returncode}.", output)
        return output

    def _wait(self, process: subprocess.Popen) -> str:
        while True:
            try:
                return process.communicate(timeout=CHECK_SECONDS)[0]
            except subprocess.TimeoutExpired:
                if self._is_cancelled():
                    process.kill()
                    process.communicate()
                    raise Cancelled from None
