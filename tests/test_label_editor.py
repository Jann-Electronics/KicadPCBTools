"""Drawing composition, saved data and templates, without KiCad."""
import copy
import json
import math
import os
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

import shapely
from kipy.proto.board.board_types_pb2 import BoardGraphicShape, BoardLayer, BoardText, Field, FootprintInstance, Pad, Via
from kipy.proto.common.types import GraphicFillType
from shapely.affinity import rotate
from shapely.geometry import LineString, box

from host.errors import UserError
from host.session import Settings
from tools.label_editor import collisions, exposed, label
from tools.label_editor.artwork import compose
from host.project_file import FILENAME, OLD_FILES
from tools.label_editor.design import NO_CUT, check_cut, check_draft, check_items, read_templates, write_templates
from tools.label_editor.manager import _join, _silk_of
from tools.label_editor.tool import LabelEditorTool

SQUARE = [[0, 0], [10, 0], [10, 4], [0, 4]]
CORNER = {"shape": "cut", "size": 0.8, "angle": 45}
RECT = {"id": "a", "kind": "rect", "x": 5, "y": 2, "width": 10, "height": 4, "corners": [CORNER] * 4,
        "fill": "solid", "stroke": 0.15, "fit": None}
TEXT = {"id": "b", "kind": "text", "x": 5, "y": 2, "text": "${REFERENCE} ~{Ω}", "font": "", "size": 1.5, "bold": True,
        "angle": 0, "look": "cut", "margin": 0.25}

CUT = {"pads": True, "silk": False, "loose": False, "drawings": False, "edge": False, "clearance": 0.3}


HATCH = {"angle": 45, "gap": 0.4, "crossed": False, "outline": True}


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
        hatch = compose([step("hatch", points=SQUARE, width=0.2, **HATCH)], [])
        for art in (border, hatch):
            self.assertEqual([round(float(v), 6) for v in shapely.total_bounds(art)], [0, 0, 10, 4])
        self.assertAlmostEqual(total(border), 40 - 9.6 * 3.6)
        # One line width out of every three, plus the border.
        self.assertAlmostEqual(total(hatch), total(border) + 9.6 * 3.6 / 3, delta=1)

    def test_the_lines_of_a_hatch_go_where_they_are_asked(self):
        def hatch(**values):
            return compose([step("hatch", points=SQUARE, width=0.2, **{**HATCH, "outline": False, "gap": 0.8, **values})], [])
        level = hatch(angle=0)
        self.assertEqual([round(v, 6) for v in level[1].bounds], [0, 0.9, 10, 1.1])
        self.assertEqual([round(v, 6) for v in hatch(angle=90)[1].bounds], [0.9, 0, 1.1, 4])
        # On screen it goes up to the right.
        x, y = max(shapely.union_all(hatch(angle=30)).geoms, key=lambda p: p.area).exterior.coords.xy
        self.assertLess(y[list(x).index(max(x))], y[list(x).index(min(x))])
        crossed = hatch(angle=0, crossed=True)
        self.assertAlmostEqual(shapely.union_all(crossed).area, 40 - 0.8 * 0.8 * 40)
        hole = step("area", False, points=[[1, 1], [9, 1], [9, 3], [1, 3]])
        lines = step("hatch", points=SQUARE, width=0.2, **{**HATCH, "crossed": True})
        self.assertAlmostEqual(shapely.union_all(compose([lines, hole], [])).intersection(box(1, 1, 9, 3)).area, 0)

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


def line(x0, x1, y, layer=BoardLayer.BL_F_SilkS):
    drawing = BoardGraphicShape(layer=layer)
    segment = drawing.shape.segment
    segment.start.x_nm, segment.end.x_nm = int(x0 * 1e6), int(x1 * 1e6)
    segment.start.y_nm = segment.end.y_nm = int(y * 1e6)
    drawing.shape.attributes.stroke.width.value_nm = 200_000
    return drawing, [drawing.shape]


