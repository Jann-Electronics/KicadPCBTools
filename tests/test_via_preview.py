"""The preview of the via tools, on hand-made boards."""
import json
import math
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import shapely
from kipy.errors import ApiError
from kipy.proto.common.envelope_pb2 import ApiStatusCode
from kipy.proto.common.types import PolySet
from shapely.geometry import Point

from host.errors import UserError
from host.project_file import FILENAME, OLD_FILES
from host.session import Settings
from pcb.board_reader import fill_area
from pcb.design_rules import rules_from_mapping
from pcb.geometry import mm_to_nm
from pcb.scene import draw_board
from pcb.snapshot import GroupData, TrackData, ViaData
from pcb.types import ViaGroupInfo
from tools.route_shielding.tool import RouteShieldingTool
from tools.via_stitching.manager import ViaStitchingManager
from tools.via_stitching.tool import STORE, ViaStitchingTool

from .test_via_stitching import B, F, IN1, nm, snapshot, zone

SHIELDING = {"copper": 0.6, "drill": 0.3, "extraClearance": 0, "refill": "all", "net": "GND",
             "pitch": 2, "offset": 0.5, "side": "both", "crossZones": [], "tracks": []}
STITCHING = {"copper": 0.6, "drill": 0.3, "extraClearance": 0, "refill": "all", "net": "GND",
             "fill": "area", "edgeGap": 0.5, "grid": 5, "pattern": "rectangular", "skipZones": [], "crossZones": [], "singleZones": []}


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

    def test_the_tracks_of_a_group_do_not_depend_on_the_selection(self):
        board = snapshot(tracks=[track("a", (100, 100), (110, 100), selected=True), track("b", (100, 120), (110, 120))])
        self.open(RouteShieldingTool, board)
        answer = self.preview({**SHIELDING, "tracks": ["b", "gone"]}, reload=True)
        self.assertEqual(answer["focus"], (100, 120, 110, 120))
        self.assertEqual((answer["missing"], answer["loose"]["count"], len(answer["vias"])), (1, 12, 12))
        self.assertIn("GND", answer["loose"]["advice"])
        self.assertIn("no longer on the board", self.preview({**SHIELDING, "tracks": ["gone"]})["problem"])

    def test_the_tracks_can_be_picked_alone_or_with_their_route(self):
        far = track("other net", (110, 105), (120, 105))
        far.net = "OTHER"
        arc = track("arc", (110, 100), (115, 105), layer=B)
        arc.mid = nm(113.536, 101.464)
        self.open(RouteShieldingTool, snapshot(tracks=[
            track("a", (100, 100), (110, 100)), arc, far, track("apart", (100, 120), (110, 120)),
        ]))
        picks = self.preview(SHIELDING, reload=True)["board"]["picks"]
        self.assertEqual({p["id"]: p["route"] for p in picks}, {"a": 0, "arc": 0, "other net": 1, "apart": 2})
        self.assertEqual((picks[0]["points"], picks[0]["width"]), ([[100, 100], [110, 100]], 0.25))
        self.assertGreater(len(picks[1]["points"]), 3)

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
        self.assertEqual([(z["id"], z["layers"], z["size"]) for z in answer["targets"]],
                         [("ground", ["F.Cu", "B.Cu"], [100, 60])])
        self.assertEqual(answer["inTheWay"], [])

        answer = self.preview({**STITCHING, "skipZones": ["ground"]})
        self.assertEqual((answer["zones"], len(answer["targets"])), ([], 1))
        self.assertIn("at least one zone", answer["problem"])

    def test_a_zone_without_vias_says_why(self):
        lone, empty, both = zone(layers=(F,)), zone(area=(210, 100, 220, 110), fills={}), zone(area=(230, 100, 240, 110))
        both.name = "Main"
        self.open(ViaStitchingTool, snapshot(lone, empty, both))
        answer = self.preview(STITCHING, reload=True)
        main, first, second = answer["targets"]
        self.assertEqual((main["name"], main["problem"], main["oneLayer"]), ("Main", "", False))
        self.assertGreater(main["vias"], 0)
        self.assertEqual((first["name"], first["vias"], first["oneLayer"]), ("Zone 2", 0, True))
        self.assertIn("GND has copper only on F.Cu", first["advice"])
        self.assertEqual((main["copper"], first["copper"], second["copper"]), (200, 6000, 0))
        self.assertEqual(second["problem"], "Not filled")
        self.assertEqual(answer["netZones"], {"GND": 3})
        self.assertEqual(sum(s["count"] for s in answer["skips"]), answer["skipped"])
        first = self.preview({**STITCHING, "singleZones": [lone.id]})["targets"][1]
        self.assertEqual((first["problem"], first["oneLayer"], first["vias"] > 0), ("", True, True))

    def test_an_inner_plane_is_reported_and_can_be_crossed(self):
        power = zone(net="VCC", layers=(IN1,))
        self.open(ViaStitchingTool, snapshot(zone(), power))
        answer = self.preview(STITCHING, reload=True)
        self.assertEqual((answer["vias"], answer["problem"]), ([], ""))
        self.assertIn("in the way", answer["reason"])
        self.assertEqual([(z["id"], z["net"], z["layers"]) for z in answer["inTheWay"]], [(power.id, "VCC", ["In1.Cu"])])
        blocked = answer["inTheWay"][0]["vias"]
        answer = self.preview({**STITCHING, "crossZones": [power.id]})
        self.assertEqual((len(answer["vias"]), answer["reason"]), (blocked, ""))
        self.assertEqual(answer["inTheWay"][0]["vias"], blocked)

    def test_a_zone_blocked_by_another_says_it_even_if_more_spots_are_lost_to_pads(self):
        board = snapshot(zone(), zone(net="VCC", area=(100, 100, 120, 160)),
                         via_keepouts=[shapely.box(*nm(121, 100), *nm(200, 160))])
        self.open(ViaStitchingTool, board)
        answer = self.preview(STITCHING, reload=True)
        self.assertEqual((answer["vias"], answer["targets"][0]["problem"]), ([], "Blocked by zones of other nets"))

    def test_a_group_is_planned_again_as_if_it_was_not_there(self):
        board = snapshot(zone(), zone(net="VCC"))
        ground, power = board.zones
        self.open(ViaStitchingTool, board)
        options = {**STITCHING, "crossZones": [power.id]}
        first = self.preview(options, reload=True)["vias"]
        board.vias = [ViaData(str(i), nm(*p), mm_to_nm(0.6), mm_to_nm(0.3), "GND", 0) for i, p in enumerate(first)]
        gaps = shapely.union_all([Point(v.position).buffer(mm_to_nm(0.5)) for v in board.vias])
        power.fills = {layer: fill.difference(gaps) for layer, fill in power.fills.items()}
        board.groups = [GroupData("g", "ViaStitching_1", [v.id for v in board.vias])]

        def again(options):
            return self.tool.preview(options["net"], options, False, lambda *_a, **_k: True, replaced="g")

        after = self.preview(options)
        self.assertEqual((after["vias"], after["targets"][0]["done"]), ([], True))
        self.assertEqual(again(options)["vias"], first)
        # On the other net the vias left a gap in the fill, which must not count.
        self.assertEqual(again({**options, "net": "VCC", "crossZones": [ground.id]})["vias"], first)
        self.assertGreater(len(again({**options, "grid": 2})["vias"]), len(first))
        board.groups = []
        self.assertIn("no longer on the board", again(options)["problem"])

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
            self.tool.apply({**STITCHING, "refill": "none"}, lambda *_a, **_k: True)
        self.assertIsNotNone(self.preview(STITCHING)["board"])


