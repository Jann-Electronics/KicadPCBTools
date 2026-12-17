"""Selection tracking in Zone Corner Rounding, against a fake board."""
import unittest
from types import SimpleNamespace

from kipy.proto.board.board_types_pb2 import ZoneType

from tools.zone_corner_rounding.tool import ZoneCornerRoundingTool

from .test_zone_manager import SHAPE, SQUARE, ZONE_ID, FakeBoard, make_zone

OTHER_ID = "22222222-2222-2222-2222-222222222222"


class FollowingTheSelection(unittest.TestCase):

    def setUp(self):
        self.board = FakeBoard(make_zone(SQUARE), make_zone(SHAPE, uuid=OTHER_ID))
        self.board.selected = [ZONE_ID]
        self.tool = ZoneCornerRoundingTool(
            SimpleNamespace(get_board=lambda: self.board, get_poll_board=lambda: self.board)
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
        corners = [{"enabled": True, "radius": 2}] * len(SQUARE)
        written = self.tool.apply({"corners": corners, "maxError": 5, "overlapFit": 100})
        self.assertEqual(written["outcome"], "done")
        self.assertEqual(self.selected(), written["state"]["version"])

    def test_adding_zones_to_the_selection_keeps_the_loaded_one(self):
        self.board.selected = [OTHER_ID, ZONE_ID]
        self.assertEqual(self.selected(), self.loaded)

    def test_nothing_usable_selected(self):
        self.board.zones[ZONE_ID].proto.type = ZoneType.ZT_RULE_AREA
        self.assertIsNone(self.tool.selection())
        self.board.selected = []
        self.assertIsNone(self.tool.selection())


if __name__ == "__main__":
    unittest.main()