class Collisions(unittest.TestCase):
    """A board from 0 to 50 by 30 mm, with a pad of J1 from 10 to 12 on X and Y."""

    def setUp(self):
        j1 = FootprintInstance()
        j1.id.value = "j1"
        j1.reference_field.text.text.text = "J1"
        pad = Pad()
        pad.id.value = "pad"
        pad.pad_stack.layers.append(BoardLayer.BL_F_Mask)
        j1.definition.items.add().Pack(pad)
        self.made = label.build([box(0, 0, 4, 2)], [RECT], [30, 10], False)
        self.made.id.value = "made"
        self.edges = [LineString([(0, 0), (50e6, 0), (50e6, 30e6), (0, 30e6), (0, 0)])]
        self.footprints = [j1, self.made]
        self.silk = [[line(9, 13, 14), line(9, 13, 20, BoardLayer.BL_B_SilkS)], [line(30, 34, 11)]]
        self.loose = [line(20, 24, 25)]

    def check(self, *corners, back=False, own=()):
        obstacles = collisions.Obstacles(self.footprints, self.silk, self.loose, self.edges, self.openings())
        x0, y0, x1, y1 = corners
        return obstacles.check([box(0, 0, x1 - x0, y1 - y0)], [x0, y0], back, own)

    def openings(self):
        copper = {"pad": box(10e6, 10e6, 12e6, 12e6)}
        via = SimpleNamespace(proto=Via())
        via.proto.position.x_nm, via.proto.position.y_nm = 40_000_000, 5_000_000
        via.proto.pad_stack.layers.append(BoardLayer.BL_F_Mask)
        via.proto.pad_stack.copper_layers.add().size.x_nm = 1_000_000
        covered = SimpleNamespace(proto=Via())
        board = SimpleNamespace(get_vias=lambda: [via, covered], get_shapes=lambda: [], get_zones=lambda: [])
        with mock.patch.object(exposed, "pad_shapes", lambda _board, ids, _layer: copper if ids else {}):
            return {back: exposed.read_openings(board, self.footprints, back) for back in (False, True)}

    def test_it_is_cut_around_the_silkscreen_of_components_only(self):
        """Lines 0.2 mm wide: one of J1 from 9 to 13 at 14, and a loose one from 20 to 24 at 25."""
        obstacles = collisions.Obstacles(self.footprints, self.silk, self.loose, self.edges, self.openings())
        cut = {**NO_CUT, "silk": True, "clearance": 0.3}
        art, was_cut = obstacles.cut([box(0, 0, 1, 2)], [10.5, 13], False, cut)
        self.assertTrue(was_cut)
        self.assertAlmostEqual(total(art), 2 - 0.8, places=3)
        self.assertEqual(obstacles.check(art, [10.5, 13], False, [])["silk"], [])
        for origin in ([21, 24], [31, 10]):  # Loose silkscreen, and another label.
            self.assertFalse(obstacles.cut([box(0, 0, 1, 2)], origin, False, cut)[1])

    def test_a_fill_with_a_border_of_width_0_only_leaves_its_area(self):
        # The border sticks out of the fill, like the ones KiCad sends do by a hair.
        border, alone = line(20, 25, 5), line(20, 24, 7)
        for drawing, _ in (border, alone):
            drawing.shape.attributes.stroke.width.value_nm = 0
        fill = BoardGraphicShape(layer=BoardLayer.BL_F_SilkS)
        fill.shape.attributes.fill.fill_type = GraphicFillType.GFT_FILLED
        outline = fill.shape.polygon.polygons.add().outline
        outline.closed = True
        for x, y in ((20, 4), (24, 4), (24, 6), (20, 6)):
            point = outline.nodes.add().point
            point.x_nm, point.y_nm = x * 1_000_000, y * 1_000_000
        self.silk[0] += [(fill, [fill.shape, *border[1]]), alone]
        obstacles = collisions.Obstacles(self.footprints, self.silk, self.loose, self.edges, self.openings())
        drawn = exposed.draw(obstacles.component_silk(False))
        self.assertEqual([d["box"] for d in drawn[1:]], [[20, 4, 24, 6]])

    def test_it_is_cut_around_what_was_drawn_on_the_board(self):
        obstacles = collisions.Obstacles(self.footprints, self.silk, self.loose, self.edges, self.openings())
        cut = {**NO_CUT, "loose": True, "clearance": 0.3}
        art, was_cut = obstacles.cut([box(0, 0, 1, 2)], [21, 24], False, cut)
        self.assertTrue(was_cut)
        self.assertAlmostEqual(total(art), 2 - 0.8, places=3)
        self.assertFalse(obstacles.check(art, [21, 24], False, [])["loose"])
        for origin in ([10.5, 13], [31, 10]):  # A component, and another drawing.
            self.assertFalse(obstacles.cut([box(0, 0, 1, 2)], origin, False, cut)[1])

    def test_what_is_outside_the_board_is_not_printed(self):
        """A 4 mm square with half of it over the right edge, seen from each side."""
        obstacles = collisions.Obstacles(self.footprints, self.silk, self.loose, self.edges, self.openings())
        cut = {**NO_CUT, "edge": True, "clearance": 0.5}
        for origin, back in ([48, 20], False), ([-52, 20], True):
            art, was_cut = obstacles.cut([box(0, 0, 4, 4)], origin, back, cut)
            self.assertTrue(was_cut)
            self.assertAlmostEqual(total(art), 6)
            self.assertFalse(obstacles.check(art, origin, back, [])["outside"])
        self.assertEqual(obstacles.cut([box(0, 0, 4, 4)], [60, 20], False, cut), ([], True))
        self.assertFalse(obstacles.cut([box(0, 0, 4, 4)], [40, 20], False, cut)[1])
        opened = collisions.Obstacles(self.footprints, self.silk, self.loose, [LineString([(0, 0), (5e6, 0)])], self.openings())
        self.assertFalse(opened.cut([box(0, 0, 4, 4)], [60, 20], False, cut)[1])

    def test_a_via_without_solder_mask_is_exposed_copper(self):
        self.assertTrue(self.check(39, 4, 41, 6)["bare"])
        self.assertFalse(self.check(39, 4, 41, 6, back=True)["bare"])

    def test_it_is_cut_with_space_around_the_pad(self):
        """The pad goes from 10 to 12 and the label from 5 to 15, on X and Y."""
        art, around = exposed.cut_around([box(0, 0, 10, 10)], self.openings()[False], [5, 5], 0.5)
        self.assertEqual([o.reference for o in around], ["J1"])
        self.assertAlmostEqual(total(art), 100 - (4 + 4 * 2 * 0.5 + math.pi * 0.25), places=1)
        self.assertEqual([round(v, 3) for v in shapely.Polygon(art[0].interiors[0]).bounds], [4.5, 4.5, 7.5, 7.5])
        far = [box(0, 0, 1, 1)]
        self.assertEqual(exposed.cut_around(far, self.openings()[False], [20, 20], 0.5), (far, []))
        # Without touching the pad, but closer than the space asked for.
        self.assertAlmostEqual(total(exposed.cut_around([box(0, 0, 1, 1)], self.openings()[False], [12.2, 10.5], 0.5)[0]), 0.7)

    def test_a_free_place_has_nothing_to_say(self):
        self.assertEqual(self.check(15, 2, 20, 5), {
            "pads": [], "bare": False, "silk": [], "label": [], "loose": False, "outside": False, "openEdge": False, "mark": ""})

    def test_it_names_what_is_below_and_marks_only_that(self):
        found = self.check(11, 9, 13, 14)
        self.assertEqual((found["pads"], found["silk"]), (["J1"], ["J1"]))
        self.assertIn("12.0000 10.0000", found["mark"])
        self.assertNotIn("9.0000 ", found["mark"])
        self.assertTrue(self.check(20, 24, 22, 26)["loose"])

    def test_touching_is_not_covering(self):
        self.assertEqual(self.check(12, 10, 14, 12)["pads"], [])

    def test_the_label_being_edited_does_not_run_into_itself(self):
        self.assertEqual(self.check(30, 10, 34, 12)["label"], ["made"])
        self.assertFalse(self.check(30, 10, 34, 12, own=["made"])["label"])

    def test_it_finds_the_drawings_whose_cut_is_old(self):
        cut = {**CUT, "silk": False}
        whole = [box(0, 0, 6, 6)]

        def is_outdated(pad, printed, art=whole, cut=cut):
            """'printed' was cut with a pad there, and now it is in 'pad'."""
            obstacles = lambda at, silk=(): collisions.Obstacles(
                [self.made], [list(silk)], [], self.edges, {False: [collisions.Opening("J1", at)], True: []})
            ink = obstacles(printed).cut(whole, [30, 10], False, cut)[0]
            made = label.build(ink, [RECT], [30, 10], False, cut)
            silk = []
            for item in made.definition.items:
                shape = BoardGraphicShape()
                if item.Unpack(shape):
                    silk.append((shape, [shape.shape]))
            return obstacles(pad, silk).outdated_mark(art, [30, 10], False, cut, "made")

        pad, moved, away = box(32, 12, 34, 14), box(32.2, 12, 34.2, 14), box(1, 1, 2, 2)
        self.assertFalse(is_outdated(pad, pad))
        self.assertFalse(is_outdated(pad, pad, cut={**cut, "clearance": 1.5}))
        self.assertTrue(is_outdated(moved, pad))
        self.assertTrue(is_outdated(pad, away))
        self.assertEqual(is_outdated(moved, pad), is_outdated(moved, pad))
        self.assertNotEqual(is_outdated(moved, pad), is_outdated(away, pad))
        self.assertTrue(is_outdated(away, pad))
        # Without its font, only what came closer.
        self.assertFalse(is_outdated(away, pad, art=[]))
        self.assertTrue(is_outdated(pad, away, art=[]))
        self.assertFalse(is_outdated(pad, away, cut={**cut, "pads": False}))

    def board_with(self, **labels):
        """Labels by id: what they print, their items and where they are."""
        footprints, silk = [], []
        for uid, (art, items, origin, *angle) in labels.items():
            made = label.build(art, items, origin, False)
            made.id.value = uid
            made.orientation.value_degrees = angle[0] if angle else 0
            shapes = [shape for item in made.definition.items if item.Unpack(shape := BoardGraphicShape())]
            footprints.append(made)
            silk.append([(shape, [shape.shape]) for shape in shapes])
        return collisions.Obstacles(footprints, silk, [], self.edges, {False: [], True: []})

    def test_it_is_cut_around_the_other_drawings_only_if_asked(self):
        obstacles = self.board_with(one=([box(0, 0, 2, 2)], [RECT], [4, 4]))
        whole, cut = [box(0, 0, 10, 10)], {**NO_CUT, "drawings": True, "clearance": 0}
        self.assertEqual(total(obstacles.cut(whole, [0, 0], False, NO_CUT)[0]), 100)
        self.assertAlmostEqual(total(obstacles.cut(whole, [0, 0], False, cut)[0]), 96, places=3)
        self.assertEqual(total(obstacles.cut(whole, [0, 0], False, cut, ["one"])[0]), 100)
        self.assertEqual(total(obstacles.cut(whole, [0, 0], True, cut)[0]), 100)

    def test_letters_and_hatches_are_kept_clear_but_not_frames_nor_cuts(self):
        cut = {**NO_CUT, "drawings": True, "clearance": 0}
        letter, frame = box(0, 0, 10, 4) - box(4, 1.5, 5, 2.5), box(0, 0, 10, 4) - box(4, 1.5, 5, 2.5)
        hatched = {**RECT, "fill": "hatch", "hatch": {**HATCH, "gap": 1}}
        for items, left in (([RECT, TEXT], 60), ([RECT], 61), ([hatched], 60), ([{**hatched, "hatch": HATCH}], 61)):
            obstacles = self.board_with(one=([letter if TEXT in items else frame], items, [0, 0]))
            self.assertAlmostEqual(total(obstacles.cut([box(0, 0, 10, 10)], [0, 0], False, cut)[0]), left, places=3)

    def test_the_letters_of_a_turned_drawing_are_found(self):
        text = {**TEXT, "text": "ABCDEFGH", "x": 5, "y": 2}
        art = [rotate(box(0, 0, 10, 4) - box(8.5, 1.5, 9.5, 2.5), -90, origin=(5, 2))]
        for angle, holes in ((90, 0), (0, 1)):
            [silk] = self.board_with(one=(art, [RECT, text], [0, 0], angle)).label_silk(False)
            self.assertEqual(len(silk.shape.interiors), holes)

    def test_of_two_placed_together_only_one_gives_way(self):
        obstacles = self.board_with(old=([box(0, 0, 10, 10)], [RECT], [0, 0]))
        a, b = [box(0, 0, 4, 4)], [box(0, 0, 4, 4)]
        drawings = [{"origin": [0, 0], "back": False, "steps": []}, {"origin": [2, 0], "back": False, "steps": []}]
        yes, no = {**NO_CUT, "drawings": True, "clearance": 0}, NO_CUT
        for cuts, areas in (((yes, no), (8, 16)), ((no, yes), (16, 8)), ((yes, yes), (16, 8)), ((no, no), (16, 16))):
            found = obstacles.cut_all([a, b], drawings, cuts, ["old"])
            self.assertEqual([round(total(art), 3) for art, _ in found], list(areas))

    def test_two_that_give_way_to_each_other_do_not_wear_out(self):
        """The first one was cut around the second, which is edited and cut again."""
        cut = {**NO_CUT, "drawings": True, "clearance": 0.3}
        big, small = [box(0, 0, 10, 10)], [box(0, 0, 2, 2)]
        obstacles = self.board_with(small=(small, [RECT], [4, 4]))
        hollow, _ = obstacles.cut(big, [0, 0], False, cut)
        both = self.board_with(small=(small, [RECT], [4, 4]), big=(hollow, [RECT], [0, 0]))
        self.assertEqual(both.cut(small, [4, 4], False, cut, ["small"]), (small, False))
        self.assertFalse(both.outdated_mark(big, [0, 0], False, cut, "big"))
        self.assertFalse(both.outdated_mark(small, [4, 4], False, cut, "small"))
        moved = self.board_with(small=(small, [RECT], [5, 4]), big=(hollow, [RECT], [0, 0]))
        self.assertTrue(moved.outdated_mark(big, [0, 0], False, cut, "big"))

    def test_a_drawing_with_nothing_to_print_can_be_checked(self):
        obstacles = collisions.Obstacles([], [], [], [], self.openings())
        self.assertEqual(obstacles.overlaps(), [])
        self.assertEqual(obstacles.check([], [0, 0], False, [])["mark"], "")

    def test_it_finds_the_drawings_that_overlap(self):
        overlaps = lambda: collisions.Obstacles(self.footprints, self.silk, self.loose, self.edges, self.openings()).overlaps()
        other = label.build([box(0, 0, 4, 2)], [RECT], [33, 10], False)
        other.id.value = "other"
        self.footprints.append(other)
        self.silk.append([line(33, 37, 11)])
        self.assertEqual([pair for *pair, _ in overlaps()], [["made", "other"]])
        self.silk[2] = [line(35, 37, 11)]
        self.assertEqual(overlaps(), [])
        self.silk[2] = [line(33, 37, 11, BoardLayer.BL_B_SilkS)]
        self.assertEqual(overlaps(), [])

    def test_the_back_is_seen_mirrored_and_has_its_own_silkscreen(self):
        found = self.check(-13, 9, -9, 21, back=True)
        self.assertEqual((found["pads"], found["silk"], found["outside"]), ([], ["J1"], False))

    def test_it_says_what_is_outside_and_when_the_edge_is_open(self):
        self.assertTrue(self.check(48, 2, 52, 4)["outside"])
        self.edges = [LineString([(0, 0), (50e6, 0)])]
        found = self.check(48, 2, 52, 4)
        self.assertEqual((found["outside"], found["openEdge"]), (False, True))
        self.edges = []
        self.assertFalse(self.check(48, 2, 52, 4)["openEdge"])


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
            "items": [RECT, TEXT], "anchor": [2, 1], "cut": NO_CUT, "back": False, "angle": 0, "x": 12, "y": 21})

    def test_back_is_mirrored_and_reads_straight(self):
        footprint = label.build(self.ART, [RECT], [-10, 20], True)
        self.assertEqual(self.outline(footprint), (BoardLayer.BL_B_SilkS, [(6, 20), (6, 22), (10, 20), (10, 22)]))
        read = label.read(footprint)
        self.assertEqual(label.read(label.build(self.ART, [RECT], [0, 0], True, CUT))["cut"], CUT)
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


