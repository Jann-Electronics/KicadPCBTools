"""KiCad connection and window services used by the tools."""
import json
import os
import threading
from typing import Callable, Protocol

from kipy import KiCad
from kipy.errors import ApiError, ConnectionError

from .errors import UserError
from .project_file import write_json

IDENTIFIER = "com.jannelectronics.pcb-tools"
# Reading or updating a large board takes longer than the default 2 s.
TIMEOUT_MS = 60000
# A poll that does not answer must not leave the window waiting a minute.
POLL_TIMEOUT_MS = 5000
# APP_THEME values in KiCad; any other means follow the system.
THEMES = {0: "light", 1: "dark"}


class Dialogs(Protocol):
    def folder(self, start: str) -> str: ...
    def open_file(self, start: str, kind: str) -> str: ...
    def keep_on_top(self, on: bool) -> None: ...


class NoDialogs:
    """Without its own window, as in the tests."""

    def folder(self, start: str) -> str:
        raise UserError("File dialogs need the plugin's window.")

    open_file = folder

    def keep_on_top(self, on: bool) -> None:
        pass


class Host:
    def __init__(self, dialogs: Dialogs | None = None, connect: Callable[..., KiCad] = KiCad):
        self.kicad = connect(timeout_ms=TIMEOUT_MS)
        self.poll_kicad = connect(timeout_ms=POLL_TIMEOUT_MS)
        self.dialogs = dialogs or NoDialogs()
        self.settings = Settings(self)

    def get_board(self):
        return self.kicad.get_board()

    def get_poll_board(self):
        return self.poll_kicad.get_board()

    def kicad_theme(self) -> str:
        """The API does not expose the theme, so it comes from the KiCad settings file."""
        try:
            version = self.kicad.get_version()
            config_home = os.environ.get("KICAD_CONFIG_HOME") or os.path.join(os.environ["APPDATA"], "kicad")
            path = os.path.join(config_home, f"{version.major}.{version.minor}", "kicad_common.json")
            with open(path, encoding="utf-8") as file:
                return THEMES.get(json.load(file)["appearance"]["app_theme"], "auto")
        except (ApiError, ConnectionError, KeyError, OSError, ValueError):
            return "auto"


class Settings:
    """Window preferences, in the folder KiCad gives each plugin."""

    DEFAULTS = {"theme": "kicad", "width": 1180, "height": 800, "panel": 350, "onTop": True, "labelGrid": 0.5, "labelGrids": [],
                "vias": {}, "viaAdvanced": [], "zoneRounding": {}, "groupSilkscreen": False, "labelDrafts": {}, "ignored": {},
                "refill": "all", "refillNotice": False,
                "labelCut": {"pads": True, "silk": True, "loose": True, "drawings": False, "edge": True, "clearance": 0.2}}

    def __init__(self, host: Host):
        self._values = dict(self.DEFAULTS)
        self._path = ""
        self._lock = threading.Lock()  # The queues of the bridge can save at the same time.
        try:
            self._path = os.path.join(host.kicad.get_plugin_settings_path(IDENTIFIER), "settings.json")
            with open(self._path, encoding="utf-8") as file:
                saved = json.load(file)
            self._values.update({k: v for k, v in saved.items() if type(v) is type(self.DEFAULTS.get(k))})
            # Before, each tool had its own: who turned one off does not get them refilled without asking.
            if "refill" not in saved and any(isinstance(v, dict) and v.get("refill") is False for v in (self["zoneRounding"], *self["vias"].values())):
                self._values.update(refill="none", refillNotice=True)
        except (ApiError, ConnectionError, OSError, ValueError, AttributeError):
            pass  # Without saved settings the defaults are used.

    @property
    def folder(self) -> str:
        """Where the plugin keeps its files, or '' if KiCad does not say. It may not exist yet."""
        return os.path.dirname(self._path)

    def __getitem__(self, key: str):
        return self._values[key]

    def update(self, **values) -> None:
        with self._lock:
            self._values.update(values)
            if not self._path:
                return
            try:
                os.makedirs(os.path.dirname(self._path), exist_ok=True)
                write_json(self._path, self._values)
            except OSError:
                pass  # Losing a preference does not justify interrupting the work.
