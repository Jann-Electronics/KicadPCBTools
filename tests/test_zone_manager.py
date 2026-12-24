"""Manager tests against a fake board. Need kipy, but not KiCad.

From the plugin folder, with the python.exe of the plugin's environment:
    python -m unittest tests.test_zone_manager
"""
import math
import unittest

from kipy.board_types import Zone
from kipy.proto.board.board_types_pb2 import TeardropType, ZoneType
from kipy.proto.common.commands.editor_commands_pb2 import ItemStatusCode
from kipy.proto.common.types import DocumentSpecifier

from shapely.geometry import Polygon

from pcb.geometry import MM_TO_NM
from tools.zone_corner_rounding.zone_editor import read_outer_outline
from tools.zone_corner_rounding.manager import (
    HatchSmoothingLossError,
    ZoneChangedError,
    ZoneLockedError,
    ZoneNotFoundError,
    ZoneRoundingManager,
)

SQUARE = [(0, 0), (20, 0), (20, 20), (0, 20)]
SHAPE = [(0, 0), (40, 0), (40, 20), (25, 20), (25, 35), (0, 35)]
ZONE_ID = "11111111-1111-1111-1111-111111111111"


def mm(value):
    return int(round(value * MM_TO_NM))


def nm(points):
    return [(mm(x), mm(y)) for x, y in points]


def set_all_radii(manager, radius_mm):
    for corner in manager.corners:
        corner.radius_mm = radius_mm


def add_nodes(line, points):
    for x, y in points:
        node = line.nodes.add()
        node.point.x_nm = mm(x)
        node.point.y_nm = mm(y)
    line.closed = True


def make_zone(points, hole=None, uuid=ZONE_ID, zone_type=ZoneType.ZT_COPPER):
    zone = Zone()
    zone.proto.id.value = uuid
    zone.proto.type = zone_type
    zone.proto.filled = True
    zone.proto.filled_polygons.add()
    polygon = zone.proto.outline.polygons.add()
    add_nodes(polygon.outline, points)
    if hole:
        add_nodes(polygon.holes.add(), hole)
    return zone


class FakeBoard:
    """Behaves like the API: returns copies, and only changes what is sent in a commit."""

    def __init__(self, *zones):
        self.zones = {z.id.value: z for z in zones}
        self.selected = list(self.zones)
        self.locked = set()
        self.hatch_smoothing = set()
        self.updates = 0
        self.fail_update = None
        self.reject_update = False
        self.document = DocumentSpecifier()
        self.client = self

    @staticmethod
    def _copy(zone):
        return Zone(proto=zone.proto)

    def refill_zones(self, block):
        pass

    def get_zones(self):
        return [self._copy(z) for z in self.zones.values()]

    def get_selection(self, _types):
        return [self._copy(self.zones[uuid]) for uuid in self.selected]

    def send(self, command, response_type):
        """Only UpdateItems: the zone is written without a commit."""
        if self.fail_update:
            raise self.fail_update
        reply = response_type()
        for packed in command.items:
            result = reply.updated_items.add()
            result.item.CopyFrom(packed)
            result.status.code = ItemStatusCode.ISC_INVALID_DATA if self.reject_update else ItemStatusCode.ISC_OK
            if not self.reject_update:
                zone = Zone()
                packed.Unpack(zone.proto)
                self.zones[zone.id.value] = zone
        self.updates += 1
        return reply

    def get_as_string(self):
        parts = ["(kicad_pcb\n"]
        for uuid in self.zones:
            lock = "\t\t(locked yes)\n" if uuid in self.locked else ""
            smooth = " (hatch_smoothing_level 2)" if uuid in self.hatch_smoothing else ""
            parts.append(
                f'\t(zone\n\t\t(net "GND")\n{lock}\t\t(uuid "{uuid}")\n'
                f"\t\t(fill yes (mode hatch){smooth})\n\t\t(polygon\n\t\t)\n\t)\n"
            )
        return "".join(parts) + ")\n"

    # What a user would do in the editor with the dialog open.
    def edit_move(self, uuid=ZONE_ID, dx=50):
        for node in self.zones[uuid].proto.outline.polygons[0].outline.nodes:
            node.point.x_nm += mm(dx)


def make_board(points, hole=None):
    board = FakeBoard(make_zone(points, hole))
    return board, board.zones[ZONE_ID]


def loaded(points, radius=None):
    board, _ = make_board(points)
    manager = ZoneRoundingManager(lambda: board)
    manager.load_selected_zone()
    if radius is not None:
        set_all_radii(manager, radius)
        manager.enable_all(True)
        manager.apply()
    return board, manager