class Background(unittest.TestCase):
    def test_component_texts_are_seen_as_kicad_draws_them(self):
        footprint = FootprintInstance()
        text = BoardText(layer=BoardLayer.BL_F_SilkS)
        text.text.text = "USB"
        text.text.attributes.visible = text.text.attributes.keep_upright = True
        text.text.attributes.angle.value_degrees = 180
        footprint.definition.items.add().Pack(text)
        for field, name, visible in ((footprint.reference_field, "J1", True), (footprint.value_field, "Conn", False)):
            field.visible = visible
            field.text.layer = BoardLayer.BL_F_SilkS
            field.text.text.text = name
        drawn = [(t.text.text, t.text.attributes.angle.value_degrees) for t in _silk_of(footprint)]
        self.assertEqual(drawn, [("USB", 0), ("J1", 0)])


class Kept(unittest.TestCase):
    """What is left in the folder of the plugin."""

    DRAWING = {"items": [RECT], "origin": [1.5, 2], "back": False, "cut": CUT,
               "label": {"id": "x", "pose": {"x": 1, "y": 2, "angle": 0, "back": False}}}
    DRAFT = {"drawings": [DRAWING, {**DRAWING, "label": None}], "removed": ["y"]}

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = os.path.join(folder.name, "plugin")
        self.project = os.path.join(folder.name, "project")
        os.makedirs(self.project)

    def tool(self, file="a.kicad_pcb"):
        board = SimpleNamespace(name=file, get_project=lambda: SimpleNamespace(path=self.project))
        host = SimpleNamespace(
            get_board=lambda: board, kicad=SimpleNamespace(get_plugin_settings_path=lambda _id: self.folder))
        host.settings = Settings(host)
        return LabelEditorTool(host)

    def test_a_cut_of_version_1_2_0_does_not_look_at_the_other_drawings(self):
        old = {key: value for key, value in CUT.items() if key != "drawings"}
        self.assertEqual(check_cut(old), CUT)

    def test_a_draft_comes_back_only_on_its_board(self):
        opened = self.tool().open()
        self.assertIsNone(opened["draft"])
        self.tool().keep_draft(opened["path"], self.DRAFT)
        self.assertEqual(self.tool().open()["draft"], self.DRAFT)
        self.assertIsNone(self.tool("b.kicad_pcb").open()["draft"])
        self.tool().keep_draft(opened["path"], None)
        self.assertIsNone(self.tool().open()["draft"])

    def test_only_the_last_drafts_are_kept(self):
        tool = self.tool()
        for n in range(12):
            tool.keep_draft(f"{n}", self.DRAFT)
        self.assertEqual(list(Settings(tool.host)["labelDrafts"]), [str(n) for n in range(2, 12)])

    def test_a_damaged_draft_is_ignored(self):
        self.assertIsNone(check_draft(None))
        for change in ({"origin": [1]}, {"items": [{}]}, {"label": {"id": "x"}}, {"back": 1}):
            self.assertIsNone(check_draft({**self.DRAFT, "drawings": [{**self.DRAWING, **change}]}), change)
        self.assertIsNone(check_draft({**self.DRAFT, "removed": [1]}))

    def test_a_draft_of_version_1_1_0_is_still_offered(self):
        self.assertEqual(check_draft({**self.DRAWING, "reference": "J1"}), {"drawings": [self.DRAWING], "removed": []})

    def test_nothing_is_written_on_another_board(self):
        with self.assertRaises(UserError):
            self.tool("b.kicad_pcb").write(self.tool().open()["path"], [], [])

    def test_templates_for_every_project(self):
        template = {"id": "t", "name": "Two pins", "items": [RECT], "cut": CUT}
        self.tool().keep_template("", template)
        changed = {**template, "items": [TEXT]}
        self.assertEqual(self.tool().keep_template("", changed), [changed])
        opened = self.tool().open()
        self.assertEqual((opened["shared"], opened["templates"]), ([changed], []))
        self.assertEqual(self.tool().delete_template("", "t"), [])

    def test_two_windows_do_not_lose_the_templates_of_each_other(self):
        first, second = self.tool(), self.tool()
        one, two = ({"id": n, "name": n, "items": [RECT]} for n in ("one", "two"))
        first.keep_template(self.project, one)
        self.assertEqual(second.keep_template(self.project, two), [one, two])
        for change in (lambda: first.keep_template(self.project, {**one, "id": "other"}),
                       lambda: first.rename_template(self.project, "one", "two"),
                       lambda: first.rename_template(self.project, "gone", "three")):
            with self.assertRaises(UserError):
                change()
        self.assertEqual(first.rename_template(self.project, "one", "three"), [{**one, "name": "three"}, two])
        self.assertEqual(second.delete_template(self.project, "two"), [{**one, "name": "three"}])


