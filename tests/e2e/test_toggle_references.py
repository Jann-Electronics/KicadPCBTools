"""Toggle References and the board info against a real KiCad."""
import unittest

from tools.toggle_references.manager import Action, Scope, ToggleReferencesManager

from host.app_tool import AppTool
from host.session import Host

from .isolated_kicad import KiCadTestCase, undo


class AgainstRealKiCad(KiCadTestCase):
    SCRIPT = "fabrication"
    BOARD = "demo"

    def setUp(self):
        self.manager = ToggleReferencesManager(self.kicad.get_board)
        self.kicad.get_board().clear_selection()

    def visible(self) -> dict:
        return {p["reference"]: p["visible"] for p in self.manager.read_drawing()["parts"]}

    def select(self, *references) -> None:
        board = self.kicad.get_board()
        board.clear_selection()
        board.add_to_selection([f for f in board.get_footprints() if f.reference_field.text.value in references])

    def test_hide_all_is_one_undo_step(self):
        self.assertTrue(all(self.visible().values()))
        result = self.manager.apply_action(Action.HIDE, Scope.ALL)
        self.assertEqual((result.processed, result.hidden, result.shown), (10, 10, 0))
        self.assertFalse(any(self.visible().values()))
        undo(self.kicad)
        self.assertTrue(all(self.visible().values()))

    def test_selection_is_respected_and_kept(self):
        self.select("R1", "C1")
        result = self.manager.apply_action(Action.TOGGLE, Scope.SELECTION)
        self.assertEqual((result.processed, result.hidden), (2, 2))
        self.assertEqual({r for r, on in self.visible().items() if not on}, {"R1", "C1"})
        self.assertEqual(len(self.kicad.get_board().get_selection()), 2)
        undo(self.kicad)

    def test_nothing_to_change_writes_nothing(self):
        result = self.manager.apply_action(Action.SHOW, Scope.ALL)
        self.assertEqual((result.hidden, result.shown), (0, 0))
        self.assertTrue(all(self.visible().values()))

    def test_losing_the_selection_does_not_widen_the_scope(self):
        with self.assertRaisesRegex(ValueError, "No components"):
            self.manager.apply_action(Action.HIDE, Scope.SELECTION)

    def test_drawing_knows_the_side(self):
        back = {p["reference"] for p in self.manager.read_drawing()["parts"] if p["back"]}
        self.assertEqual(back, {"C1"})

    def test_board_details(self):
        app = AppTool(Host(connect=lambda timeout_ms: self.kicad))
        self.assertEqual(app.board()["file"], "demo.kicad_pcb")
        details = app.board_details()
        self.assertEqual((details["components"], details["layers"], details["size"]), (10, 2, None))


if __name__ == "__main__":
    unittest.main()