def outline(board):
    return read_outer_outline(board.zones[ZONE_ID])


class EditableRounding(unittest.TestCase):

    def test_rounded_zone_shows_its_real_corners(self):
        board, manager = loaded(SQUARE, 2)
        self.assertGreater(len(outline(board)), 4)
        self.assertEqual(len(manager.corners), 4)
        self.assertEqual(manager.detected_rounded, 4)
        self.assertTrue(all(c.enabled and c.radius_mm == 2.0 for c in manager.corners))

    def test_change_one_radius(self):
        _, manager = loaded(SQUARE, 2)
        manager.corners[1].radius_mm = 5
        result = manager.apply()
        self.assertTrue(result.changed)
        self.assertEqual([c.radius_mm for c in manager.corners], [2.0, 5.0, 2.0, 2.0])

    def test_remove_gives_the_sharp_outline_back(self):
        board, manager = loaded(SHAPE, 2)
        result = manager.remove_rounding()
        self.assertTrue(result.changed)
        self.assertEqual(outline(board), nm(SHAPE))
        self.assertEqual(manager.detected_rounded, 0)
        self.assertFalse(any(c.enabled for c in manager.corners))

    def test_disabling_all_and_applying_also_removes(self):
        board, manager = loaded(SQUARE, 2)
        manager.enable_all(False)
        manager.apply()
        self.assertEqual(outline(board), nm(SQUARE))

    def test_restore_after_moving_the_zone(self):
        board, manager = loaded(SQUARE)
        for corner, radius in zip(manager.corners, [3, 1, 2, 4]):
            corner.enabled = True
            corner.radius_mm = radius
        manager.corners[1].enabled = False
        manager.apply()
        manager.remove_rounding()
        board.edit_move()
        self.assertTrue(manager.load_selected_zone())
        self.assertTrue(manager.can_restore)
        self.assertTrue(manager.restore_rounding())
        manager.apply()
        self.assertEqual([(c.enabled, c.radius_mm) for c in manager.corners],
                         [(True, 3.0), (False, 1), (True, 2.0), (True, 4.0)])
        self.assertEqual(min(p[0] for p in outline(board)), mm(50))

    def test_restore_refuses_when_corner_count_changed(self):
        board, manager = loaded(SQUARE, 2)
        manager.remove_rounding()
        node = board.zones[ZONE_ID].proto.outline.polygons[0].outline.nodes.add()
        node.point.x_nm, node.point.y_nm = mm(-5), mm(10)
        self.assertFalse(manager.restore_rounding())

    def test_holes_are_preserved(self):
        hole = [(5, 5), (15, 5), (15, 15), (5, 15)]
        board, _ = make_board(SQUARE, hole)
        manager = ZoneRoundingManager(lambda: board)
        manager.load_selected_zone()
        manager.enable_all(True)
        set_all_radii(manager, 2)
        manager.apply()
        manager.remove_rounding()
        holes = board.zones[ZONE_ID].proto.outline.polygons[0].holes
        self.assertEqual(len(holes), 1)
        self.assertEqual([(n.point.x_nm, n.point.y_nm) for n in holes[0].nodes], nm(hole))

    def test_other_contours_are_preserved(self):
        board, zone = make_board(SQUARE)
        add_nodes(zone.proto.outline.polygons.add().outline, [(50, 0), (70, 0), (70, 20)])
        manager = ZoneRoundingManager(lambda: board)
        manager.load_selected_zone()
        manager.enable_all(True)
        set_all_radii(manager, 2)
        manager.apply()
        polygons = board.zones[ZONE_ID].proto.outline.polygons
        self.assertEqual(len(polygons), 2)
        self.assertEqual(len(polygons[1].outline.nodes), 3)

    def test_warns_when_outline_cannot_be_recognized(self):
        _, manager = loaded(SQUARE)
        manager.enable_all(True)
        set_all_radii(manager, 10)
        self.assertTrue(manager.apply().not_recognizable)

    def test_radius_that_fits_exactly_is_accepted_and_removable(self):
        rectangle = [(0, 0), (10, 0), (10, 30), (0, 30)]
        board, manager = loaded(rectangle, 5)
        self.assertEqual(manager.detected_rounded, 4)
        self.assertEqual([c.radius_mm for c in manager.corners], [5.0] * 4)
        # Repeating the cycle must not keep changing the zone size.
        for _ in range(100):
            manager.remove_rounding()
            for point, expected in zip(outline(board), nm(rectangle)):
                self.assertLessEqual(math.dist(point, expected), 2)
            self.assertTrue(manager.restore_rounding())
            manager.apply()
            self.assertEqual(manager.detected_rounded, 4)

    def test_skipped_corner_stays_active_with_its_radius(self):
        _, manager = loaded(SQUARE)
        manager.enable_all(False)
        manager.corners[0].enabled = True
        manager.corners[0].radius_mm = 0
        manager.corners[2].enabled = True
        manager.corners[2].radius_mm = 2
        result = manager.apply()
        self.assertEqual(result.corners_skipped, 1)
        self.assertTrue(manager.corners[0].enabled)
        self.assertEqual(manager.corners[0].radius_mm, 0)

    def _overlapping_neighbours(self, percent):
        _, manager = loaded(SQUARE)
        manager.options.overlap_fit_percent = percent
        for corner in manager.corners[:2]:
            corner.enabled = True
            corner.radius_mm = 15
        return manager

    def test_overlapping_corners_use_a_percentage_of_what_fits(self):
        for percent, expected in ((90, 9.0), (50, 5.0), (100, 10.0)):
            with self.subTest(percent=percent):
                manager = self._overlapping_neighbours(percent)
                result = manager.apply()
                self.assertEqual(result.corners_skipped, 0)
                self.assertEqual(result.corners_reduced, 2)
                self.assertEqual(manager.detected_rounded, 2)
                self.assertEqual([c.radius_mm for c in manager.corners[:2]], [expected] * 2)

    def test_status_says_how_a_corner_was_reduced(self):
        _, result = self._overlapping_neighbours(90).compute_modified_outline()
        self.assertEqual(result.per_corner_status[0], "Reduced: 9.000 mm (90% of 10.000)")

    def test_corner_too_large_for_its_edge_is_reduced(self):
        _, manager = loaded(SQUARE)
        manager.corners[0].enabled = True
        manager.corners[0].radius_mm = 50
        result = manager.apply()
        self.assertEqual(result.corners_skipped, 0)
        self.assertEqual(result.corners_reduced, 1)
        self.assertEqual(manager.corners[0].radius_mm, 18.0)

    def test_an_arc_does_not_cut_through_a_slot_or_a_hole(self):
        slotted = [(0, 0), (20, 0), (20, 20), (0, 20), (0, 19.5), (1.5, 1.2), (0, 19)]
        for points, hole in ((slotted, None), (SQUARE, [(2, 2), (4, 2), (4, 4), (2, 4)])):
            with self.subTest(hole=hole):
                board, _ = make_board(points, hole)
                manager = ZoneRoundingManager(lambda: board)
                manager.load_selected_zone()
                manager.corners[0].enabled, manager.corners[0].radius_mm = True, 15
                rounded, result = manager.compute_modified_outline()
                shape = Polygon(rounded)
                self.assertTrue(shape.is_valid)
                self.assertTrue(hole is None or shape.contains(Polygon(nm(hole))))
                self.assertEqual((result.corners_rounded, result.corners_reduced), (1, 1))
                self.assertIn("in the way", result.per_corner_status[0])
                manager.apply()
                self.assertFalse(manager.apply().changed)

    def test_radius_that_fits_ignores_the_percentage(self):
        _, manager = loaded(SQUARE)
        manager.options.overlap_fit_percent = 50
        manager.enable_all(True)
        set_all_radii(manager, 3)
        result = manager.apply()
        self.assertEqual(result.corners_reduced, 0)
        self.assertEqual([c.radius_mm for c in manager.corners], [3.0] * 4)

    def test_applying_a_reduced_outline_again_changes_nothing(self):
        manager = self._overlapping_neighbours(90)
        manager.apply()
        result = manager.apply()
        self.assertEqual(result.corners_reduced, 0)
        self.assertFalse(result.changed)

    def test_reduced_rounding_can_be_removed(self):
        board, manager = loaded(SQUARE)
        manager.enable_all(True)
        set_all_radii(manager, 50)
        manager.apply()
        self.assertEqual(manager.detected_rounded, 4)
        manager.remove_rounding()
        for point, expected in zip(outline(board), nm(SQUARE)):
            self.assertLessEqual(math.dist(point, expected), 2)

    def test_invalid_overlap_percentage_is_rejected(self):
        for percent in (0, -5, 101):
            with self.subTest(percent=percent):
                manager = self._overlapping_neighbours(percent)
                with self.assertRaises(ValueError):
                    manager.apply()

    def test_applying_the_same_outline_changes_nothing(self):
        board, manager = loaded(SQUARE)
        result = manager.apply()
        self.assertFalse(result.changed)
        self.assertEqual(board.updates, 0)


