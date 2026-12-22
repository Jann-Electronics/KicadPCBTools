"""Selection tracking in Zone Corner Rounding, against a fake board."""
import unittest
from types import SimpleNamespace
from unittest import mock

from kipy.proto.board.board_types_pb2 import BoardLayer, ZoneType

from tools.zone_corner_rounding.tool import ZoneCornerRoundingTool

from .test_zone_manager import SHAPE, SQUARE, ZONE_ID, FakeBoard, make_zone

OTHER_ID = "22222222-2222-2222-2222-222222222222"


class Saved(dict):
    """Like Settings, without a file."""


def apply(tool, radius=2, refill=False):
    corners = [{"enabled": True, "radius": radius}] * len(tool.manager.corners)
    return tool.apply({"corners": corners, "maxError": 5, "overlapFit": 100}, lambda *_a, **_k: True, radius, refill)


class FollowingTheSelection(unittest.TestCase):

    def setUp(self):
        self.board = FakeBoard(make_zone(SQUARE), make_zone(SHAPE, uuid=OTHER_ID))
        self.board.selected = [ZONE_ID]
        self.settings = Saved(zoneRounding={"maxError": -1, "radius": "x"})
        self.tool = ZoneCornerRoundingTool(
            SimpleNamespace(get_board=lambda: self.board, get_poll_board=lambda: self.board, settings=self.settings)
        )
        self.loaded = self.tool.load()["version"]

    def selected(self):
        return self.tool.selection()["version"]

    def test_the_loaded_zone_is_the_same_version(self):
        self.assertEqual(self.selected(), self.loaded)

    def test_another_zone_is_seen_without_touching_the_loaded_one(self):
        self.board.selected = [OTHER_ID]
        self.assertEqual(self.selected()["id"], OTHER_ID)
        self.assertEqual(self.tool.manager.zone_uuid, ZONE_ID)
        self.assertEqual(self.tool.load()["version"], self.selected())

    def test_an_edit_in_the_editor_changes_the_version(self):
        self.board.edit_move()
        self.assertEqual(self.selected()["id"], ZONE_ID)
        self.assertNotEqual(self.selected(), self.loaded)

    def test_applying_leaves_nothing_to_reload(self):
        written = apply(self.tool)
        self.assertEqual(written["outcome"], "done")
        self.assertEqual(self.selected(), written["state"]["version"])

    def test_adding_zones_to_the_selection_keeps_the_loaded_one(self):
        self.board.selected = [OTHER_ID, ZONE_ID]
        self.assertEqual(self.selected(), self.loaded)
        self.assertEqual(self.tool.selection()["count"], 2)

    def test_the_last_values_come_back_and_broken_ones_do_not(self):
        first = self.tool.load()
        self.assertEqual((first["radius"], first["maxError"], first["refill"]), (1, 1, True))
        apply(self.tool)
        again = ZoneCornerRoundingTool(self.tool.host).load()
        self.assertEqual([again[k] for k in ("radius", "maxError", "overlapFit", "refill")], [2, 5, 100, False])

    def test_a_failed_refill_does_not_hide_that_the_zone_was_written(self):
        with mock.patch("tools.zone_corner_rounding.tool.BoardWriter") as writer:
            writer.return_value.refill_zones.side_effect = TimeoutError("busy")
            result = apply(self.tool, refill=True)["result"]
        self.assertEqual((result["changed"], result["refilled"], result["refill_error"]), (True, False, "busy"))

    def test_the_holes_and_the_side_are_shown(self):
        self.board.zones[ZONE_ID] = zone = make_zone(SQUARE, hole=[(5, 5), (8, 5), (8, 8)])
        zone.proto.layers.append(BoardLayer.BL_B_Cu)
        state = self.tool.load()
        self.assertEqual((state["holes"], state["side"]), ([[[5, 5], [8, 5], [8, 8]]], "back"))

    def test_nothing_usable_selected(self):
        self.board.zones[ZONE_ID].proto.type = ZoneType.ZT_RULE_AREA
        self.assertIsNone(self.tool.selection())
        self.board.selected = []
        self.assertIsNone(self.tool.selection())


if __name__ == "__main__":
    unittest.main()
