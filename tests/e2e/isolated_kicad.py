"""A real pcbnew with its own settings, documents, cache and socket: the user's are not touched.

The tests start and kill processes, so they only run with PCB_TOOLS_E2E=1.
"""
import collections
import json
import os
import shutil
import subprocess
import time
import unittest

from kipy import KiCad

ENABLED = os.environ.get("PCB_TOOLS_E2E") == "1"
KICAD_BIN = os.environ.get("KICAD_BIN") or os.path.join(os.environ.get("LOCALAPPDATA", ""), "Programs", "KiCad", "10.0", "bin")
# The API socket lives in TEMP; a long path gives "Address invalid".
SHORT = os.path.join(os.environ.get("LOCALAPPDATA", ""), "Temp", "pcbt_e2e")
SOCKET = "ipc://" + os.path.join(SHORT, "tmp", "kicad", "api.sock")
BOARD_SCRIPTS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "boards")

# DRC violations that a badly placed via can cause.
VIA_VIOLATIONS = ("shorting_items", "clearance", "items_not_allowed", "hole_clearance",
                  "copper_edge_clearance", "via_dangling", "via_diameter", "drill_out_of_range",
                  "annular_width", "hole_to_hole")


def make_boards(script: str, target: str = "") -> str:
    """Runs a script from boards/ with KiCad's Python and returns the folder it wrote to."""
    folder = os.path.join(SHORT, "boards", script)
    shutil.rmtree(folder, ignore_errors=True)
    os.makedirs(folder)
    subprocess.run([os.path.join(KICAD_BIN, "python.exe"), "-I", os.path.join(BOARD_SCRIPTS, f"{script}.py"),
                    os.path.join(folder, target) if target else folder], check=True, capture_output=True)
    return folder


class IsolatedKiCad:
    def __init__(self, board_path: str | None):
        self.board_path = board_path
        self.process = None

    def start(self) -> KiCad:
        cfg = os.path.join(SHORT, "cfg")
        if not os.path.isdir(os.path.join(cfg, "10.0")):
            shutil.copytree(os.path.join(os.environ["APPDATA"], "kicad", "10.0"), os.path.join(cfg, "10.0"))
        env = dict(os.environ)
        for name in ("tmp", "docs", "cache"):
            os.makedirs(os.path.join(SHORT, name), exist_ok=True)
        env.update(
            TEMP=os.path.join(SHORT, "tmp"), TMP=os.path.join(SHORT, "tmp"),
            KICAD_CONFIG_HOME=cfg,
            KICAD_DOCUMENTS_HOME=os.path.join(SHORT, "docs"),
            KICAD_CACHE_HOME=os.path.join(SHORT, "cache"),
        )
        sock_file = SOCKET[len("ipc://"):]
        if os.path.exists(sock_file):
            os.remove(sock_file)
        args = [os.path.join(KICAD_BIN, "pcbnew.exe")] + ([self.board_path] if self.board_path else [])
        self.process = subprocess.Popen(args, env=env)
        deadline = time.monotonic() + 90
        while time.monotonic() < deadline:
            try:
                kicad = KiCad(socket_path=SOCKET, client_name="pcb-tools-e2e", timeout_ms=60000)
                kicad.get_board()
                return kicad
            except Exception:
                time.sleep(1)
        self.stop()
        raise RuntimeError("pcbnew did not answer on the API socket")

    def stop(self) -> None:
        if self.process is not None:
            self.process.kill()
            self.process.wait(30)
            self.process = None


def undo(kicad: KiCad) -> None:
    kicad.run_action("common.Interactive.undo")
    time.sleep(0.5)
    kicad.ping()


def drc(board, name: str) -> collections.Counter:
    """Saves a copy of the open board with its project and runs the kicad-cli DRC on it."""
    # KiCad does not replace an existing .kicad_pro: the board would be checked with another board's rules.
    folder = os.path.join(SHORT, "drc", name)
    shutil.rmtree(folder, ignore_errors=True)
    os.makedirs(folder)
    path = os.path.join(folder, f"{name}.kicad_pcb")
    board.save_as(path, overwrite=True, include_project=True)
    out = path + ".json"
    subprocess.run([os.path.join(KICAD_BIN, "kicad-cli.exe"), "pcb", "drc", "--format", "json",
                    "--severity-all", "--output", out, path], check=True, capture_output=True)
    with open(out, encoding="utf-8") as f:
        return collections.Counter(v["type"] for v in json.load(f)["violations"])


class KiCadTestCase(unittest.TestCase):
    """Opens BOARD, a path relative to the folder that SCRIPT in boards/ leaves."""

    SCRIPT = ""
    BOARD = ""
    SINGLE_FILE = False  # The script gets the board path instead of the folder.

    @classmethod
    def setUpClass(cls):
        if not ENABLED:
            raise unittest.SkipTest("PCB_TOOLS_E2E is not 1")
        file = f"{cls.BOARD}.kicad_pcb"
        folder = make_boards(cls.SCRIPT, file if cls.SINGLE_FILE else "")
        cls.session = IsolatedKiCad(os.path.join(folder, file))
        cls.kicad = cls.session.start()

    @classmethod
    def tearDownClass(cls):
        cls.session.stop()

    def assert_drc_clean(self, name: str) -> None:
        counts = drc(self.kicad.get_board(), name)
        found = {k: v for k, v in counts.items() if k in VIA_VIOLATIONS}
        self.assertEqual(found, {}, f"DRC: {dict(counts)}")