class RealArcs(unittest.TestCase):

    def _zone_with_arc(self):
        board, zone = make_board(SQUARE)
        line = zone.proto.outline.polygons[0].outline
        line.ClearField("nodes")
        add_nodes(line, [(0, 0), (15, 0)])
        arc = line.nodes.add().arc
        arc.start.x_nm, arc.start.y_nm = mm(15), 0
        offset = 5 * math.sqrt(0.5)
        arc.mid.x_nm, arc.mid.y_nm = mm(15 + offset), mm(5 - offset)
        arc.end.x_nm, arc.end.y_nm = mm(20), mm(5)
        add_nodes(line, [(20, 20), (0, 20)])
        return board

    def test_arc_is_recognized_as_a_rounded_corner(self):
        board = self._zone_with_arc()
        manager = ZoneRoundingManager(lambda: board)
        manager.load_selected_zone()
        self.assertEqual(len(manager.corners), 4)
        self.assertEqual(manager.detected_rounded, 1)
        self.assertEqual(manager.corners[1].radius_mm, 5.0)

    def test_removing_the_arc_gives_a_sharp_corner(self):
        board = self._zone_with_arc()
        manager = ZoneRoundingManager(lambda: board)
        manager.load_selected_zone()
        manager.remove_rounding()
        for point, expected in zip(outline(board), nm(SQUARE)):
            self.assertLessEqual(math.dist(point, expected), 2)


