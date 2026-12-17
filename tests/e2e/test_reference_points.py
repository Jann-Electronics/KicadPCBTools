"""Footprints with reference points, which the kipy wrappers cannot read, against a real KiCad."""
import os

from host.app_tool import AppTool
from host.session import Host
from pcb.board_reader import BoardReader
from pcb.footprints import read_footprints, select_footprints
from pcb.via_manager import read_board_rules
from tools.detach_silkscreen import manager as detach
from tools.toggle_references import manager as toggle

from .isolated_kicad import SHORT, KiCadTestCase, undo


class ReferencePoints(KiCadTestCase):
    SCRIPT = "points"
    BOARD = "points"

    def setUp(self):
        self.board = self.kicad.get_board()
        self.board.clear_selection()

    def saved_points(self, name: str) -> int:
        path = os.path.join(SHORT, f"{name}.kicad_pcb")
        self.board.save_as(path, overwrite=True, include_project=False)
        with open(path, encoding="utf-8") as f:
            return sum(line.strip().startswith("(point") for line in f)

    def test_kipy_still_cannot_read_them(self):
        """If this stops failing, pcb/footprints.py is no longer needed for reading."""
        with self.assertRaises(NotImplementedError):
            self.board.get_footprints()

    def test_home_screen_and_via_tools_read_the_board(self):
        app = AppTool(Host(connect=lambda timeout_ms: self.kicad))
        self.assertEqual(app.board_details()["components"], 2)
        snapshot = BoardReader(self.board).read(read_board_rules(self.board))
        self.assertEqual([len(g.item_ids) for g in snapshot.groups], [2])

    def test_toggle_references_keeps_the_points(self):
        before = self.saved_points("before")
        self.assertGreater(before, 0)
        manager = toggle.ToggleReferencesManager(self.kicad.get_board)
        select_footprints(self.board, read_footprints(self.board))
        result = manager.apply_action(toggle.Action.HIDE, toggle.Scope.SELECTION)
        self.assertEqual((result.processed, result.hidden), (2, 2))
        self.assertFalse(any(p["visible"] for p in manager.read_drawing()["parts"]))
        self.assertEqual(self.saved_points("toggled"), before)
        undo(self.kicad)
        self.assertTrue(all(p["visible"] for p in manager.read_drawing()["parts"]))

    def test_detach_silkscreen_keeps_the_points(self):
        before = self.saved_points("before")
        manager = detach.DetachSilkscreenManager(self.kicad.get_board)
        self.assertEqual(manager.detach(detach.Scope.ALL, True).components, 2)
        self.assertFalse(any(p["items"] for p in manager.read_drawing()["parts"]))
        self.assertEqual(self.saved_points("detached"), before)
        undo(self.kicad)
        self.assertTrue(all(p["items"] for p in manager.read_drawing()["parts"]))
