"""Detach Silkscreen against a real KiCad: the board looks the same and nothing is damaged."""
import os
import subprocess

from host.session import Host
from pcb.footprints import add_to_selection, read_footprints, read_groups
from tools.detach_silkscreen.tool import DetachSilkscreenTool
from tools.toggle_references.manager import Action, Scope, ToggleReferencesManager

from .isolated_kicad import BOARD_SCRIPTS, KICAD_BIN, SHORT, KiCadTestCase, undo


class DetachSilkscreen(KiCadTestCase):
    SCRIPT = "silk"
    BOARD = "silk"

    def setUp(self):
        self.board = self.kicad.get_board()
        self.board.clear_selection()
        self.tool = DetachSilkscreenTool(Host(connect=lambda timeout_ms: self.kicad))
        self.before = self.board.get_as_string()

    def undo_all(self, steps):
        for _ in range(steps):
            undo(self.kicad)
        self.assertEqual(self.board.get_as_string(), self.before)

    def save(self, name) -> str:
        path = os.path.join(SHORT, f"{name}.kicad_pcb")
        self.board.save_as(path, overwrite=True, include_project=False)
        return path

    def parts(self) -> dict:
        return {p["reference"]: p for p in self.tool.drawing()["parts"]}

    def test_the_board_looks_the_same(self):
        one = self.save("silk_before")
        result = self.tool.apply("all", True, False)
        self.assertEqual((result["components"], result["copied"], result["deleted"]), (31, 32, 0))
        other = self.save("silk_after")
        printed = subprocess.run([os.path.join(KICAD_BIN, "python.exe"), "-I", os.path.join(BOARD_SCRIPTS, "silk.py"), one, other],
                                 check=True, capture_output=True, text=True).stdout
        self.assertLess(float(printed.split()[-1]), 0.001)
        self.undo_all(1)

    def test_what_kicad_would_damage_is_not_touched(self):
        parts = self.parts()
        self.assertEqual({r for r, p in parts.items() if p["fragile"]}, {"H1", "D1"})
        self.assertEqual(parts["X2"]["fixed"], {"variables": 1, "boxes": 1})
        self.tool.apply("all", False, False)
        text = self.board.get_as_string()
        for kept in ("(fill hatch)", "(dimension", "(fp_text_box", '"${REFERENCE}"'):
            self.assertIn(kept, text)
        self.undo_all(1)

    def test_toggle_references_does_not_damage_them_either(self):
        result = ToggleReferencesManager(self.kicad.get_board).apply_action(Action.SHOW, Scope.ALL)
        self.assertEqual((result.processed, result.shown), (33, 31))
        text = self.board.get_as_string()
        self.assertIn("(fill hatch)", text)
        self.assertIn("(dimension", text)
        self.undo_all(1)

    def test_components_are_selected_from_the_window(self):
        parts = self.parts()
        self.assertTrue(all(p["box"] for p in parts.values()))
        x1, x2 = parts["X1"]["id"], parts["X2"]["id"]
        self.tool.select([x1, x2])
        self.assertCountEqual(self.tool.selection(), [x1, x2])
        self.tool.select([x2])
        self.assertEqual(self.tool.selection(), [x2])
        self.tool.select([])
        self.assertEqual(self.tool.selection(), [])
        self.assertEqual(self.board.get_as_string(), self.before)

    def test_a_group_for_each_component_and_the_copy_is_still_known(self):
        x1 = next(fp for fp in read_footprints(self.board) if fp.reference_field.text.text.text == "X1")
        add_to_selection(self.board, [x1.id])
        result = self.tool.apply("selection", True, True)
        self.assertTrue(result["grouped"], result["group_error"])
        self.assertEqual([(g.name, len(g.items)) for g in read_groups(self.board)], [("X1 silkscreen", 2)])
        self.assertTrue(self.parts()["X1"]["hasCopy"])
        self.assertEqual(self.tool.selection(), [x1.id.value])
        self.undo_all(2)