class WritingToKiCad(unittest.TestCase):

    def test_apply_is_a_single_update_and_drops_the_fill(self):
        board, _ = loaded(SQUARE, 2)
        self.assertEqual(board.updates, 1)
        self.assertFalse(board.zones[ZONE_ID].proto.filled)
        self.assertEqual(len(board.zones[ZONE_ID].proto.filled_polygons), 0)

    def test_failed_update_changes_nothing(self):
        board, manager = loaded(SQUARE)
        manager.enable_all(True)
        set_all_radii(manager, 2)
        board.fail_update = OSError("busy")
        with self.assertRaises(OSError):
            manager.apply()
        self.assertEqual(outline(board), nm(SQUARE))
        self.assertTrue(board.zones[ZONE_ID].proto.filled)
        self.assertTrue(all(c.enabled and c.radius_mm == 2 for c in manager.corners))

    def test_a_rejected_update_is_not_reported_as_done(self):
        board, manager = loaded(SQUARE)
        manager.enable_all(True)
        set_all_radii(manager, 2)
        board.reject_update = True
        with self.assertRaisesRegex(RuntimeError, "nothing was changed"):
            manager.apply()
        self.assertEqual(outline(board), nm(SQUARE))
        self.assertTrue(all(c.enabled and c.radius_mm == 2 for c in manager.corners))

    def test_failed_remove_keeps_the_radii_in_the_table(self):
        board, manager = loaded(SQUARE, 2)
        board.fail_update = OSError("busy")
        with self.assertRaises(OSError):
            manager.remove_rounding()
        self.assertTrue(all(c.enabled and c.radius_mm == 2.0 for c in manager.corners))
        self.assertFalse(manager.can_restore)

    def test_rule_areas_are_not_loaded(self):
        board = FakeBoard(make_zone(SQUARE, zone_type=ZoneType.ZT_RULE_AREA))
        manager = ZoneRoundingManager(lambda: board)
        self.assertFalse(manager.load_selected_zone())

    def test_teardrops_are_not_loaded(self):
        board, zone = make_board(SQUARE)
        zone.proto.copper_settings.teardrop.type = TeardropType.TDT_VIA_PAD
        manager = ZoneRoundingManager(lambda: board)
        self.assertFalse(manager.load_selected_zone())

    def test_zones_with_empty_teardrop_settings_are_loaded(self):
        board, zone = make_board(SQUARE)
        zone.proto.copper_settings.teardrop.type = TeardropType.TDT_NONE
        manager = ZoneRoundingManager(lambda: board)
        self.assertTrue(manager.load_selected_zone())


