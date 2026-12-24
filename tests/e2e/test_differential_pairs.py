"""Differential Pairs against a real KiCad, checked with the kicad-cli DRC."""
from unittest import mock

from kipy.board_types import BoardLayer

from host.errors import UserError
from host.session import Host
from pcb.custom_rules import CustomRules
from tools.differential_pairs.tool import DifferentialPairsTool

from .isolated_kicad import KiCadTestCase, drc, undo

CLASS = {"width": None, "gap": None, "layer": None}


def go_on(*_, **__) -> bool:
    return True


class DifferentialPairs(KiCadTestCase):
    SCRIPT = "differential"
    BOARD = "pairs"

    def setUp(self):
        self.tool = DifferentialPairsTool(Host(connect=lambda **_: self.kicad))
        self.board = self.kicad.get_board()

    def select(self, pads=(), tracks=()):
        """Pads as (net, x), because each net has one at each side."""
        self.board.clear_selection()
        chosen = [p for p in self.board.get_pads() if (p.net.name, round(p.position.x / 1e6)) in pads]
        chosen += [t for t in self.board.get_tracks() if t.net.name in tracks and round(t.end.x / 1e6) == 111]
        self.board.add_to_selection(chosen)
        self.assertEqual(len(self.tool.selection()), len(chosen))
        return len(chosen)

    def preview(self, reload=True, ends=None, **values):
        first = self.tool.preview({**CLASS, **values}, ends, reload, [], [], go_on)
        if not first["picked"]:
            return first
        return {**self.tool.preview({**CLASS, **values}, first["picked"], False, [], [], go_on), "board": first["board"]}

    def place(self, preview):
        before, violations = len(self.board.get_tracks()), drc(self.board, "before")
        placed = self.use(preview)
        self.assertEqual(placed["refill_error"], "")
        self.assertEqual(len(self.board.get_tracks()), before + placed["tracks"])
        self.assertEqual(self.new_violations(violations), {})
        return placed

    def use(self, preview):
        """The suggested route goes to the board like anything drawn."""
        pair = preview["pair"]
        leg = {"layer": pair["layer"], "width": pair["width"], "options": [preview["ways"][0]["paths"]]}
        return self.tool.draw([{"nets": pair["nets"], "legs": [leg]}], [], False, "all", go_on)

    def new_violations(self, before):
        return drc(self.board, "after") - before

    def undo(self, times):
        for _ in range(times):
            undo(self.kicad)

    def test_1_a_pair_from_wide_pads_goes_around_what_forbids_tracks(self):
        self.select([("CAN_N", 105), ("CAN_P", 105), ("CAN_N", 125), ("CAN_P", 125)])
        preview = self.preview()
        self.assertEqual((preview["hint"], preview["problem"]), ("", ""))
        self.assertEqual(preview["pair"]["nets"], ("CAN_N", "CAN_P"))
        self.assertEqual((preview["pair"]["netClasses"], preview["pair"]["width"], preview["pair"]["gap"]), (["Default"], 0.2, 0.2))
        self.assertGreater(preview["ways"][0]["coupled"], 10)
        self.assertIsNotNone(preview["board"])
        self.assertIsNone(self.preview(reload=False)["board"])
        before = len(self.board.get_tracks())
        self.place(preview)
        self.assertIn(self.preview()["section"], [one["id"] for one in self.sections()[0]["sections"] if one["nets"] == ("CAN_N", "CAN_P")])
        self.undo(2)
        self.assertEqual(len(self.board.get_tracks()), before)
        self.assertEqual(self.preview()["hint"], "")

    def test_2_a_pair_left_half_way_is_finished_from_its_tips(self):
        self.assertEqual(self.select([("USB_DN", 125), ("USB_DP", 125)], ["USB_DN", "USB_DP"]), 4)
        preview = self.preview()
        self.assertEqual((preview["hint"], preview["problem"]), ("", ""))
        self.assertEqual(preview["pair"]["netClasses"], ["USB", "Default"])
        self.assertAlmostEqual(preview["pair"]["width"], 0.25)
        self.assertEqual({round(path[i][0]) for path in preview["ways"][0]["paths"] for i in (0, -1)}, {111, 125})
        self.place(preview)
        self.assertTrue(self.preview()["section"])
        self.undo(2)

    def test_3_the_other_side_of_the_board_can_be_chosen(self):
        self.select([("ETH-", 105), ("ETH+", 105), ("ETH-", 125), ("ETH+", 125)])
        self.assertEqual([layer["name"] for layer in self.preview()["pair"]["layers"]], ["F.Cu", "B.Cu"])
        preview = self.preview(layer=BoardLayer.BL_B_Cu, width=0.3, gap=0.25)
        self.assertEqual(preview["pair"]["width"], 0.3)
        self.place(preview)
        self.assertEqual({t.layer for t in self.board.get_tracks() if t.net.name == "ETH-"}, {BoardLayer.BL_B_Cu})
        self.undo(2)

    def test_4_a_whole_component_counts_as_its_pads(self):
        self.board.clear_selection()
        parts = {f.reference_field.text.value: f for f in self.board.get_footprints()}
        self.board.add_to_selection([parts["J1"], parts["U1"]])
        preview = self.preview()
        self.assertEqual((preview["hint"], preview["pair"]["nets"]), ("", ("CAN_N", "CAN_P")))

    def test_5_values_that_break_the_rules_are_explained(self):
        self.select([("ETH-", 105), ("ETH+", 105), ("ETH-", 125), ("ETH+", 125)])
        self.assertIn("at least 0.15 mm, the minimum", self.preview(width=0.1)["problem"])
        self.assertIn("at least 0.15 mm, the clearance", self.preview(gap=0.1)["problem"])

    def test_6_a_pair_of_the_list_is_routed_through_a_point(self):
        self.board.clear_selection()
        pairs = {pair["nets"][0]: pair for pair in self.preview()["board"]["pairs"]}
        self.assertEqual({net: len(pair["missing"]) for net, pair in pairs.items()}, {"CAN_N": 1, "USB_DN": 1, "ETH-": 1})
        places = pairs["ETH-"]["places"]
        self.assertEqual({place["label"] for place in places}, {"J3", "J4"})
        link, = pairs["ETH-"]["missing"]
        preview = self.preview(ends=[key for i in link for key in places[i]["keys"]], through=[[115, 145]])
        self.assertEqual((preview["hint"], preview["problem"]), ("", ""))
        self.assertLess(max(abs(a - b) for a, b in zip(preview["through"][0], (115, 145))), 0.2)
        self.assertGreater(max(y for path in preview["ways"][0]["paths"] for _, y in path), 144.8)
        self.place(preview)
        self.undo(2)

    def test_8_the_custom_rule_of_the_holes_is_what_keeps_it_away(self):
        self.select([("CAN_N", 105), ("CAN_P", 105), ("CAN_N", 125), ("CAN_P", 125)])
        with mock.patch("tools.differential_pairs.manager.read_custom_rules", lambda *_: CustomRules()):
            preview, violations = self.preview(), drc(self.board, "before")
            self.use(preview)
        self.assertIn("hole_clearance", self.new_violations(violations))
        self.undo(2)

    def eth(self):
        self.board.clear_selection()
        return next(pair for pair in self.preview()["board"]["pairs"] if pair["nets"][0] == "ETH-")

    def test_9_a_pair_drawn_by_hand_is_measured_and_placed_as_it_is(self):
        pair = self.eth()
        rules = pair["rules"]
        self.assertEqual((rules["width"], rules["gap"], rules["via"], rules["drill"], rules["via_gap"]), (0.2, 0.2, 0.6, 0.3, 0.25))

        def drawn(*closes):
            """Each option closes this far from the pads."""
            options = [[[[105, 140 + s * 1.27], [105 + x, 140 + s * 1.27], [106.07 + x, 140 + s * 0.2], [123.93 - x, 140 + s * 0.2],
                         [125 - x, 140 + s * 1.27], [125, 140 + s * 1.27]] for s in (-1, 1)] for x in closes]
            return [{"nets": pair["nets"], "legs": [{"layer": BoardLayer.BL_F_Cu, "width": 0.2, "options": options}]}]

        close, = self.tool.check(drawn(0.2), [])
        self.assertIn("the hole of pad 2 of J3", [clash["what"] for clash in close["clashes"]])
        self.assertTrue(close["clashes"][0]["parts"])
        with self.assertRaisesRegex(UserError, "too close"):
            self.tool.draw(drawn(0.2), [], False, "all", go_on)
        both, = self.tool.check(drawn(0.2, 2), [])
        self.assertEqual((both["picks"], both["clashes"]), ([1], []))

        violations = drc(self.board, "before")
        self.assertEqual(self.tool.draw(drawn(2), [], False, "all", go_on)["tracks"], 10)
        self.assertEqual(self.new_violations(violations), {})
        self.undo(2)
        # Nobody saw this board in red yet.
        with self.assertRaisesRegex(UserError, "too close"):
            self.tool.draw(drawn(0.2), [], True, "all", go_on)
        self.preview(ends=[])
        self.assertEqual(self.tool.draw(drawn(0.2), [], True, "all", go_on)["tracks"], 10)
        self.assertIn("hole_clearance", self.new_violations(violations))
        self.undo(2)

    def test_a_several_pairs_with_vias_are_placed_in_one_step(self):
        pair = self.eth()
        self.assertEqual(self.preview()["board"]["ground"], "GND")
        # Down to the back with vias 0.85 mm apart, and back to the front.
        def legs(s):
            return ([[105, 140 + s * 1.27], [107, 140 + s * 1.27], [107.845, 140 + s * 0.425], [110, 140 + s * 0.425]],
                    [[110, 140 + s * 0.425], [120, 140 + s * 0.425]],
                    [[120, 140 + s * 0.425], [122.155, 140 + s * 0.425], [123, 140 + s * 1.27], [125, 140 + s * 1.27]])

        layers = BoardLayer.BL_F_Cu, BoardLayer.BL_B_Cu, BoardLayer.BL_F_Cu
        eth = {"nets": pair["nets"], "diameter": 0.6, "drill": 0.3, "ground": "GND",
               "legs": [{"layer": layer, "width": 0.2, "options": [[legs(-1)[i], legs(1)[i]]]} for i, layer in enumerate(layers)],
               "vias": [[[x, 139.575], [x, 140.425]] for x in (110, 120)]}
        usb = {"nets": ["USB_DN", "USB_DP"], "legs": [{"layer": BoardLayer.BL_F_Cu, "width": 0.25, "options": [
            [[[111, 125 + s], [111.5, 125 + s * 0.5], [125, 125 + s * 0.5]] for s in (-1, 1)]]}]}
        measured = self.tool.check([eth, usb], [])
        self.assertEqual([one["clashes"] for one in measured], [[], []])
        self.assertEqual((len(measured[0]["grounds"]), measured[0]["without_ground"]), (4, 0))

        violations, before = drc(self.board, "before"), (len(self.board.get_tracks()), len(self.board.get_vias()))
        placed = self.tool.draw([eth, usb], [], False, "all", go_on)
        self.assertEqual((placed["pairs"], placed["tracks"], placed["vias"], placed["refill_error"]), (2, 18, 8, ""))
        self.assertEqual(sum(via.net.name == "GND" for via in self.board.get_vias()), 4)
        self.assertEqual(self.new_violations(violations), {})
        self.undo(2)
        self.assertEqual((len(self.board.get_tracks()), len(self.board.get_vias())), before)

    def sections(self, removed=()):
        self.board.clear_selection()
        board = self.tool.preview(CLASS, None, True, [], list(removed), go_on)["board"]
        return board, {section["nets"][0]: section for section in board["sections"]}

    def test_c_a_routed_pair_is_changed_and_deleted_in_one_step(self):
        board, routed = self.sections()
        self.assertEqual({net: (one["reason"], bool(one["tip"])) for net, one in routed.items()}, {"USB_DN": ("", True)})
        self.assertEqual(board["drawing"]["tracks"], [])
        usb, eth = routed["USB_DN"], self.eth()
        leg = {"layer": BoardLayer.BL_F_Cu, "width": 0.2, "options": [[
            [[105, 140 + s * 1.27], [107, 140 + s * 1.27], [108.07, 140 + s * 0.2], [121.93, 140 + s * 0.2], [123, 140 + s * 1.27], [125, 140 + s * 1.27]] for s in (-1, 1)]]}
        drawn = {"nets": eth["nets"], "legs": [leg], "is_joined": True}
        violations, before = drc(self.board, "before"), len(self.board.get_tracks())
        self.tool.draw([drawn], [], False, "all", go_on)

        _, routed = self.sections()
        first = routed["ETH-"]
        route, = first["route"]["legs"]
        self.assertEqual((set(first["label"].split(" to ")), first["reason"], route["gap"], route["corners"]), ({"J3", "J4"}, "", 0.2, []))
        track = next(t for t in self.board.get_tracks() if t.net.name == "ETH-")
        self.board.add_to_selection([track])
        self.assertEqual(self.tool.preview(CLASS, None, False, [], [], go_on)["section"], first["id"])

        # Without it, the pads are free again, and what is drawn there is not in its own way.
        self.assertEqual([len(pair["missing"]) for pair in self.tool.pairs([first["id"]]) if pair["nets"][0] == "ETH-"], [1])
        wide = {**drawn, "legs": [{**leg, "width": 0.25}]}
        self.assertEqual(self.tool.check([wide], [first["id"]])[0]["clashes"], [])
        result = self.tool.draw([wide], [first["id"], usb["id"]], False, "all", go_on)
        self.assertEqual((result["tracks"], result["deleted"]), (10, 14))
        left = [(t.net.name, t.layer, t.width) for t in self.board.get_tracks()]
        self.assertEqual(set(left), {("ETH-", BoardLayer.BL_F_Cu, 250_000), ("ETH+", BoardLayer.BL_F_Cu, 250_000)})
        self.assertEqual(self.new_violations(violations), {})
        self.undo(2)
        self.assertEqual(len(self.board.get_tracks()), before + 10)

        # Something changed in KiCad: nothing is deleted.
        self.sections()
        track = next(t for t in self.board.get_tracks() if t.net.name == "ETH-")
        track.width = 250_000
        self.board.update_items([track])
        with self.assertRaisesRegex(UserError, "different in KiCad"):
            self.tool.draw([wide], [first["id"]], True, "all", go_on)
        self.assertEqual(len(self.board.get_tracks()), before + 10)

        # Only to delete, also what is locked.
        track.locked = True
        self.board.update_items([track])
        _, routed = self.sections()
        self.assertTrue(routed["ETH-"]["locked"] and routed["ETH-"]["route"]["is_uneven"])
        self.assertEqual(self.tool.draw([], [routed["ETH-"]["id"]], False, "all", go_on)["deleted"], 10)
        self.assertEqual(len(self.board.get_tracks()), before)

    def test_b_what_is_drawn_waits_in_the_project(self):
        self.assertIsNone(self.tool.saved())
        self.tool.save({"traces": [{"id": 1}], "sizes": {}})
        self.assertEqual(self.tool.saved(), {"traces": [{"id": 1}], "sizes": {}})
        self.tool.save(None)
        self.assertIsNone(self.tool.saved())

    def test_7_one_pad_chooses_its_pair(self):
        self.select([("CAN_N", 105)])
        self.assertEqual(self.preview()["pair"]["nets"], ("CAN_N", "CAN_P"))