class Checks(unittest.TestCase):
    def test_several_drawings_are_checked_as_one(self):
        first = {"pads": ["J2", "J1"], "bare": False, "mark": "M0 0Z"}
        second = {"pads": ["J1"], "bare": True, "mark": "M1 1Z"}
        self.assertEqual(_join([first, second]), {"pads": ["J1", "J2"], "bare": True, "mark": "M0 0ZM1 1Z"})
        self.assertEqual(_join([]), {})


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
        path = os.path.join(self.folder, OLD_FILES["label-editor"])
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

    def test_curves_and_ellipses_are_kept(self):
        line = {"id": "l", "kind": "line", "points": [[0, 0], [2, 0]], "width": 0.3, "bulges": [1, 0]}
        ellipse = {"id": "e", "kind": "ellipse", "x": 0, "y": 0, "width": 3, "height": 2, "fill": "solid",
                   "stroke": 0.15, "fit": None, "turned": 30}
        self.assertEqual(check_items([line, ellipse]), [line, ellipse])
        self.assertNotIn("bulges", check_items([{**line, "bulges": None}])[0])
        for bulges in ([1], [1, "a"]):
            with self.assertRaises(ValueError):
                check_items([{**line, "bulges": bulges}])

    def test_a_missing_project_folder_is_reported(self):
        with self.assertRaises(UserError):
            write_templates(os.path.join(self.folder, "gone"), [])


if __name__ == "__main__":
    unittest.main()
