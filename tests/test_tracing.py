"""Imported drawings, without KiCad and without the browser that reads the file."""
import math
import os
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

from host import clipboard
from host.errors import UserError
from tools.label_editor.artwork import compose, has_fine_art
from tools.label_editor.design import check_items
from tools.label_editor.tool import LabelEditorTool
from tools.label_editor.tracing import MANY_POINTS, fill_rings, merge, trace


def square(x, y, size, clockwise=True):
    points = [[x, y], [x + size, y], [x + size, y + size], [x, y + size]]
    return points if clockwise else points[::-1]


def shape(*rings, fill=True, evenodd=False, line=None, clips=(), closed=True):
    paths = [{"points": r, "closed": closed} for r in rings]
    return {"paths": paths, "evenodd": evenodd, "fill": fill, "line": line, "clips": list(clips)}


def printed(shapes):
    """Area in the units of the file, and the size."""
    found = trace(shapes)
    rings = [[[x * found["width"], y * found["height"]] for x, y in ring] for ring in found["rings"]]
    return round(fill_rings(rings, True).area, 1), round(found["width"], 2), round(found["height"], 2)


class Tracing(unittest.TestCase):
    def test_a_hole_depends_on_the_rule_and_on_the_direction(self):
        self.assertAlmostEqual(fill_rings([square(0, 0, 10), square(2, 2, 4)], evenodd=False).area, 100)
        self.assertAlmostEqual(fill_rings([square(0, 0, 10), square(2, 2, 4)], evenodd=True).area, 84)
        self.assertAlmostEqual(fill_rings([square(0, 0, 10), square(2, 2, 4, False)], evenodd=False).area, 84)

    def test_white_is_a_hole_only_in_what_is_behind_it(self):
        white = shape(square(2, 2, 4), fill=False)
        self.assertEqual(printed([shape(square(0, 0, 10)), white]), (84, 10, 10))
        self.assertEqual(printed([white, shape(square(0, 0, 10))]), (100, 10, 10))

    def test_a_white_drawing_is_printed(self):
        self.assertEqual(printed([shape(square(5, 5, 10), fill=False)]), (100, 10, 10))

    def test_lines_have_their_width_and_their_ends(self):
        line = {"ink": True, "width": 2, "cap": "butt", "join": "miter", "limit": 4}
        path = [[0, 0], [10, 0]]
        self.assertEqual(printed([shape(path, fill=None, line=line, closed=False)]), (20, 10, 2))
        self.assertEqual(printed([shape(path, fill=None, line={**line, "cap": "square"}, closed=False)]), (24, 12, 2))
        self.assertEqual(printed([shape(square(0, 0, 10), fill=None, line=line)]), (80, 12, 12))

    def test_what_is_outside_its_clip_is_not_printed(self):
        clip = [{"rings": [square(0, 0, 5)], "evenodd": False}]
        self.assertEqual(printed([shape(square(0, 0, 10), clips=[clip])]), (25, 5, 5))

    def test_with_nothing_to_print_it_says_so(self):
        for shapes in ([], [shape([[0, 0], [5, 5]])], [shape(square(0, 0, 5)), shape(square(0, 0, 5), fill=False)]):
            with self.assertRaises(UserError):
                trace(shapes)

    def test_a_drawing_with_too_many_points_is_simplified(self):
        ring = [[math.cos(n / 1e4 * math.tau), math.sin(n / 1e4 * math.tau)] for n in range(10000)]
        found = trace([shape(ring)])
        self.assertLess(sum(map(len, found["rings"])), 200)
        self.assertLess(MANY_POINTS, 10000)
        self.assertFalse(found["heavy"])

    def test_it_is_printed_with_its_holes(self):
        step = {"kind": "area", "add": True, "rings": [square(0, 0, 10), square(2, 2, 4)]}
        self.assertAlmostEqual(sum(p.area for p in compose([step], [])), 84)
        self.assertFalse(has_fine_art([step]))
        self.assertTrue(has_fine_art([{**step, "rings": [[[0, 0], [10, 0], [10, 0.1], [0, 0.1]]]}]))

    def test_its_data_is_checked(self):
        item = {"id": "a", "kind": "art", "name": "logo", "x": 0, "y": 0, "width": 2, "height": 1, "fill": "solid",
                "stroke": 0.15, "rings": [square(-0.5, -0.5, 1)]}
        self.assertEqual(check_items([item]), [item])
        for rings in ([], [[[0, 0], [1, 1]]], [[[0, 0], [1, 1], ["a", 0]]]):
            with self.assertRaises(ValueError):
                check_items([{**item, "rings": rings}])


