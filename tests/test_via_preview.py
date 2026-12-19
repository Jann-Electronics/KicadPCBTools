"""The preview of the via tools, on hand-made boards."""
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

from kipy.errors import ApiError
from kipy.proto.common.envelope_pb2 import ApiStatusCode

from host.session import Settings
from pcb.design_rules import rules_from_mapping
from pcb.geometry import mm_to_nm
from pcb.scene import draw_board
from pcb.snapshot import TrackData, ViaData
from tools.route_shielding.tool import RouteShieldingTool
from tools.via_stitching.tool import ViaStitchingTool

from .test_via_stitching import B, F, IN1, nm, snapshot, zone

SHIELDING = {"copper": 0.6, "drill": 0.3, "clearance": 0.2, "refill": True, "cross": False, "net": "GND",
             "pitch": 2, "offset": 0.5, "side": "both"}
STITCHING = {"copper": 0.6, "drill": 0.3, "clearance": 0.2, "refill": True, "cross": False, "net": "GND",
             "grid": 5, "pattern": "rectangular"}


def track(uid, a, b, selected=False, layer=F):
    return TrackData(nm(*a), nm(*b), mm_to_nm(0.25), 0, net="SIG", id=uid, selected=selected, layer=layer)


class FakeReader:
    """Always returns the same board and counts the full reads."""

    def __init__(self, board):
        self.board = board
        self.selected = {i.id for i in board.tracks + board.zones if i.selected}
        self.reads = 0
        self.errors = []  # Raised by the next reads, in order.
        self.unknown_selection = set()

    def __call__(self, _board):
        return self

    def read(self, _rules):
        self.reads += 1
        if self.errors:
            raise self.errors.pop(0)
        self.read_selection(self.board)
        return self.board

    def read_selection(self, board):
        items = board.tracks + board.zones
        for item in items:
            item.selected = item.id in self.selected
        self.unknown_selection = self.selected - {i.id for i in items}


