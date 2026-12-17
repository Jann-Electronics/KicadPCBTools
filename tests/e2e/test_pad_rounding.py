"""Pad Rounding against a real KiCad: only the corners change."""
import os
from collections import Counter

from host.session import Host
from pcb.footprints import add_to_selection, read_footprints
from pcb.pads import pads_in, read_selection
from tools.pad_rounding.tool import PadRoundingTool

from .isolated_kicad import SHORT, KiCadTestCase, undo

OPTIONS = {"ratio": 0.25, "max_radius": 0.25, "smd": True, "through": False, "rounded": False}


class PadRounding(KiCadTestCase):
    SCRIPT = "pads"
    BOARD = "pads"

    def setUp(self):
        self.board = self.kicad.get_board()
        self.board.clear_selection()
        self.tool = PadRoundingTool(Host(connect=lambda timeout_ms: self.kicad))

    def saved(self) -> Counter:
        path = os.path.join(SHORT, "rounding.kicad_pcb")
        self.board.save_as(path, overwrite=True, include_project=False)
        with open(path, encoding="utf-8") as file:
            return Counter(line.strip() for line in file)

    def corners(self) -> list[str]:
        return sorted(p["corners"] for p in self.tool.drawing()["pads"])

    def test_only_the_corners_change_and_one_undo_restores_them(self):
        before, corners = self.saved(), self.corners()
        self.assertEqual(self.tool.apply({**OPTIONS, "through": True}, "all"), {"rounded": 6, "squared": 0, "unchanged": 0, "grown": 0})
        after = self.saved()
        self.assertEqual(after - before, Counter({
            '(pad "1" smd roundrect': 3, '(pad "2" smd roundrect': 2, '(pad "1" thru_hole roundrect': 1,
            "(roundrect_rratio 0.25)": 4, "(roundrect_rratio 0.05)": 1, "(roundrect_rratio 0.1562)": 1}))
        lost = {line.split()[0] for line in before - after}
        # When a footprint is sent again, KiCad loses its inner groups.
        self.assertEqual(lost, {"(pad", "(group", "(uuid", "(members", ")"})
        undo(self.kicad)
        self.assertEqual(self.corners(), corners)
        self.assertEqual(self.saved()['(group "inside"'], 1)

    def test_changes_can_follow_one_another(self):
        self.tool.apply(OPTIONS, "all")
        again = {**OPTIONS, "ratio": 0.1, "rounded": True}
        self.assertEqual(self.tool.apply(again, "all"), {"rounded": 4, "squared": 0, "unchanged": 2, "grown": 4})
        self.assertEqual(self.tool.apply(again, "all"), {"rounded": 0, "squared": 0, "unchanged": 6, "grown": 0})
        self.assertEqual(self.tool.apply({**again, "ratio": 0}, "all")["squared"], 6)
        self.assertEqual(self.corners().count("round"), 0)
        for _ in range(3):
            undo(self.kicad)

    def test_selection_is_respected_and_kept(self):
        tab = next(fp for fp in read_footprints(self.board) if fp.reference_field.text.text.text == "Q1")
        small = next(fp for fp in read_footprints(self.board) if fp.reference_field.text.text.text == "U1")
        pad = pads_in(small.definition.items)[0]
        add_to_selection(self.board, [tab.id, pad.id])
        self.assertEqual(len(self.tool.selection()), 2)
        self.assertEqual(self.tool.apply(OPTIONS, "selection")["rounded"], 2)
        self.assertCountEqual([i.value for i in read_selection(self.board)[0]], [tab.id.value, pad.id.value])
        undo(self.kicad)