class Merging(unittest.TestCase):
    def merged(self, *pieces):
        found = merge([[{"rings": [square(*box)], "width": None, "add": add} for add, *box in piece] for piece in pieces])
        rings = [[[x * found["width"], y * found["height"]] for x, y in ring] for ring in found["rings"]]
        return round(fill_rings(rings, True).area, 2), len(rings), found["x"], found["y"]

    def test_shapes_become_one_outline(self):
        self.assertEqual(self.merged([(True, 0, 0, 4)], [(True, 2, 2, 4)]), (28, 1, 3, 3))
        # Side by side also counts.
        self.assertEqual(self.merged([(True, 0, 0, 4)], [(True, 4, 0, 4)]), (32, 1, 4, 2))

    def test_lines_are_merged_as_they_are_printed(self):
        line = lambda *points: [{"rings": [list(points)], "width": 1, "add": True}]
        found = merge([line([0, 0], [10, 0]), line([0, 0], [5, 5], [10, 0])])
        # The outside and the triangle inside.
        self.assertEqual(len(found["rings"]), 2)
        self.assertAlmostEqual(found["width"], 11, 2)
        with self.assertRaises(UserError):
            merge([line([0, 0], [10, 0]), line([0, 2], [10, 2])])

    def test_a_cut_is_a_hole_only_in_its_piece(self):
        self.assertEqual(self.merged([(True, 0, 0, 4), (False, 1, 1, 2)]), (12, 2, 2, 2))
        self.assertEqual(self.merged([(True, 0, 0, 4), (False, 1, 1, 2)], [(True, 1, 1, 1)]), (13, 2, 2, 2))

    def test_what_does_not_touch_is_not_merged(self):
        for pieces in ([[(True, 0, 0, 4)], [(True, 5, 0, 4)]], [[(True, 0, 0, 4), (False, 0, 0, 4)]]):
            with self.assertRaises(UserError):
                self.merged(*pieces)


class Pasting(unittest.TestCase):
    def setUp(self):
        self.tool = LabelEditorTool(SimpleNamespace(get_board=None))
        self.copied = {"change_count": 1, "read_files": [], "read_format": b"", "read_text": ""}
        for name in self.copied:
            patch = mock.patch.object(clipboard, name, lambda *_args, name=name: self.copied[name])
            patch.start()
            self.addCleanup(patch.stop)

    def content(self):
        found = self.tool.copied_svg()
        return found and found["content"]

    def test_code_and_drawings_are_pasted_and_other_texts_are_not(self):
        for text in ("<svg/>", " <?xml version='1.0'?>\n<!-- a -->\n<svg></svg>"):
            self.copied["read_text"] = text
            self.assertEqual(self.content(), text)
        for text in ("", "hello", "the <svg> tag", "<p><svg/></p>"):
            self.copied["read_text"] = text
            self.assertIsNone(self.content())
        self.copied["read_format"] = b"<svg>1</svg>\0"
        self.assertEqual(self.content(), "<svg>1</svg>")

    def test_a_copied_file_is_read(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "logo.SVG")
            with open(path, "w", encoding="utf-8") as file:
                file.write("<svg/>")
            self.copied["read_files"] = [os.path.join(folder, "a.png"), path]
            self.assertEqual(self.tool.copied_svg(), {"name": "logo", "content": "<svg/>"})

    def test_what_was_copied_in_the_editor_later_goes_first(self):
        self.copied["read_text"] = "<svg/>"
        self.tool.note_copy()
        self.assertIsNone(self.content())
        self.copied["change_count"] = 2
        self.assertEqual(self.content(), "<svg/>")


class Opening(unittest.TestCase):
    def open(self, path):
        board = SimpleNamespace(get_project=lambda: SimpleNamespace(path=""))
        dialogs = SimpleNamespace(open_file=lambda _start, _kind: path)
        return LabelEditorTool(SimpleNamespace(get_board=lambda: board, dialogs=dialogs)).open_svg()

    def test_the_file_is_read_with_its_name(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "My logo.svg")
            for encoding in ("utf-8", "utf-8-sig", "utf-16"):
                with open(path, "w", encoding=encoding) as file:
                    file.write("<svg>ñ</svg>")
                self.assertEqual(self.open(path), {"name": "My logo", "content": "<svg>ñ</svg>"})
            with self.assertRaises(UserError):
                self.open(path + ".gone")
        self.assertIsNone(self.open(""))


if __name__ == "__main__":
    unittest.main()