class Replacing(unittest.TestCase):
    def test_the_group_is_read_once_and_deleted_with_its_vias(self):
        board = snapshot(zones=[zone("GND", (F, B), (0, 0, 20, 20))], vias=[ViaData("v", nm(5, 5), mm_to_nm(0.6), mm_to_nm(0.3), "GND", 0)])
        board.groups = [GroupData("g", "ViaStitching_1", ["v"])]
        kicad = mock.Mock()
        kicad.get_nets.return_value = [SimpleNamespace(name="GND")]
        with mock.patch("pcb.via_manager.read_board_rules", return_value=board.rules):
            manager = ViaStitchingManager(lambda: kicad)
            manager.options.via.copper_diameter_mm, manager.options.via.drill_diameter_mm = 0.6, 0.3
            manager.list_groups = mock.Mock(return_value=[ViaGroupInfo("g", "ViaStitching_1", "GND", ["v"], 1, 0, 0)])
            with mock.patch("pcb.via_manager.BoardReader", FakeReader(board)), mock.patch("pcb.via_manager.refill_after"), \
                    mock.patch("pcb.via_manager.BoardWriter") as writer:
                writer.return_value.place_vias.return_value = ["new"]
                manager.apply(replaced_group="g")
        self.assertEqual(manager.list_groups.call_count, 1)
        self.assertEqual(writer.return_value.place_vias.call_args.args[-1], ["v", "g"])


