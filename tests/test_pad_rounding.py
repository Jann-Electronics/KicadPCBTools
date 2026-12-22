"""Pad Rounding against a fake KiCad. Needs kipy, but not KiCad."""
import unittest
from types import SimpleNamespace
from unittest import mock

from kipy.proto.board.board_types_pb2 import FootprintInstance, Pad, PadStackShape, PadStackType, PadType, ZoneType
from kipy.proto.common.commands import editor_commands_pb2
from kipy.proto.common.types import DocumentSpecifier

from host.errors import UserError
from pcb.footprints import read_losses
from pcb.pads import draw_pad, pads_in
from tools.pad_rounding.manager import Options, PadRoundingManager, Scope
from tools.pad_rounding.tool import PadRoundingTool

MM = 1_000_000
RECT, ROUND, OVAL = PadStackShape.PSS_RECTANGLE, PadStackShape.PSS_ROUNDRECT, PadStackShape.PSS_OVAL


def pad(uid, size=(1, 0.5), shape=RECT, kind=PadType.PT_SMD, ratio=0.0, stack=PadStackType.PST_NORMAL, parent="U1"):
    item = Pad(type=kind)
    item.id.value = uid
    item.parent.value = parent
    item.pad_stack.type = stack
    copper = item.pad_stack.copper_layers.add(shape=shape, corner_rounding_ratio=ratio)
    copper.size.x_nm, copper.size.y_nm = (int(v * MM) for v in size)
    return item


class FakeKiCad:
    """Changes are saved when the commit is closed. Sending a footprint again removes it from the selection."""

    def __init__(self, *pads):
        self.document = DocumentSpecifier()
        self.client = self
        self.pads = {p.id.value: p for p in pads}
        self.selected = []
        self.commits = 0
        self.reject = False
        self.zones = []
        self.text = ""

    def get_zones(self):
        return self.zones

    def get_as_string(self):
        return self.text

    def get_shapes(self):
        return []

    def send(self, command, response_type):
        return getattr(self, "_" + type(command).__name__)(command, response_type())

    def _footprint(self, uid):
        footprint = FootprintInstance()
        footprint.id.value = uid
        for item in self.pads.values():
            if item.parent.value == uid:
                footprint.definition.items.add().Pack(item)
        return footprint

    def _GetItems(self, _command, reply):
        for uid in dict.fromkeys(p.parent.value for p in self.pads.values()):
            reply.items.add().Pack(self._footprint(uid))
        return reply

    def _GetSelection(self, _command, reply):
        for uid in self.selected:
            reply.items.add().Pack(self.pads[uid] if uid in self.pads else self._footprint(uid))
        return reply

    def _AddToSelection(self, command, reply):
        self.selected.extend(uid.value for uid in command.items)
        return reply

    def _BeginCommit(self, _command, reply):
        self._pending = {}
        return reply

    def _UpdateItems(self, command, reply):
        for packed in command.items:
            footprint = FootprintInstance()
            packed.Unpack(footprint)
            pads = pads_in(footprint.definition.items)
            self._pending.update({p.id.value: p for p in pads})
            code = editor_commands_pb2.ItemStatusCode
            reply.updated_items.add().status.code = code.ISC_INVALID_DATA if self.reject else code.ISC_OK
            self.selected = [uid for uid in self.selected if uid != footprint.id.value and uid not in self._pending]
        return reply

    def _EndCommit(self, command, reply):
        if command.action == editor_commands_pb2.CommitAction.CMA_COMMIT:
            self.commits += 1
            self.pads.update(self._pending)
        return reply


class PadRounding(unittest.TestCase):
    def setUp(self):
        self.board = FakeKiCad(
            pad("small"), pad("big", (6, 5), parent="Q1"), pad("tht", (1.6, 1.6), kind=PadType.PT_PTH, parent="J1"),
            pad("done", (1, 1), ROUND, ratio=0.1), pad("oval", shape=OVAL), pad("edge", kind=PadType.PT_EDGE_CONNECTOR),
            pad("hole", kind=PadType.PT_NPTH), pad("stacked", stack=PadStackType.PST_FRONT_INNER_BACK))
        self.manager = PadRoundingManager(lambda: self.board)

    def apply(self, scope=Scope.ALL, **changes):
        options = {"ratio": 0.25, "max_radius": 0.25, "smd": True, "through": False, "rounded": False, **changes}
        result = self.manager.apply(Options(**options), scope)
        return result.rounded, result.squared, result.unchanged

    def ratios(self) -> dict:
        """Only the ones that ended up rounded."""
        layers = {uid: p.pad_stack.copper_layers[0] for uid, p in self.board.pads.items()}
        return {uid: layer.corner_rounding_ratio for uid, layer in layers.items() if layer.shape == ROUND}

    def test_rectangular_smd_pads_in_one_commit(self):
        self.assertEqual(self.apply(), (3, 0, 0))
        self.assertEqual(self.ratios(), {"small": 0.25, "big": 0.05, "edge": 0.25, "done": 0.1})
        self.assertEqual(self.board.commits, 1)

    def test_without_a_limit_large_pads_get_large_corners(self):
        self.apply(max_radius=None)
        self.assertEqual(self.ratios()["big"], 0.25)

    def test_through_hole_and_rounded_pads_are_optional(self):
        self.assertEqual(self.apply(smd=False, through=True), (1, 0, 0))
        self.assertEqual(self.ratios(), {"tht": 0.1562, "done": 0.1})
        self.assertEqual(self.apply(rounded=True)[0], 4)
        self.assertEqual(self.ratios()["done"], 0.25)

    def test_the_second_time_nothing_changes(self):
        options = {"through": True, "rounded": True}
        self.apply(**options)
        self.assertEqual(self.apply(**options), (0, 0, 5))
        self.assertEqual(self.board.commits, 1)

    def test_zero_makes_pads_square(self):
        self.apply()
        self.assertEqual(self.apply(ratio=0, rounded=True), (0, 4, 0))
        self.assertEqual(self.ratios(), {})

    def test_pads_that_gain_copper_are_counted(self):
        options = Options(ratio=0.2, max_radius=None, smd=True, through=False, rounded=True)
        self.assertEqual(self.manager.apply(options, Scope.ALL).grown, 0)
        options.ratio = 0.15
        self.assertEqual(self.manager.apply(options, Scope.ALL).grown, 4)
        options.ratio = 0
        self.assertEqual(self.manager.apply(options, Scope.ALL).grown, 4)

    def test_selection_takes_pads_and_components(self):
        self.board.selected = ["Q1", "small"]
        self.assertEqual(self.apply(Scope.SELECTION), (2, 0, 0))
        self.assertEqual(set(self.ratios()), {"big", "small", "done"})
        self.assertCountEqual(self.board.selected, ["Q1", "small"])

    def test_losing_the_selection_does_not_widen_the_scope(self):
        with self.assertRaisesRegex(UserError, "No pads"):
            self.apply(Scope.SELECTION)

    def test_invalid_sizes(self):
        for change in ({"ratio": 0.6}, {"ratio": -0.1}, {"ratio": float("nan")}, {"max_radius": 0}):
            with self.subTest(change), self.assertRaises(UserError):
                self.apply(**change)

    def test_a_rejection_changes_nothing(self):
        self.board.reject = True
        with self.assertRaisesRegex(RuntimeError, "nothing was changed"):
            self.apply()
        self.assertEqual((self.ratios(), self.board.commits), ({"done": 0.1}, 0))


