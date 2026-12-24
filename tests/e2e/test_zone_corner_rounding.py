"""Zone Corner Rounding against a real KiCad.

Each test leaves the file as it was using Ctrl+Z, and checking that is part of the test.
"""
import math
import os
import re
import tempfile
import time
import unittest

from kipy.proto.common.types import KiCadObjectType

from host.session import Host
from pcb.geometry import MM_TO_NM
from tools.zone_corner_rounding.zone_editor import read_outer_outline
from tools.zone_corner_rounding.manager import (
    HatchSmoothingLossError,
    ZoneChangedError,
    ZoneLockedError,
    ZoneNotFoundError,
    ZoneRoundingManager,
)

from tools.zone_corner_rounding.tool import ZoneCornerRoundingTool

from .isolated_kicad import KiCadTestCase


def corners_of(x, y, side=25):
    return [(p[0] * MM_TO_NM, p[1] * MM_TO_NM) for p in ((x, y), (x + side, y), (x + side, y + side), (x, y + side))]


def set_all_radii(manager, radius_mm):
    for corner in manager.corners:
        corner.radius_mm = radius_mm


class AgainstRealKiCad(KiCadTestCase):
    SCRIPT = "zones"
    BOARD = "zones"
    SINGLE_FILE = True

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.folder = tempfile.TemporaryDirectory()

    @classmethod
    def tearDownClass(cls):
        cls.folder.cleanup()
        super().tearDownClass()

    def setUp(self):
        self.board = self.kicad.get_board()
        self.board.clear_selection()
        self.original = self.saved()
        self.undo_steps = 0

    def tearDown(self):
        self.board.clear_selection()
        for _ in range(self.undo_steps):
            self.undo()
        self.assertEqual(self.saved(), self.original, "Ctrl+Z did not bring the file back")

    def saved(self):
        path = os.path.join(self.folder.name, "copy.kicad_pcb")
        self.board.save_as(path, overwrite=True, include_project=False)
        with open(path, encoding="utf-8") as f:
            # KiCad starts writing this empty section after a refill.
            return f.read().replace("\t\t(zone_defaults)\n", "")

    def undo(self):
        self.kicad.run_action("common.Interactive.undo")
        time.sleep(0.3)
        self.kicad.ping()

    def zone(self, name):
        return next(z for z in self.board.get_zones() if z.name == name)

    def select(self, name):
        self.board.clear_selection()
        self.board.add_to_selection(self.zone(name))

    def manager_for(self, name):
        self.select(name)
        manager = ZoneRoundingManager(self.kicad.get_board)
        self.assertTrue(manager.load_selected_zone())
        return manager

    def apply(self, manager, **kwargs):
        result = manager.apply(**kwargs)
        self.undo_steps += 1
        return result

    def round_all(self, manager, radius=2):
        manager.enable_all(True)
        set_all_radii(manager, radius)
        return self.apply(manager)

    def header(self, text, name):
        """Zone attributes in the file: what comes before its outline, without the fill state."""
        name_at = text.index(f'(name "{name}")')
        start = text.rfind("(zone", 0, name_at)
        return text[start:text.index("(polygon", name_at)].replace("(fill yes", "(fill")

    # --- basic flow -----------------------------------------------------------

    def test_apply_and_remove_are_exact(self):
        manager = self.manager_for("ZSIMPLE")
        self.assertEqual(manager.detected_rounded, 0)
        self.assertTrue(self.round_all(manager).changed)
        self.assertEqual(manager.detected_rounded, 4)
        self.assertEqual([c.radius_mm for c in manager.corners], [2.0] * 4)
        manager.remove_rounding()
        self.undo_steps += 1
        self.assertEqual(read_outer_outline(self.zone("ZSIMPLE")), corners_of(100, 50))

    def test_written_points_read_back_identical(self):
        manager = self.manager_for("ZSIMPLE")
        manager.enable_all(True)
        set_all_radii(manager, 2)
        expected, _ = manager.compute_modified_outline()
        self.apply(manager)
        self.assertEqual(read_outer_outline(self.zone("ZSIMPLE")), expected)

    def test_apply_drops_the_fill_and_undo_restores_it(self):
        self.assertIn("(filled_polygon", self.original)
        self.round_all(self.manager_for("ZSIMPLE"))
        zone = self.zone("ZSIMPLE")
        self.assertFalse(zone.proto.filled)
        self.assertFalse(any(layer.shapes.polygons for layer in zone.proto.filled_polygons))

    def test_the_zones_are_refilled_and_two_undos_restore_them(self):
        self.select("ZSIMPLE")
        tool = ZoneCornerRoundingTool(Host(connect=lambda timeout_ms: self.kicad))
        corners = [{"enabled": True, "radius": 2}] * len(tool.load()["corners"])
        edits = {"corners": corners, "maxError": 5, "overlapFit": 100}
        result = tool.apply(edits, lambda *_a, **_k: True, 2, "all")["result"]
        self.undo_steps += 2
        self.assertTrue(result["refilled"], result["refill_error"])
        self.assertTrue(self.zone("ZSIMPLE").proto.filled)
        self.assertEqual(tool.selection()["version"], tool.load()["version"])

    def test_selection_survives_apply(self):
        manager = self.manager_for("ZSIMPLE")
        self.round_all(manager)
        selected = self.board.get_selection(KiCadObjectType.KOT_PCB_ZONE)
        self.assertEqual([z.name for z in selected], ["ZSIMPLE"])

    def test_overlap_uses_the_percentage_of_what_fits(self):
        manager = self.manager_for("ZSIMPLE")
        manager.options.overlap_fit_percent = 80
        result = self.round_all(manager, radius=50)
        self.assertEqual(result.corners_reduced, 4)
        self.assertEqual([c.radius_mm for c in manager.corners], [10.0] * 4)

    # --- what must not change -----------------------------------------------

    def test_other_attributes_survive(self):
        for name in ("ZHOLE", "ZCUSTOM", "ZSMOOTH", "ZGROUP", "ZNONET"):
            with self.subTest(zone=name):
                self.round_all(self.manager_for(name))
                self.assertEqual(self.header(self.saved(), name), self.header(self.original, name))

    def test_hole_survives(self):
        before = self.zone("ZHOLE").proto.outline.polygons[0].holes
        before = [[(n.point.x_nm, n.point.y_nm) for n in hole.nodes] for hole in before]
        self.round_all(self.manager_for("ZHOLE"))
        after = self.zone("ZHOLE").proto.outline.polygons[0].holes
        after = [[(n.point.x_nm, n.point.y_nm) for n in hole.nodes] for hole in after]
        self.assertEqual(after, before)
        self.assertEqual(len(after), 1)

    def test_group_membership_survives(self):
        self.round_all(self.manager_for("ZGROUP"))
        members = re.search(r"\(group.*?\(members(.*?)\)", self.saved(), re.S).group(1)
        self.assertIn(self.zone("ZGROUP").id.value, members)

    def test_other_zones_are_not_touched(self):
        self.round_all(self.manager_for("ZSIMPLE"))
        saved = self.saved()
        for name in ("ZHOLE", "ZCUSTOM", "ZLOCKED", "ZARC"):
            with self.subTest(zone=name):
                self.assertEqual(self.header(saved, name), self.header(self.original, name))

    # --- real arcs -----------------------------------------------------------

    def test_real_arc_is_a_rounded_corner(self):
        manager = self.manager_for("ZARC")
        self.assertEqual(len(manager.corners), 4)
        self.assertEqual(manager.detected_rounded, 1)
        self.assertEqual(manager.corners[1].radius_mm, 5.0)

    def test_removing_a_real_arc_gives_a_sharp_corner(self):
        manager = self.manager_for("ZARC")
        manager.remove_rounding()
        self.undo_steps += 1
        for point, expected in zip(read_outer_outline(self.zone("ZARC")), corners_of(170, 50)):
            self.assertLessEqual(math.dist(point, expected), 2)

    # --- safeguards ----------------------------------------------------------

    def test_locked_zone_is_refused_and_keeps_its_lock(self):
        manager = self.manager_for("ZLOCKED")
        manager.enable_all(True)
        set_all_radii(manager, 2)
        with self.assertRaises(ZoneLockedError):
            manager.apply()
        self.assertEqual(self.saved(), self.original)
        self.assertIn("(locked yes)", self.saved())

    def test_hatch_smoothing_needs_to_be_accepted(self):
        manager = self.manager_for("ZHATCH")
        manager.enable_all(True)
        set_all_radii(manager, 2)
        with self.assertRaises(HatchSmoothingLossError):
            manager.apply()
        self.assertEqual(self.saved(), self.original)
        self.apply(manager, accept_hatch_smoothing_loss=True)
        self.assertNotIn("hatch_smoothing_level", self.header(self.saved(), "ZHATCH"))

    def test_rule_area_is_not_loaded(self):
        self.select("ZRULE")
        self.assertFalse(ZoneRoundingManager(self.kicad.get_board).load_selected_zone())

    def test_teardrop_is_not_loaded(self):
        self.select("ZTEAR")
        self.assertEqual(len(self.board.get_selection(KiCadObjectType.KOT_PCB_ZONE)), 1)
        self.assertFalse(ZoneRoundingManager(self.kicad.get_board).load_selected_zone())

    # --- editor changes with the dialog open ---------------------------------

    def test_undo_in_the_editor_is_not_overwritten(self):
        manager = self.manager_for("ZSIMPLE")
        self.round_all(manager)
        self.undo()
        self.undo_steps -= 1
        manager.corners[0].radius_mm = 3
        with self.assertRaises(ZoneChangedError):
            manager.apply()
        self.assertEqual(self.saved(), self.original)

    def test_deleted_zone_is_reported(self):
        manager = self.manager_for("ZSIMPLE")
        self.board.remove_items([self.zone("ZSIMPLE")])
        self.undo_steps += 1
        manager.enable_all(True)
        set_all_radii(manager, 2)
        with self.assertRaises(ZoneNotFoundError):
            manager.apply()

    def test_nothing_selected_loads_nothing(self):
        self.assertFalse(ZoneRoundingManager(self.kicad.get_board).load_selected_zone())


if __name__ == "__main__":
    unittest.main()
