"""Pad Rounding against a real KiCad: only the corners change."""
import os
from collections import Counter

from host.session import Host
from pcb.footprints import add_to_selection, read_footprints
from pcb.pads import pads_in, read_selection
from tools.pad_rounding.tool import PadRoundingTool

from .isolated_kicad import SHORT, KiCadTestCase, undo

OPTIONS = {"ratio": 0.25, "max_radius": 0.25, "smd": True, "through": False, "rounded": False}
NOT_REFILLED = {"refilled": False, "refill_error": ""}


class PadRounding(KiCadTestCase):
    SCRIPT = "pads"
    BOARD = "pads"

    def setUp(self):
        self.board = self.kicad.get_board()
        self.board.clear_selection()
        self.tool = PadRoundingTool(Host(connect=lambda timeout_ms: self.kicad))

    def apply(self, options, scope, refill="none") -> dict:
        return self.tool.apply(options, scope, refill, lambda *_a, **_k: True)

    def saved(self) -> Counter:
        path = os.path.join(SHORT, "rounding.kicad_pcb")
        self.board.save_as(path, overwrite=True, include_project=False)
        with open(path, encoding="utf-8") as file:
            return Counter(line.strip() for line in file)

    def corners(self) -> list[str]:
        return sorted(p["corners"] for p in self.tool.drawing()["pads"])

    def test_only_the_corners_change_and_one_undo_restores_them(self):
        before, corners = self.saved(), self.corners()
        self.assertEqual(self.apply({**OPTIONS, "through": True}, "all"), {"rounded": 6, "squared": 0, "unchanged": 0, "grown": 0, **NOT_REFILLED})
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
        self.apply(OPTIONS, "all")
        again = {**OPTIONS, "ratio": 0.1, "rounded": True}
        self.assertEqual(self.apply(again, "all"), {"rounded": 4, "squared": 0, "unchanged": 2, "grown": 4, **NOT_REFILLED})
        self.assertEqual(self.apply(again, "all"), {"rounded": 0, "squared": 0, "unchanged": 6, "grown": 0, **NOT_REFILLED})
        self.assertEqual(self.apply({**again, "ratio": 0}, "all")["squared"], 6)
        self.assertEqual(self.corners().count("round"), 0)
        for _ in range(3):
            undo(self.kicad)

    def test_pads_are_selected_from_the_window(self):
        q1, u1 = (next(fp for fp in read_footprints(self.board) if fp.reference_field.text.text.text == name) for name in ("Q1", "U1"))
        first, *rest = [pad.id.value for pad in pads_in(u1.definition.items)]
        # What was selected in KiCad is replaced, and one pad of a component can be left out.
        add_to_selection(self.board, [q1.id, u1.id])
        self.tool.select([first])
        self.assertEqual(self.tool.selection(), [first])
        self.assertEqual(self.apply(OPTIONS, "selection")["rounded"], 1)
        self.assertEqual(self.tool.selection(), [first])
        undo(self.kicad)
        self.tool.select(rest)
        self.assertEqual(self.tool.selection(), sorted(rest))

    def test_the_zones_are_refilled_and_two_undos_restore_everything(self):
        corners = self.corners()
        q1 = next(fp for fp in read_footprints(self.board) if fp.reference_field.text.text.text == "Q1")
        add_to_selection(self.board, [q1.id])
        result = self.apply(OPTIONS, "selection", refill="all")
        self.assertTrue(result["refilled"], result["refill_error"])
        self.assertTrue(self.board.get_zones()[0].proto.filled)
        self.assertEqual(len(self.tool.selection()), 1)
        undo(self.kicad)
        self.assertNotEqual(self.corners(), corners)
        undo(self.kicad)
        self.assertEqual(self.corners(), corners)
        self.assertFalse(self.board.get_zones()[0].proto.filled)

    def test_the_drawing_names_the_components_that_would_lose_groups(self):
        drawing = self.tool.drawing()
        self.assertEqual(list(drawing["losses"].values()), [{"reference": "U1", "kinds": ["group"]}])
        self.assertTrue(drawing["zones"])
        self.assertEqual(sorted(p["obstacle"] for p in drawing["pads"] if p["obstacle"]), ["layers", "round", "round"])

    def test_selection_is_respected_and_kept(self):
        tab = next(fp for fp in read_footprints(self.board) if fp.reference_field.text.text.text == "Q1")
        small = next(fp for fp in read_footprints(self.board) if fp.reference_field.text.text.text == "U1")
        pad = pads_in(small.definition.items)[0]
        add_to_selection(self.board, [tab.id, pad.id])
        self.assertEqual(len(self.tool.selection()), 2)
        self.assertEqual(self.apply(OPTIONS, "selection")["rounded"], 2)
        self.assertCountEqual([i.value for i in read_selection(self.board)[0]], [tab.id.value, pad.id.value])
        undo(self.kicad)
