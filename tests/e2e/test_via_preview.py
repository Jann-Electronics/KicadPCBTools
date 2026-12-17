"""The via preview shows the same vias that are placed afterwards, against a real KiCad."""
from host.session import Host
from pcb.board_reader import TRACK_TYPES
from tools.route_shielding.tool import RouteShieldingTool
from tools.via_stitching.tool import ViaStitchingTool

from .isolated_kicad import KiCadTestCase


def keep_going(*_args, **_kwargs) -> bool:
    return True


class _Preview(KiCadTestCase):
    BOARD = "features"

    def open(self, tool_type) -> tuple:
        tool = tool_type(Host(connect=lambda timeout_ms: self.kicad))
        options = {**tool.defaults()["options"], "net": "GND", "refill": False}
        return tool, options

    def vias(self) -> set:
        return {(round(v.position.x / 1e6, 3), round(v.position.y / 1e6, 3)) for v in self.kicad.get_board().get_vias()}

    def assert_places_what_it_shows(self, tool, options) -> None:
        shown = tool.preview("GND", options, False, keep_going)
        before = self.vias()
        self.assertEqual(tool.apply(options, keep_going)["placed"], len(shown["vias"]))
        self.assertEqual(self.vias() - before, {tuple(v) for v in shown["vias"]})


class Shielding(_Preview):
    SCRIPT = "shielding"

    def test_follows_the_selection_and_places_what_it_shows(self):
        tool, options = self.open(RouteShieldingTool)
        board = self.kicad.get_board()
        board.clear_selection()
        empty = tool.preview("GND", options, True, keep_going)
        self.assertEqual((empty["vias"], empty["route"]), ([], []))
        self.assertTrue(empty["board"]["outline"])

        board.add_to_selection([t for t in board.get_tracks() if t.net.name == "SIG"])
        shown = tool.preview("GND", options, False, keep_going)
        self.assertIsNone(shown["board"])
        self.assertEqual(len(tool.selection()), len(board.get_selection(TRACK_TYPES)))
        self.assertGreater(len(shown["vias"]), 80)
        self.assert_places_what_it_shows(tool, options)


class Stitching(_Preview):
    SCRIPT = "stitching"

    def test_places_what_it_shows(self):
        tool, options = self.open(ViaStitchingTool)
        self.kicad.get_board().clear_selection()
        shown = tool.preview("GND", options, True, keep_going)
        self.assertTrue(shown["zones"])
        self.assertGreater(len(shown["vias"]), 10)
        self.assert_places_what_it_shows(tool, options)
