"""The custom rules of the board, without KiCad."""
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

from pcb.custom_rules import Item, parse_rules, read_custom_rules
from pcb.geometry import mm_to_nm

HOLE = ("hole_clearance",)
PAD = Item({"Type": ("Pad",), "Pad_Type": ("Through-hole",), "NetName": ("GND",), "NetClass": ("Default",)})
VIA = Item({"Type": ("Via",), "Pad_Type": ("",), "NetName": ("GND",), "NetClass": ("Default",)})
TRACK = Item({"Type": ("Track",), "Pad_Type": ("",), "NetName": ("/CAN/CAN_N",), "NetClass": ("120R", "Default"), "Layer": ("F.Cu",)})


def rule(condition="", minimum="0.28mm", extra=""):
    text = f'(condition "{condition}")' if condition else ""
    return f'(rule "a (name" {extra} {text} (constraint hole_clearance (min {minimum})))'


def minimum(text, item=PAD, layer="F.Cu"):
    found = parse_rules(text, HOLE).minimum("hole_clearance", item, TRACK, layer)
    return None if found is None else round(found / 1e6, 4)


class CustomRules(unittest.TestCase):
    def test_a_rule_applies_by_the_type_of_the_pad(self):
        text = "(version 1)\n# A comment (\n" + rule("A.Type == 'Pad' && A.Pad_Type == 'Through-hole'")
        self.assertEqual(minimum(text), 0.28)
        self.assertIsNone(minimum(text, VIA))

    def test_conditions(self):
        for condition, applies in (
            ("", True), ("B.Type == 'Pad'", True), ("A.NetClass == '120*' && B.Type == 'Pad'", True), ("A.NetClass == '90R'", False),
            ("A.NetName == '/can/*'", True), ("!(A.Type == 'Pad' || B.Type == 'Pad')", False), ("A.Type == 'Zone' || B.Type == 'Track'", True),
            ("A.Type == 'Via' && A.insideArea('x')", False), ("A.Type != 'Via' && B.Type != 'Via'", True),
        ):
            with self.subTest(condition):
                self.assertEqual(minimum(rule(condition)), 0.28 if applies else None)

    def test_what_cannot_be_known_counts_as_if_it_applied(self):
        for condition in ("A.insideArea('x')", "A.Width > 0.2mm", "A.Type ==", "((", "A.Type == 'Pad' && B.inDiffPair('*')"):
            with self.subTest(condition):
                self.assertEqual(minimum(rule(condition)), 0.28)
        self.assertEqual(minimum(rule(minimum="0.5mm") + rule("A.insideArea('x')")), 0.5)

    def test_the_last_rule_wins(self):
        self.assertEqual(minimum(rule(minimum="0.5mm") + rule(minimum="0.3mm")), 0.3)
        self.assertEqual(minimum(rule(minimum="0.5mm") + rule("A.Type == 'Zone'", "0.3mm")), 0.5)
        self.assertEqual(minimum(rule(minimum="0.5mm", extra="(severity ignore)")), 0)

    def test_layers_and_units(self):
        self.assertEqual(minimum(rule(extra="(layer outer)")), 0.28)
        self.assertIsNone(minimum(rule(extra="(layer inner)")))
        self.assertIsNone(minimum(rule(extra='(layer "B.Cu")')))
        self.assertEqual(minimum(rule(minimum="10mil")), 0.254)

    def test_other_constraints_are_left_out_and_a_broken_file_is_reported(self):
        self.assertEqual(parse_rules('(rule "x" (constraint clearance (min 1 mm)))', HOLE).rules, [])
        with tempfile.TemporaryDirectory() as folder:
            board = SimpleNamespace(get_project=lambda: SimpleNamespace(path=folder, name="a"))
            self.assertEqual(read_custom_rules(board, HOLE).rules, [])
            Path(folder, "a.kicad_dru").write_text(rule(), encoding="utf-8")
            self.assertEqual(read_custom_rules(board, HOLE).rules[0].minimums, {"hole_clearance": mm_to_nm(0.28)})
            Path(folder, "a.kicad_dru").write_text('(rule "x"', encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "custom rules"):
                read_custom_rules(board, HOLE)


if __name__ == "__main__":
    unittest.main()
