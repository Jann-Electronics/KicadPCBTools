"""Drawing composition, saved data and templates, without KiCad."""
import copy
import json
import os
import tempfile
import unittest
from types import SimpleNamespace

import shapely
from kipy.proto.board.board_types_pb2 import BoardGraphicShape, BoardLayer, Field
from shapely.geometry import box

from host.errors import UserError
from host.session import Settings
from tools.label_editor import label
from tools.label_editor.artwork import compose
from tools.label_editor.design import FILENAME, check_items, read_templates, write_templates
from tools.label_editor.tool import LabelEditorTool

SQUARE = [[0, 0], [10, 0], [10, 4], [0, 4]]
CORNER = {"shape": "cut", "size": 0.8, "angle": 45}
RECT = {"id": "a", "kind": "rect", "x": 5, "y": 2, "width": 10, "height": 4, "corners": [CORNER] * 4,
        "fill": "solid", "stroke": 0.15, "fit": None}
TEXT = {"id": "b", "kind": "text", "x": 5, "y": 2, "text": "${REFERENCE} ~{Ω}", "font": "", "size": 1.5, "bold": True,
        "angle": 0, "look": "cut", "margin": 0.25}


def step(kind, add=True, **values):
    return {"kind": kind, "add": add, **values}


def total(art):
    return sum(p.area for p in art)


class Artwork(unittest.TestCase):
    def test_a_cut_only_removes_what_was_drawn_before(self):
        area, hole = step("area", points=SQUARE), step("area", False, points=[[1, 1], [3, 1], [3, 3], [1, 3]])
        self.assertAlmostEqual(total(compose([area, hole], [])), 36)
        self.assertAlmostEqual(total(compose([hole, area], [])), 40)

    def test_letters_are_cut_where_the_text_is(self):
        letters = box(-1, -0.5, 1, 0.5)
        art = compose([step("area", points=SQUARE), step("text", False, x=3, y=2, angle=90)], [letters])
        self.assertEqual([tuple(shapely.Polygon(r).bounds) for r in art[0].interiors], [(2.5, 1, 3.5, 3)])

    def test_positive_angles_turn_counterclockwise_on_screen(self):
        # A mark to the right of the origin moves up, which is negative Y.
        art = compose([step("text", x=0, y=0, angle=90)], [box(2, -0.1, 3, 0.1)])
        self.assertEqual([round(v, 6) for v in art[0].bounds], [-0.1, -3, 0.1, -2])

    def test_border_and_hatch_stay_inside_the_shape(self):
        border = compose([step("border", points=SQUARE, width=0.2)], [])
        hatch = compose([step("hatch", points=SQUARE, width=0.2)], [])
        for art in (border, hatch):
            self.assertEqual([round(float(v), 6) for v in shapely.total_bounds(art)], [0, 0, 10, 4])
        self.assertAlmostEqual(total(border), 40 - 9.6 * 3.6)
        # One line width out of every three, plus the border.
        self.assertAlmostEqual(total(hatch), total(border) + 9.6 * 3.6 / 3, delta=1)

    def test_a_shape_that_crosses_itself_does_not_fail(self):
        art = compose([step("area", points=[[0, 0], [4, 4], [4, 0], [0, 4]])], [])
        self.assertAlmostEqual(total(art), 8)


class Grid(unittest.TestCase):
    def test_the_grid_is_remembered(self):
        with tempfile.TemporaryDirectory() as folder:
            host = SimpleNamespace(get_board=None, kicad=SimpleNamespace(get_plugin_settings_path=lambda _id: folder))
            host.settings = Settings(host)
            LabelEditorTool(host).set_grid(1, [0.2, 3])
            saved = Settings(host)
            self.assertEqual((saved["labelGrid"], saved["labelGrids"]), (1, [0.2, 3]))


class Label(unittest.TestCase):
    ART = [box(0, 0, 4, 2).difference(box(1, 0.5, 2, 1.5))]

    def outline(self, footprint):
        for item in footprint.definition.items:
            drawing = BoardGraphicShape()
            if item.Unpack(drawing):
                nodes = drawing.shape.polygon.polygons[0].outline.nodes
                return drawing.layer, sorted({(n.point.x_nm / 1e6, n.point.y_nm / 1e6) for n in nodes})

    def test_front(self):
        footprint = label.build(self.ART, [RECT, TEXT], [10, 20], False)
        self.assertEqual(self.outline(footprint), (BoardLayer.BL_F_SilkS, [(10, 20), (10, 22), (14, 20), (14, 22)]))
        self.assertEqual(label.read(footprint), {
            "items": [RECT, TEXT], "anchor": [2, 1], "back": False, "angle": 0, "x": 12, "y": 21})

    def test_back_is_mirrored_and_reads_straight(self):
        footprint = label.build(self.ART, [RECT], [-10, 20], True)
        self.assertEqual(self.outline(footprint), (BoardLayer.BL_B_SilkS, [(6, 20), (6, 22), (10, 20), (10, 22)]))
        read = label.read(footprint)
        self.assertEqual((read["back"], read["angle"], read["x"], read["y"]), (True, 0, -8, 21))

    def test_it_stays_out_of_the_bom_and_of_the_schematic(self):
        attributes = label.build(self.ART, [RECT], [0, 0], False).attributes
        self.assertTrue(attributes.exclude_from_bill_of_materials and attributes.exclude_from_position_files
                        and attributes.not_in_schematic)

    def test_damaged_data_makes_it_a_common_footprint(self):
        footprint = label.build(self.ART, [RECT], [0, 0], False)
        for text in ("", "[]", '{"version": 1}', '{"version": 9, "anchor": [0, 0], "items": []}'):
            field = Field(name=label.FIELD)
            field.text.text.text = text
            footprint.definition.items[0].Pack(field)
            self.assertIsNone(label.read(footprint), text)


class Design(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = folder.name

    def test_templates_are_kept_in_the_project(self):
        self.assertEqual(read_templates(self.folder), [])
        templates = [{"id": "t", "name": "Bornera 2 pines", "items": [{**RECT, "group": "g", "turned": 30.0}, {**TEXT, "group": "g"}, {**TEXT, "id": "c"}]}]
        write_templates(self.folder, templates)
        self.assertEqual(read_templates(self.folder), templates)
        self.assertEqual(os.listdir(self.folder), [FILENAME])

    def test_a_damaged_file_is_reported_and_kept(self):
        path = os.path.join(self.folder, FILENAME)
        for content in ("{", '{"version": 2, "templates": []}', json.dumps({"version": 1, "templates": [{"id": "t"}]})):
            with open(path, "w") as file:
                file.write(content)
            with self.assertRaises(UserError):
                read_templates(self.folder)

    def test_wrong_values_are_rejected(self):
        for change in ({"kind": "star"}, {"fill": "red"}, {"width": None}, {"width": float("nan")}, {"corners": []},
                       {"fit": {"text": 1}}, {"group": 1}, {"turned": "30"}):
            with self.assertRaises(ValueError, msg=change):
                check_items([{**copy.deepcopy(RECT), **change}])
        for points in ([[0, 0], [1, 1]], [[0, 0], [1, 1], [2]], [[0, 0], [1, 1], ["2", 0]]):
            with self.assertRaises(ValueError, msg=points):
                check_items([{"id": "p", "kind": "poly", "points": points, "corners": [CORNER] * 3,
                              "fill": "solid", "stroke": 0.15}])

    def test_a_missing_project_folder_is_reported(self):
        with self.assertRaises(UserError):
            write_templates(os.path.join(self.folder, "gone"), [])


if __name__ == "__main__":
    unittest.main()