class KeptFills(unittest.TestCase):
    def test_many_teardrops_do_not_push_out_a_large_fill(self):
        def fill(points, x=0):
            shapes = PolySet()
            nodes = shapes.polygons.add().outline.nodes
            for i in range(points):
                point = nodes.add().point
                point.x_nm, point.y_nm = x + round(1e6 * math.cos(math.tau * i / points)), round(1e6 * math.sin(math.tau * i / points))
            return shapes.SerializeToString()

        large = fill_area(fill(2000))
        for i in range(200):
            fill_area(fill(20, i))
        self.assertIs(fill_area(fill(2000)), large)


class Remembering(unittest.TestCase):

    def open(self, tool_type, folder):
        board = mock.Mock(get_nets=lambda: [SimpleNamespace(name="GND")], get_selection=lambda _types: [])
        host = SimpleNamespace(get_board=lambda: board,
                               kicad=SimpleNamespace(get_plugin_settings_path=lambda _id: folder))
        host.settings = Settings(host)
        return tool_type(host)

    def test_the_last_options_come_back_and_fit_the_board(self):
        for tool_type, used in ((ViaStitchingTool, {**STITCHING, "grid": 1.5, "pattern": "concentric"}),
                                (RouteShieldingTool, {**SHIELDING, "side": "left"})):
            with self.subTest(tool_type.id), tempfile.TemporaryDirectory() as folder, \
                    mock.patch("pcb.via_manager.read_board_rules") as rules:
                rules.return_value = snapshot().rules
                tool = self.open(tool_type, folder)
                first = tool.defaults()["options"]
                tool._set_options(used)
                tool._used = used
                tool.close()
                kept = {key: value for key, value in used.items() if key != "refill"}
                self.assertEqual(self.open(tool_type, folder).defaults()["options"], kept)
                self.assertFalse(tool.advanced())
                tool.set_advanced(True)
                self.assertTrue(self.open(tool_type, folder).advanced())

                rules.return_value = rules_from_mapping({"min_via_diameter": 0.8})
                self.assertEqual(self.open(tool_type, folder).defaults()["options"], {**kept, "copper": 0.8})

                rules.return_value = snapshot().rules
                for broken in ({"copper": "x"}, {"copper": None}, {"copper": -1}, "x"):
                    tool.host.settings.update(vias={tool_type.id: broken})
                    self.assertEqual(self.open(tool_type, folder).defaults()["options"], first, broken)


class SavedGroups(unittest.TestCase):

    def test_options_are_kept_by_group(self):
        with tempfile.TemporaryDirectory() as folder:
            self.assertEqual(STORE.read(folder), {})
            STORE.save(folder, "a", STITCHING)
            STORE.save(folder, "b", {**STITCHING, "grid": 2, "skipZones": ["z"]})
            saved = STORE.read(folder)
            self.assertEqual((saved["a"]["grid"], saved["b"]["grid"], saved["b"]["skipZones"]), (5, 2, ["z"]))
            self.assertNotIn("net", saved["a"])

            (Path(folder) / FILENAME).write_text("{}", encoding="utf-8")
            with self.assertRaises(UserError):
                STORE.save(folder, "c", STITCHING)
            self.assertEqual((Path(folder) / FILENAME).read_text(encoding="utf-8"), "{}")

    def test_a_group_made_with_the_whole_clearance_can_be_read(self):
        with tempfile.TemporaryDirectory() as folder:
            old = {"id": "a", "clearance": 0.3, "grid": 1, "pattern": "rectangular", "refill": True,
                   "skipZones": [], "crossZones": [], "singleZones": []}
            (Path(folder) / OLD_FILES[STORE.section]).write_text(json.dumps({"version": 1, "groups": [old]}), encoding="utf-8")
            read = STORE.read(folder)["a"]
            self.assertEqual((read["clearance"], read["fill"], read["edgeGap"]), (0.3, "area", 0.5))

    def test_the_old_clearance_becomes_the_extra_one(self):
        net = SimpleNamespace(name="GND")
        board = mock.Mock(get_nets=lambda: [net], get_netclass_for_nets=lambda _nets: {"GND": SimpleNamespace(clearance=mm_to_nm(0.127))})
        tool = ViaStitchingTool(mock.Mock(get_board=lambda: board))
        with mock.patch("tools.via_tool.read_board_rules", return_value=snapshot().rules):
            for saved, extra in (({"clearance": 0.05}, 0), ({"clearance": 0.327}, 0.2), ({"extraClearance": 0.1, "clearance": None}, 0.1)):
                self.assertEqual(tool._from_store(saved, "GND"), {"extraClearance": extra})
            self.assertEqual(tool._from_store({}, "GND"), {})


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
