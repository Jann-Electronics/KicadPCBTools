"""Board Rotate against a real KiCad."""
import math
import os
import re

from kipy.geometry import Vector2
from kipy.proto.board.board_commands_pb2 import BoardOriginType

from host.session import Host
from tools.board_rotate.home import FILENAME
from tools.board_rotate.tool import BoardRotateTool

from .isolated_kicad import KiCadTestCase, drc, undo

NUMBER = re.compile(r"-?\d+\.?\d*(?:e-?\d+)?")


class BoardRotate(KiCadTestCase):
    SCRIPT = "rotate"
    BOARD = "rotate"

    def setUp(self):
        self.board = self.kicad.get_board()
        self.tool = BoardRotateTool(Host(connect=lambda timeout_ms: self.kicad))

    def tearDown(self):
        path = os.path.join(self.board.get_project().path, FILENAME)
        if os.path.exists(path):
            os.remove(path)

    def test_one_undo_leaves_the_board_as_it_was(self):
        before = self.board.get_as_string()
        self.assertGreater(self.tool.turn(60), 15)
        self.assertEqual(self.tool.angle(), 60)
        undo(self.kicad)
        self.assertEqual(self.tool.angle(), 0)
        self.assert_same(before, self.board.get_as_string())

    def test_a_square_turn_and_back_changes_nothing(self):
        before = self.board.get_as_string()
        self.tool.turn(90)
        self.tool.turn(0)
        self.assert_same(before, self.board.get_as_string())
        undo(self.kicad)
        undo(self.kicad)

    def test_the_chosen_side_ends_level_and_the_drc_does_not_change(self):
        faults = drc(self.board, "before")
        side = next(s for s in self.tool.read()["sides"] if round(s["out"]) == -30)
        self.tool.turn(90 - side["out"])
        turned = self.tool.read()
        top = min(turned["sides"], key=lambda s: s["from"][1] + s["to"][1])
        self.assertAlmostEqual(top["from"][1], top["to"][1], places=5)
        self.assertAlmostEqual(top["out"], 90, places=4)
        self.assertAlmostEqual(turned["angle"], 120, places=4)
        self.assertEqual(drc(self.board, "turned"), faults)
        text = self.board.get_as_string()
        self.assertEqual(text.count("(locked yes)"), 2)
        self.assertIn("(filled_polygon", text)
        self.tool.turn(0)
        self.assertEqual(drc(self.board, "back"), faults)
        for _ in range(2):
            undo(self.kicad)

    def test_text_boxes_survive_a_tilt_and_back(self):
        corners = re.compile(r'gr_text_box "note"\s+\(start ([^)]+)\)\s+\(end ([^)]+)\)')
        before = corners.search(self.board.get_as_string()).groups()
        self.tool.turn(30)
        self.tool.turn(0)
        after = corners.search(self.board.get_as_string()).groups()
        for a, b in zip(" ".join(before).split(), " ".join(after).split()):
            self.assertAlmostEqual(float(a), float(b), places=5)
        for _ in range(2):
            undo(self.kicad)

    def test_home_is_the_same_after_turning_around_different_points(self):
        before = self.tool.read()
        pad = before["pads"][0]
        self.tool.turn(60, [pad["x"], pad["y"]])
        turned = next(p for p in self.tool.read()["pads"] if p["id"] == pad["id"])
        self.assertLess(math.dist((turned["x"], turned["y"]), (pad["x"], pad["y"])), 1e-5)
        self.tool.turn(90, [20, 30])
        self.tool.turn(60, [150, 70])
        self.tool.turn(0)
        self.assert_same_place(before, self.tool.read())
        # Back to the first rotation to 60, which was around a different point than the last one.
        for _ in range(3):
            undo(self.kicad)
        self.assertEqual(self.tool.angle(), 60)
        self.tool.turn(0)
        self.assert_same_place(before, self.tool.read())
        for _ in range(2):
            undo(self.kicad)

    def test_the_origins_are_the_ones_of_the_board(self):
        self.board.set_origin(BoardOriginType.BOT_GRID, Vector2.from_xy_mm(12.5, 30))
        self.board.set_origin(BoardOriginType.BOT_DRILL, Vector2.from_xy_mm(80, 95.25))
        state = self.tool.read()
        self.assertEqual((state["grid"], state["drill"], state["middle"]), ([12.5, 30], [80, 95.25], [100, 100]))

    def assert_same_place(self, before, after):
        was, now = ({p["id"]: (p["x"], p["y"]) for p in state["pads"] + state["components"]} for state in (before, after))
        self.assertEqual(was.keys(), now.keys())
        self.assertLess(max(math.dist(was[id], now[id]) for id in was), 2e-5)

    def assert_same(self, before, after):
        """Equal, except for the 2 nm lost to rounding."""
        self.assertEqual(NUMBER.sub("#", before), NUMBER.sub("#", after))
        worst = max(math.fabs(float(a) - float(b)) for a, b in zip(NUMBER.findall(before), NUMBER.findall(after)))
        self.assertLessEqual(worst, 1e-5)