class Refill(unittest.TestCase):
    OPTIONS = {"ratio": 0.25, "max_radius": 0.25, "smd": True, "through": False, "rounded": False}

    def apply(self, zone_type, refill=True, error=None, **options):
        board = FakeKiCad(pad("a"))
        board.zones = [SimpleNamespace(type=zone_type)]
        tool = PadRoundingTool(SimpleNamespace(get_board=lambda: board))
        with mock.patch("tools.pad_rounding.tool.BoardWriter") as writer:
            writer.return_value.refill_zones.side_effect = error
            result = tool.apply({**self.OPTIONS, **options}, "all", refill, lambda *_a, **_k: True)
        return result["rounded"], result["refilled"], result["refill_error"]

    def test_only_when_it_is_asked_and_useful(self):
        self.assertEqual(self.apply(ZoneType.ZT_COPPER), (1, True, ""))
        self.assertEqual(self.apply(ZoneType.ZT_COPPER, refill=False), (1, False, ""))
        self.assertEqual(self.apply(ZoneType.ZT_TEARDROP), (1, False, ""))
        self.assertEqual(self.apply(ZoneType.ZT_COPPER, smd=False), (0, False, ""))

    def test_a_failure_does_not_hide_that_the_pads_changed(self):
        self.assertEqual(self.apply(ZoneType.ZT_COPPER, error=TimeoutError("busy")), (1, False, "busy"))


class Losses(unittest.TestCase):
    def test_only_what_is_inside_a_footprint_counts(self):
        text = """(kicad_pcb
\t(footprint "a"
\t\t(uuid "one")
\t\t(fp_line
\t\t\t(uuid "line")
\t\t)
\t\t(group "inside"
\t\t\t(uuid "g1")
\t\t)
\t)
\t(footprint "b"
\t\t(uuid "two")
\t\t(dimension
\t\t\t(type aligned)
\t\t)
\t\t(fp_poly
\t\t\t(fill cross_hatch)
\t\t)
\t)
\t(footprint "c"
\t\t(uuid "three")
\t\t(fp_poly
\t\t\t(fill yes)
\t\t)
\t)
\t(dimension
\t\t(uuid "d1")
\t)
\t(group "outside"
\t\t(uuid "g2")
\t)
)"""
        footprints = [FootprintInstance() for _ in range(3)]
        for footprint, uid in zip(footprints, ("one", "two", "three")):
            footprint.id.value = uid
            footprint.reference_field.text.text.text = uid.upper()
        self.assertEqual(read_losses(SimpleNamespace(get_as_string=lambda: text), footprints), {
            "one": {"reference": "ONE", "kinds": ["group"]},
            "two": {"reference": "TWO", "kinds": ["dimension", "hatch"]}})


class Drawing(unittest.TestCase):
    def test_pads_that_cannot_be_rounded_say_why(self):
        board = FakeKiCad(
            pad("ok"), pad("oval", shape=OVAL), pad("cut", shape=PadStackShape.PSS_CHAMFEREDRECT),
            pad("hole", kind=PadType.PT_NPTH), pad("stacked", stack=PadStackType.PST_FRONT_INNER_BACK))
        pads = PadRoundingManager(lambda: board).read_drawing()["pads"]
        self.assertEqual({p["id"]: p["obstacle"] for p in pads},
                         {"ok": "", "oval": "round", "cut": "shape", "hole": "hole", "stacked": "layers"})

    def test_the_offset_turns_with_the_pad(self):
        item = pad("a")
        item.position.x_nm = 10 * MM
        item.pad_stack.angle.value_degrees = 90
        item.pad_stack.copper_layers[0].offset.x_nm = MM
        drawn = draw_pad(item)
        self.assertAlmostEqual(drawn["x"], 10)
        self.assertAlmostEqual(drawn["y"], -1)


if __name__ == "__main__":
    unittest.main()
