"""Which zones are refilled after a change, against a real KiCad."""
from types import SimpleNamespace
from unittest import mock

from kipy.board_types import BoardLayer, Track
from kipy.geometry import Vector2
from shapely.geometry import Point

from host.session import Host
from pcb.commits import commit
from pcb.refill import refill_after
from tools.differential_pairs.tool import DifferentialPairsTool
from tools.pad_rounding.tool import PadRoundingTool
from tools.via_stitching.manager import ViaStitchingManager
from tools.zone_corner_rounding.tool import ZoneCornerRoundingTool

from .isolated_kicad import KiCadTestCase, undo

PADS = {"ratio": 0.25, "max_radius": None, "smd": True, "through": True, "rounded": True}


def go_on(*_, **__) -> bool:
    return True


class Refill(KiCadTestCase):
    SCRIPT = "refill"
    BOARD = "zones"

    def setUp(self):
        self.host = Host(connect=lambda **_: self.kicad)
        self.board = self.kicad.get_board()
        self.board.clear_selection()
        self.board.refill_zones()
        # A track of another net in each zone, that the fill does not know about yet.
        tracks = []
        for x in (115, 155):
            track = Track()
            track.start, track.end = Vector2.from_xy_mm(x, 105), Vector2.from_xy_mm(x + 5, 105)
            track.width, track.layer = 250_000, BoardLayer.BL_F_Cu
            track.net = next(net for net in self.board.get_nets() if net.name == "SIG")
            tracks.append(track)
        with commit(self.board, "tracks"):
            self.tracks = self.board.create_items(tracks)
        self.before = self.fills()

    def tearDown(self):
        self.board.remove_items(self.board.get_tracks() + self.board.get_vias())

    def zone(self, name):
        return next(zone for zone in self.board.get_zones() if zone.name == name)

    def fills(self) -> dict:
        return {zone.name: [len(p.outline.nodes) + sum(len(hole.nodes) for hole in p.holes) for shapes in zone.filled_polygons.values() for p in shapes]
                for zone in self.board.get_zones()}

    def refilled(self) -> set[str]:
        return {name for name, fill in self.fills().items() if fill != self.before[name]}

    def select(self, items):
        self.board.clear_selection()
        self.board.add_to_selection(items)

    def selected(self) -> list[str]:
        return [item.id.value for item in self.board.get_selection()]

    def test_only_the_zone_that_a_pad_touches(self):
        pad = min(self.board.get_pads(), key=lambda p: p.position.x)
        self.select([pad])
        result = PadRoundingTool(self.host).apply({**PADS, "ratio": 0.3}, "selection", "touched", go_on)
        self.assertEqual((result["rounded"], result["refilled"], result["refill_error"]), (1, True, ""))
        self.assertEqual((self.refilled(), self.selected()), ({"GND"}, [pad.id.value]))
        undo(self.kicad)
        self.assertEqual(self.refilled(), set())

    def test_none_and_all(self):
        pad = min(self.board.get_pads(), key=lambda p: p.position.x)
        for mode, ratio, expected in (("none", 0.1, set()), ("all", 0.2, {"GND", "VCC"})):
            self.select([pad])
            result = PadRoundingTool(self.host).apply({**PADS, "ratio": ratio}, "selection", mode, go_on)
            self.assertEqual((result["refilled"], self.refilled()), (bool(expected), expected))

    def test_the_zone_whose_corners_are_rounded(self):
        self.select([self.zone("GND")])
        tool = ZoneCornerRoundingTool(self.host)
        state = tool.load()
        edits = {"corners": [{"enabled": True, "radius": 3} for _ in state["corners"]], "maxError": 5, "overlapFit": 90}
        written = tool.apply(edits, go_on, 3, "touched")
        self.assertEqual((written["result"]["refilled"], written["result"]["refill_error"], self.refilled()), (True, "", {"GND"}))
        undo(self.kicad)
        undo(self.kicad)

    def test_a_pair_in_a_locked_zone(self):
        leg = {"layer": int(BoardLayer.BL_F_Cu), "width": 0.2, "options": [[[[150, 112], [160, 112]], [[150, 112.4], [160, 112.4]]]]}
        with mock.patch("tools.differential_pairs.sketch.Sketch.is_attached", return_value=True):
            placed = DifferentialPairsTool(self.host).draw([{"nets": ["SIG", "GND"], "legs": [leg]}], [], True, "touched", go_on)
        self.assertEqual((placed["refilled"], placed["refill_error"], self.refilled()), (True, "", {"VCC"}))

    def test_vias_far_from_every_zone(self):
        result = SimpleNamespace(refilled=False, refill_error="")
        refill_after(self.board, result, "touched", lambda: [(None, Point(135e6, 115e6).buffer(3e5))])
        self.assertEqual((result.refilled, result.refill_error, self.refilled()), (False, "", set()))

    def test_stitching_touches_its_zone(self):
        manager = ViaStitchingManager(self.kicad.get_board)
        manager.options.net_name, manager.options.grid_mm, manager.options.refill = "GND", 8, "touched"
        result = manager.apply()
        self.assertGreater(result.placed, 0)
        self.assertEqual((result.refill_error, self.refilled()), ("", {"GND"}))