class AttributesTheApiWouldLose(unittest.TestCase):

    def _ready(self):
        board, manager = loaded(SQUARE)
        manager.enable_all(True)
        set_all_radii(manager, 2)
        return board, manager

    def test_locked_zone_is_refused(self):
        board, manager = self._ready()
        board.locked.add(ZONE_ID)
        with self.assertRaises(ZoneLockedError):
            manager.apply()
        self.assertEqual(board.updates, 0)
        self.assertEqual(outline(board), nm(SQUARE))

    def test_locked_zone_refuses_remove_and_keeps_the_table(self):
        board, manager = loaded(SQUARE, 2)
        board.locked.add(ZONE_ID)
        with self.assertRaises(ZoneLockedError):
            manager.remove_rounding()
        self.assertTrue(all(c.enabled and c.radius_mm == 2.0 for c in manager.corners))

    def test_locked_zone_can_still_be_loaded_and_previewed(self):
        board, manager = self._ready()
        board.locked.add(ZONE_ID)
        self.assertTrue(manager.load_selected_zone())
        self.assertGreater(len(manager.compute_modified_outline()[0]), 0)

    def test_nothing_to_change_is_not_refused(self):
        board, manager = loaded(SQUARE)
        board.locked.add(ZONE_ID)
        self.assertFalse(manager.apply().changed)

    def test_hatch_smoothing_needs_to_be_accepted(self):
        board, manager = self._ready()
        board.hatch_smoothing.add(ZONE_ID)
        with self.assertRaises(HatchSmoothingLossError):
            manager.apply()
        self.assertEqual(board.updates, 0)
        self.assertTrue(manager.apply(accept_hatch_smoothing_loss=True).changed)
        self.assertEqual(board.updates, 1)

    def test_remove_passes_the_hatch_smoothing_answer_on(self):
        board, manager = loaded(SQUARE, 2)
        board.hatch_smoothing.add(ZONE_ID)
        with self.assertRaises(HatchSmoothingLossError):
            manager.remove_rounding()
        self.assertTrue(all(c.enabled for c in manager.corners))
        self.assertTrue(manager.remove_rounding(accept_hatch_smoothing_loss=True).changed)
        self.assertEqual(outline(board), nm(SQUARE))

    def test_unknown_zone_text_refuses_to_write(self):
        board, manager = self._ready()
        board.get_as_string = lambda: "(kicad_pcb)"
        with self.assertRaises(RuntimeError):
            manager.apply()
        self.assertEqual(board.updates, 0)


class SafetyWithTheDialogOpen(unittest.TestCase):

    def test_edit_in_the_editor_is_not_overwritten(self):
        board, manager = loaded(SQUARE)
        board.edit_move()
        manager.enable_all(True)
        set_all_radii(manager, 2)
        with self.assertRaises(ZoneChangedError):
            manager.apply()
        self.assertEqual(min(p[0] for p in outline(board)), mm(50))
        self.assertTrue(all(c.enabled and c.radius_mm == 2 for c in manager.corners))
        self.assertTrue(manager.apply().changed)
        self.assertEqual(min(p[0] for p in outline(board)), mm(50))

    def test_remove_does_not_overwrite_an_edit_either(self):
        board, manager = loaded(SQUARE, 2)
        board.edit_move()
        with self.assertRaises(ZoneChangedError):
            manager.remove_rounding()
        self.assertTrue(all(c.enabled for c in manager.corners))

    def test_deleted_zone_is_reported_and_clears_the_state(self):
        board, manager = loaded(SQUARE)
        del board.zones[ZONE_ID]
        board.selected.clear()
        with self.assertRaises(ZoneNotFoundError):
            manager.apply()
        self.assertFalse(manager.has_zone)

    def test_each_operation_asks_for_the_current_board(self):
        board, manager = loaded(SQUARE)
        other = FakeBoard(make_zone(SHAPE, uuid="22222222-2222-2222-2222-222222222222"))
        manager._get_board = lambda: other
        with self.assertRaises(ZoneNotFoundError):
            manager.apply()
        self.assertTrue(manager.load_selected_zone())
        self.assertEqual(len(manager.corners), len(SHAPE))

    def test_load_without_selection_reloads_the_current_zone(self):
        board, manager = loaded(SQUARE)
        board.selected.clear()
        board.edit_move()
        self.assertTrue(manager.load_selected_zone())
        self.assertEqual(min(c.x_nm for c in manager.corners), mm(50))

    def test_load_with_nothing_available_is_empty(self):
        board, _ = make_board(SQUARE)
        board.selected.clear()
        manager = ZoneRoundingManager(lambda: board)
        self.assertFalse(manager.load_selected_zone())
        self.assertFalse(manager.has_zone)

    def test_invalid_radius_is_reported_not_marked_ok(self):
        _, manager = loaded(SQUARE)
        manager.corners[0].enabled = True
        manager.corners[0].radius_mm = 0
        _, result = manager.compute_modified_outline()
        self.assertEqual(result.corners_rounded, 0)
        self.assertEqual(result.corners_skipped, 1)
        self.assertIsNotNone(result.per_corner_status[0])

    def test_concave_angle_is_reported(self):
        _, manager = loaded([(0, 0), (20, 0), (20, 10), (10, 10), (10, 20), (0, 20)])
        self.assertEqual(round(manager.corners[3].interior_angle_deg), 270)


if __name__ == "__main__":
    unittest.main()