class Previewing(unittest.TestCase):

    def open(self, tool_type, board):
        self.reader = FakeReader(board)
        for name, value in (("BoardReader", self.reader), ("read_board_rules", lambda _board: board.rules)):
            patcher = mock.patch(f"pcb.via_manager.{name}", value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.tool = tool_type(mock.Mock(settings={"vias": {}}))

    def preview(self, options, reload=False):
        return self.tool.preview(options["net"] if options else "GND", options, reload, lambda *_a, **_k: True)

    def test_shielding_shows_the_same_vias_it_would_place(self):
        self.open(RouteShieldingTool, snapshot(tracks=[track("t", (100, 100), (110, 100), selected=True)]))
        answer = self.preview(SHIELDING, reload=True)
        # 0.125 half track + 0.5 + 0.3 radius, on each side and every 2 mm.
        self.assertEqual(sorted(answer["vias"]), sorted([x, y] for x in range(100, 111, 2) for y in (99.075, 100.925)))
        self.assertEqual(answer["route"], [{"side": "front", "width": 0.25, "d": "M100.000 100.000L110.000 100.000"}])
        self.assertEqual(answer["focus"], (100, 100, 110, 100))
        self.assertEqual(answer["arrows"], "M104.750 99.750L105.000 100.000L104.750 100.250")

    def test_the_board_is_read_again_only_when_needed(self):
        self.open(RouteShieldingTool, snapshot(tracks=[
            track("a", (100, 100), (110, 100), selected=True), track("b", (100, 120), (110, 120)),
        ]))
        self.assertIsNotNone(self.preview(SHIELDING, reload=True)["board"])
        self.reader.selected = {"b"}
        answer = self.preview(SHIELDING)
        self.assertIsNone(answer["board"])
        self.assertTrue(all(y > 118 for _, y in answer["vias"]))
        self.assertEqual(self.reader.reads, 1)

        self.reader.selected = {"drawn after the last read"}
        self.assertIsNotNone(self.preview(SHIELDING)["board"])
        self.assertIsNone(self.preview(SHIELDING)["board"])
        self.assertEqual(self.reader.reads, 2)

    def test_without_a_plan_the_board_is_still_drawn(self):
        self.open(RouteShieldingTool, snapshot(tracks=[track("t", (100, 100), (110, 100))]))
        answer = self.preview(SHIELDING, reload=True)
        self.assertEqual((answer["vias"], answer["route"], answer["focus"]), ([], [], None))
        self.assertIn("No tracks selected", answer["problem"])
        self.assertEqual(self.preview(None)["problem"], "")

    def test_stitching_draws_the_zones_it_fills(self):
        ground, power = zone(), zone(net="VCC", area=(210, 100, 230, 120))
        ground.id, power.id = "ground", "power"
        self.open(ViaStitchingTool, snapshot(ground, power))
        answer = self.preview(STITCHING, reload=True)
        self.assertEqual((answer["zones"], answer["focus"]), (["ground"], None))
        self.assertGreater(len(answer["vias"]), 100)
        self.assertEqual([(z["side"], bool(z["fill"])) for z in answer["board"]["zones"]], [("front", True)] * 2)

        self.reader.selected = {"power"}
        answer = self.preview(STITCHING)
        self.assertEqual((answer["zones"], answer["focus"]), (["power"], (210, 100, 230, 120)))
        self.assertIn("belong to VCC", answer["problem"])

    def test_an_inner_plane_is_reported_and_can_be_crossed(self):
        self.open(ViaStitchingTool, snapshot(zone(), zone(net="VCC", layers=(IN1,))))
        answer = self.preview(STITCHING, reload=True)
        self.assertEqual((answer["vias"], answer["problem"]), ([], ""))
        self.assertGreater(answer["skipped_inner_zones"], 100)
        answer = self.preview({**STITCHING, "cross": True})
        self.assertGreater(len(answer["vias"]), 100)
        self.assertEqual(answer["skipped_inner_zones"], 0)

    def test_waits_while_kicad_is_busy(self):
        self.open(ViaStitchingTool, snapshot(zone()))
        self.reader.errors = [ApiError("busy", code=ApiStatusCode.AS_BUSY)] * 2
        with mock.patch("tools.via_tool.time.sleep"):
            self.assertGreater(len(self.preview(STITCHING, reload=True)["vias"]), 100)
        self.assertEqual(self.reader.reads, 3)

        self.reader.errors = [ApiError("refused")]
        with self.assertRaisesRegex(ApiError, "refused"):
            self.preview(STITCHING, reload=True)

    def test_the_old_board_is_not_used_after_a_failed_read_or_a_write(self):
        self.open(ViaStitchingTool, snapshot(zone()))
        self.preview(STITCHING, reload=True)
        self.reader.errors = [RuntimeError("lost")]
        with self.assertRaisesRegex(RuntimeError, "lost"):
            self.preview(STITCHING, reload=True)
        self.assertIsNotNone(self.preview(STITCHING)["board"])
        self.assertIsNone(self.preview(STITCHING)["board"])

        with mock.patch.object(self.tool.manager, "_write"):
            self.tool.apply({**STITCHING, "refill": False}, lambda *_a, **_k: True)
        self.assertIsNotNone(self.preview(STITCHING)["board"])


class Remembering(unittest.TestCase):

    def open(self, tool_type, folder):
        board = mock.Mock(get_nets=lambda: [SimpleNamespace(name="GND")], get_selection=lambda _types: [])
        host = SimpleNamespace(get_board=lambda: board,
                               kicad=SimpleNamespace(get_plugin_settings_path=lambda _id: folder))
        host.settings = Settings(host)
        return tool_type(host)

    def test_the_last_options_come_back_and_fit_the_board(self):
        for tool_type, used in ((ViaStitchingTool, {**STITCHING, "grid": 1.5, "pattern": "concentric", "cross": True}),
                                (RouteShieldingTool, {**SHIELDING, "side": "left"})):
            with self.subTest(tool_type.id), tempfile.TemporaryDirectory() as folder, \
                    mock.patch("pcb.via_manager.read_board_rules") as rules:
                rules.return_value = snapshot().rules
                tool = self.open(tool_type, folder)
                first = tool.defaults()["options"]
                tool._set_options(used)
                tool._used = used
                tool.close()
                self.assertEqual(self.open(tool_type, folder).defaults()["options"], used)

                rules.return_value = rules_from_mapping({"min_via_diameter": 0.8})
                self.assertEqual(self.open(tool_type, folder).defaults()["options"], {**used, "copper": 0.8})

                rules.return_value = snapshot().rules
                for broken in ({"copper": "x"}, {"copper": None}, {"copper": -1}, "x"):
                    tool.host.settings.update(vias={tool_type.id: broken})
                    self.assertEqual(self.open(tool_type, folder).defaults()["options"], first, broken)


class Drawing(unittest.TestCase):

    def test_discs_of_the_same_size_share_a_path(self):
        vias = [ViaData(str(i), nm(i, 1), mm_to_nm(0.6), mm_to_nm(0.3), "GND", 0) for i in range(3)]
        drawn = draw_board(snapshot(vias=vias, tracks=[track("t", (0, 0), (5, 0), layer=B)]))
        self.assertEqual(drawn["vias"], [{"width": 0.6, "d": "M0.000 1.000h0M1.000 1.000h0M2.000 1.000h0"}])
        self.assertEqual([t["side"] for t in drawn["tracks"]], ["back"])
        self.assertEqual(drawn["bounds"], (0, 0, 5, 0))

    def test_an_empty_board(self):
        self.assertIsNone(draw_board(snapshot())["bounds"])


if __name__ == "__main__":
    unittest.main()
