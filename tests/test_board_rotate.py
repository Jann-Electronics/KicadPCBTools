"""Board Rotate against a fake KiCad. Needs kipy, but not KiCad."""
import json
import math
import os
import tempfile
import unittest
from types import SimpleNamespace

from kipy.proto.board.board_types_pb2 import (
    BoardGraphicShape, BoardLayer, BoardText, BoardTextBox, Dimension, FootprintInstance, Pad, Track,
)
from kipy.proto.common.commands import editor_commands_pb2
from kipy.proto.common.types import DocumentSpecifier, KiCadObjectType
from kipy.proto.common.types.base_types_pb2 import AxisAlignment

from host.errors import UserError
from pcb.geometry import board_area
from pcb.board_reader import edge_geometry
from tools.board_rotate.contents import count_contents
from host.project_file import FILENAME, OLD_FILES
from tools.board_rotate.home import SECTION, Saved, read_angle
from tools.board_rotate.manager import BoardRotateManager
from tools.board_rotate.rotation import Rotation, is_tilted, quarter_of
from tools.board_rotate.sides import straight_sides

MM = 1_000_000


def put(vector, x, y):
    vector.x_nm, vector.y_nm = round(x * MM), round(y * MM)


def segment(a, b, layer=BoardLayer.BL_Edge_Cuts):
    item = BoardGraphicShape(layer=layer)
    put(item.shape.segment.start, *a)
    put(item.shape.segment.end, *b)
    return item


def footprint(uid, x=0, y=0, angle=0):
    fp = FootprintInstance()
    fp.id.value = uid
    put(fp.position, x, y)
    fp.orientation.value_degrees = angle
    pad = Pad()
    put(pad.position, x + 1, y)
    pad.pad_stack.angle.value_degrees = angle
    fp.definition.items.add().Pack(pad)
    return fp


def hexagon(radius=10):
    points = [(radius * math.cos(math.radians(60 * i)), radius * math.sin(math.radians(60 * i))) for i in range(6)]
    return [segment(a, b) for a, b in zip(points, points[1:] + points[:1])]


class FakeKiCad:
    """The board and its connection. Changes are saved when the commit is closed."""

    def __init__(self, folder, footprints, shapes=(), text=""):
        self.document = DocumentSpecifier()
        self.client = self
        self.folder = folder
        self.text = text
        self.items = {KiCadObjectType.KOT_PCB_FOOTPRINT: list(footprints), KiCadObjectType.KOT_PCB_SHAPE: list(shapes)}
        self.commits = 0
        self._pending = None

    def get_project(self):
        return SimpleNamespace(path=self.folder, name="board")

    def get_as_string(self):
        return self.text

    def get_origin(self, kind):
        return SimpleNamespace(x=kind * MM, y=0)

    def send(self, command, response_type):
        return getattr(self, "_" + type(command).__name__)(command, response_type())

    def _GetItems(self, command, reply):
        for item in self.items.get(command.types[0], []):
            reply.items.add().Pack(item)
        return reply

    def _BeginCommit(self, _command, reply):
        return reply

    def _UpdateItems(self, command, reply):
        self._pending = {kind: [] for kind in self.items}
        for packed in command.items:
            reply.updated_items.add().status.code = editor_commands_pb2.ItemStatusCode.ISC_OK
            for kind, cls in ((KiCadObjectType.KOT_PCB_FOOTPRINT, FootprintInstance),
                              (KiCadObjectType.KOT_PCB_SHAPE, BoardGraphicShape)):
                item = cls()
                if packed.Unpack(item):
                    self._pending[kind].append(item)
        return reply

    def _EndCommit(self, command, reply):
        if command.action == editor_commands_pb2.CommitAction.CMA_COMMIT:
            self.items = self._pending
            self.commits += 1
        return reply


class RotationTest(unittest.TestCase):
    def setUp(self):
        self.quarter = Rotation(90, (0, 0))
        self.tilt = Rotation(60, (0, 0))

    def test_positive_angles_turn_counterclockwise_on_screen(self):
        track = Track()
        put(track.end, 10, 0)
        self.quarter.turn(track)
        self.assertEqual((track.end.x_nm, track.end.y_nm), (0, -10 * MM))

    def test_what_is_inside_a_footprint_turns_with_it(self):
        fp = footprint("a", 10, 0, 170)
        self.quarter.turn(fp)
        pad = Pad()
        fp.definition.items[0].Unpack(pad)
        self.assertEqual((pad.position.x_nm, pad.position.y_nm), (0, -11 * MM))
        self.assertEqual((fp.orientation.value_degrees, pad.pad_stack.angle.value_degrees), (-100, -100))

    def test_sizes_and_offsets_do_not_change(self):
        pad = Pad()
        layer = pad.pad_stack.copper_layers.add()
        put(layer.size, 2, 1)
        put(layer.offset, 0.5, 0)
        self.tilt.turn(pad)
        self.assertEqual((layer.size.x_nm, layer.size.y_nm, layer.offset.x_nm), (2 * MM, MM, MM // 2))

    def test_a_tilted_rectangle_becomes_a_polygon(self):
        item = BoardGraphicShape()
        put(item.shape.rectangle.bottom_right, 10, 5)
        self.tilt.turn(item)
        outline = item.shape.polygon.polygons[0].outline
        self.assertTrue(outline.closed)
        x, y = outline.nodes[1].point.x_nm, outline.nodes[1].point.y_nm
        self.assertEqual((x, y), (5 * MM, round(-10 * math.sin(math.radians(60)) * MM)))

    def test_a_tilted_rounded_rectangle_keeps_its_area(self):
        item = BoardGraphicShape()
        put(item.shape.rectangle.bottom_right, 10, 5)
        item.shape.rectangle.corner_radius.value_nm = MM
        self.tilt.turn(item)
        area = board_area([edge_geometry(item.shape)])
        self.assertAlmostEqual(area.area / MM**2, 50 - 4 + math.pi, places=1)
        self.assertEqual(len(item.shape.polygon.polygons[0].outline.nodes), 4)

    def test_a_square_turn_keeps_rectangles(self):
        item = BoardGraphicShape()
        put(item.shape.rectangle.bottom_right, 10, 5)
        self.quarter.turn(item)
        self.assertEqual(item.shape.WhichOneof("geometry"), "rectangle")

    def test_text_boxes_stay_straight_but_move(self):
        box = BoardTextBox()
        put(box.textbox.top_left, 9, -1)
        put(box.textbox.bottom_right, 11, 1)
        self.tilt.turn(box)
        a, b = box.textbox.top_left, box.textbox.bottom_right
        self.assertEqual((b.x_nm - a.x_nm, b.y_nm - a.y_nm), (2 * MM, 2 * MM))
        self.assertAlmostEqual((a.x_nm + b.x_nm) / 2 / MM, 5, places=5)

    def test_only_boxes_off_the_right_angles_are_tilted(self):
        box = BoardTextBox()
        # KiCad gives no second corner: left and above the origin it still looks like a box.
        put(box.textbox.top_left, -70, -70)
        found = []
        for angle in (0, 90, -180, 270, 10, -30):
            box.textbox.attributes.angle.value_degrees = angle
            found.append(is_tilted(box))
        self.assertEqual(found, [False, False, False, False, True, True])

    def test_a_box_turned_in_kicad_keeps_the_order_of_its_corners(self):
        box = BoardTextBox()
        put(box.textbox.top_left, 0, 0)
        put(box.textbox.bottom_right, 5, -20)
        box.textbox.attributes.angle.value_degrees = 90
        self.quarter.turn(box)
        self.assertEqual((box.textbox.bottom_right.x_nm, box.textbox.bottom_right.y_nm), (-20 * MM, -5 * MM))

    def test_dimensions_change_axis_and_come_back_by_any_path(self):
        def after(*angles):
            size = Dimension()
            size.orthogonal.alignment = AxisAlignment.AA_X_AXIS
            size.orthogonal.height.value_nm = 5
            for a, b in zip((0, *angles), angles):
                Rotation(b - a, (0, 0), quarter_of(b) - quarter_of(a)).turn(size)
            return size.orthogonal.alignment, size.orthogonal.height.value_nm

        x, y = AxisAlignment.AA_X_AXIS, AxisAlignment.AA_Y_AXIS
        self.assertEqual([after(90), after(180), after(-90), after(30)], [(y, 5), (x, -5), (y, -5), (x, 5)])
        self.assertEqual({after(30, 90, 0), after(45, 45.0001, 0), after(120, -100, 180, 0)}, {(x, 5)})

    def test_a_text_turns_once(self):
        text = BoardText()
        put(text.text.position, 10, 0)
        text.text.attributes.visible = True
        self.quarter.turn(text)
        self.assertEqual((text.text.position.y_nm, text.text.attributes.angle.value_degrees), (-10 * MM, 90))


class SidesTest(unittest.TestCase):
    @staticmethod
    def sides(items, closed=True):
        shapes = [i.shape for i in items]
        return straight_sides(shapes, board_area([edge_geometry(s) for s in shapes]) if closed else None)

    def test_each_side_looks_away_from_the_board(self):
        for closed in (True, False):
            # Down on screen is -90.
            self.assertEqual([round(s["out"]) for s in self.sides(hexagon(), closed)], [-30, -90, -150, 150, 90, 30])

    def test_a_cutout_looks_into_its_hole(self):
        board, hole = BoardGraphicShape(), BoardGraphicShape()
        put(board.shape.rectangle.bottom_right, 30, 30)
        put(hole.shape.rectangle.top_left, 10, 10)
        put(hole.shape.rectangle.bottom_right, 20, 20)
        self.assertEqual([s["out"] for s in self.sides([board, hole])], [90, 0, -90, 180, -90, 180, 90, 0])

    def test_short_sides_and_arcs_do_not_count(self):
        shape = BoardGraphicShape()
        put(shape.shape.rectangle.bottom_right, 10, 5)
        shape.shape.rectangle.corner_radius.value_nm = MM
        Rotation(60, (0, 0)).turn(shape)
        self.assertEqual([round(s["length"], 3) for s in self.sides([shape])], [8, 3, 8, 3])
        self.assertEqual(self.sides([segment((0, 0), (0.5, 0))], False), [])


class AngleTest(unittest.TestCase):
    def test_the_angle_is_the_one_most_components_share(self):
        fps = [footprint(str(i), angle=angle) for i, angle in enumerate((30, 120, -60, 7))]
        reading = read_angle(fps, Saved(home={"0": 0, "1": 90, "2": -90, "3": 0, "deleted": 5}))
        self.assertEqual((reading.angle, reading.agree, reading.known, reading.clear), (30, 3, 4, True))

    def test_both_names_of_half_a_turn_are_one_angle(self):
        fps = [footprint("0", angle=180), footprint("1", angle=-179.9999), footprint("2", angle=10)]
        self.assertEqual(read_angle(fps, Saved(home={"0": 0, "1": 0, "2": 0})).agree, 2)

    def test_it_is_unclear_without_a_majority(self):
        fps = [footprint("0", angle=10), footprint("1", angle=20)]
        self.assertFalse(read_angle(fps, Saved(home={"0": 0, "1": 0})).clear)

    def test_it_is_not_rounded_to_whole_hundredths(self):
        self.assertEqual(read_angle([footprint("0", angle=29.9983)], Saved(home={"0": 0})).angle, 29.9983)


class ContentsTest(unittest.TestCase):
    def test_only_what_belongs_to_the_board_counts(self):
        text = ('(kicad_pcb\n\t(generated\n\t)\n\t(table\n\t)\n\t(footprint "a"\n\t\t(group ""\n\t\t)\n\t)\n\t(group ""\n\t)\n'
                '\t(zone\n\t\t(locked yes)\n\t\t(polygon\n\t\t)\n\t)\n\t(zone\n\t\t(net 1)\n\t\t(polygon\n\t\t)\n\t)\n'
                '\t(segment\n\t\t(locked yes)\n\t)\n)')
        self.assertEqual(self.count(text), {"tuningPatterns": 1, "tables": 1, "footprintExtras": 1, "zones": 1})

    def test_what_is_inside_components_counts(self):
        text = ('(kicad_pcb\n\t(footprint "a"\n\t\t(point\n\t\t)\n\t\t(barcode\n\t\t)\n\t\t(fp_rect\n\t\t\t(fill hatch)\n\t\t)\n\t)\n'
                '\t(gr_rect\n\t\t(fill cross_hatch)\n\t)\n\t(gr_rect\n\t\t(fill yes)\n\t)\n)')
        self.assertEqual(self.count(text), {"points": 1, "barcodes": 1, "hatches": 2})
        fp, box = footprint("a"), BoardTextBox()
        box.textbox.attributes.angle.value_degrees = 30
        fp.definition.items.add().Pack(box)
        self.assertEqual(self.count("", [fp], [box]), {"tiltedTextBoxes": 2})

    def test_the_drc_exclusions_come_from_the_project(self):
        with tempfile.TemporaryDirectory() as folder:
            with open(os.path.join(folder, "board.kicad_pro"), "w", encoding="utf-8") as file:
                json.dump({"board": {"design_settings": {"drc_exclusions": [["a", ""], ["b", ""]]}}}, file)
            self.assertEqual(self.count("", folder=folder), {"exclusions": 2})

    @staticmethod
    def count(text, footprints=(), text_boxes=(), folder=""):
        counts = count_contents(FakeKiCad(folder, [], text=text), footprints, text_boxes)
        return {k: v for k, v in counts.items() if v}


class ManagerTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = os.path.join(folder.name, FILENAME)
        self.board = FakeKiCad(folder.name, [footprint("a", 5, 0), footprint("b", 0, 5, 90)], hexagon())
        self.manager = BoardRotateManager(lambda: self.board)

    def saved(self):
        with open(self.path, encoding="utf-8") as file:
            return json.load(file)["tools"][SECTION]

    def orientations(self):
        return [fp.orientation.value_degrees for fp in self.board.items[KiCadObjectType.KOT_PCB_FOOTPRINT]]

    def test_out_and_back(self):
        self.assertEqual(self.manager.turn(60), 8)
        self.assertEqual((self.orientations(), self.manager.angle(), self.board.commits), ([60, 150], 60, 1))
        self.assertEqual(self.saved()["home"], {"a": 0, "b": 90})
        self.manager.turn(0)
        self.assertEqual((self.orientations(), self.manager.angle()), ([0, 90], 0))
        position = self.board.items[KiCadObjectType.KOT_PCB_FOOTPRINT][0].position
        self.assertLessEqual(abs(position.x_nm - 5 * MM) + abs(position.y_nm), 2)

    def test_the_pivot_stays_when_the_outline_changes(self):
        self.manager.turn(60)
        self.board.items[KiCadObjectType.KOT_PCB_SHAPE].append(segment((30, 0), (40, 0)))
        self.manager.turn(0)
        self.assertEqual(self.saved()["pivot_xy"], [0, 0])

    def places(self):
        return [(fp.position.x_nm, fp.position.y_nm) for fp in self.board.items[KiCadObjectType.KOT_PCB_FOOTPRINT]]

    def assert_near(self, found, expected):
        for a, b in zip(found, expected, strict=True):
            self.assertLessEqual(math.dist(a, b), 5)

    def test_the_chosen_point_does_not_move(self):
        self.manager.turn(60, [5, 0])
        self.assert_near(self.places()[:1], [(5 * MM, 0)])
        before = self.places()
        self.manager.turn(90, [nm / MM for nm in before[1]])
        self.assert_near(self.places()[1:], before[1:])

    def test_home_is_the_same_place_after_turning_around_several_points(self):
        home = self.places()
        self.manager.turn(60, [50, 20])
        self.manager.turn(-45.5, [-3, 4])
        self.manager.turn(-45, [100, 0])
        self.manager.turn(0, [7, 7])
        self.assert_near(self.places(), home)

    def test_home_is_the_same_place_after_undoing_turns_to_the_same_angle(self):
        home = self.places()
        self.manager.turn(60, [50, 20])
        first = self.board.items
        self.manager.turn(0)
        self.manager.turn(60, [-3, 4])
        second = self.board.items
        for items in (first, second):
            self.board.items = {kind: [type(i).FromString(i.SerializeToString()) for i in group] for kind, group in items.items()}
            self.manager.turn(0)
            self.assert_near(self.places(), home)

    def test_the_center_is_the_same_point_of_the_board_at_any_angle(self):
        self.board.items[KiCadObjectType.KOT_PCB_SHAPE] = [segment(a, b) for a, b in (
            ((0.3, 0), (30, 0)), ((30, 0), (30, 20)), ((30, 20), (0.3, 20)), ((0.3, 20), (0.3, 0)))]
        self.assertEqual(self.manager.read()["middle"], [15, 10])
        self.manager.turn(60)
        self.manager.turn(130)
        self.assertEqual([round(v, 4) for v in self.manager.read()["middle"]], [15, 10])

    def test_the_center_of_a_component_is_the_center_of_its_pads(self):
        self.board.items[KiCadObjectType.KOT_PCB_FOOTPRINT] = [footprint("a", 5, 0, 30)]
        state = self.manager.read()
        self.assertEqual((state["components"][0]["x"], state["components"][0]["y"]), (6, 0))
        self.assertEqual(state["components"][0]["angle"], -30)
        self.assertEqual((state["grid"], state["drill"]), ([1, 0], [2, 0]))

    def test_drawings_without_reference_or_pads_are_not_offered_as_components(self):
        drawing = footprint("label")
        del drawing.definition.items[:]
        named = footprint("logo")
        del named.definition.items[:]
        named.reference_field.text.text.text = "G1"
        self.board.items[KiCadObjectType.KOT_PCB_FOOTPRINT] = [drawing, named, footprint("a")]
        self.assertEqual([c["name"] for c in self.manager.read()["components"]], ["G1", "No reference"])

    def test_reading_writes_nothing(self):
        state = self.manager.read()
        self.assertEqual((state["angle"], state["isClear"], len(state["sides"])), (0, True, 6))
        self.assertFalse(os.path.exists(self.path))

    def test_a_component_turned_by_hand_keeps_its_turn(self):
        self.board.items[KiCadObjectType.KOT_PCB_FOOTPRINT].append(footprint("c"))
        self.manager.turn(60)
        self.board.items[KiCadObjectType.KOT_PCB_FOOTPRINT][0].orientation.value_degrees += 10
        self.manager.turn(0)
        self.assertEqual(self.orientations(), [10, 90, 0])

    def turn_by_hand(self, degrees, uids):
        for fp in self.board.items[KiCadObjectType.KOT_PCB_FOOTPRINT]:
            if fp.id.value in uids:
                fp.orientation.value_degrees += degrees

    def test_turning_most_components_by_hand_does_not_turn_the_board(self):
        self.board.items[KiCadObjectType.KOT_PCB_FOOTPRINT].append(footprint("c", 3, 3))
        self.manager.turn(60)
        self.manager.turn(0)
        for uids in ("ab", "c"):
            self.turn_by_hand(90, uids)
            state = self.manager.read()
            self.assertEqual((state["angle"], state["isClear"]), (0, True))

    def test_the_angle_is_known_with_all_turned_by_hand_on_a_turned_board(self):
        self.manager.turn(60, [50, 20])
        self.turn_by_hand(90, "ab")
        self.assertEqual(self.manager.angle(), 60)

    def test_a_single_component_on_the_turning_point_is_enough(self):
        self.board.items[KiCadObjectType.KOT_PCB_FOOTPRINT] = [footprint("a", 5, 0)]
        self.manager.turn(60, [5, 0])
        self.assertEqual(self.manager.angle(), 60)
        self.manager.turn(0)
        self.assertEqual(self.manager.angle(), 0)

    def test_a_board_turned_in_kicad_is_noticed(self):
        self.manager.turn(60)
        self.manager.turn(0)
        turn = Rotation(90, (50 * MM, 20 * MM))
        for items in self.board.items.values():
            for item in items:
                turn.turn(item)
        self.assertEqual(self.manager.angle(), 90)

    def test_boards_it_would_break_are_refused(self):
        self.board.text = "(kicad_pcb\n\t(generated\n\t)\n)"
        with self.assertRaises(UserError):
            self.manager.turn(60)
        self.assertEqual((self.board.commits, os.path.exists(self.path)), (0, False))

    def test_a_turn_from_the_old_plugin_around_another_point(self):
        with open(os.path.join(os.path.dirname(self.path), OLD_FILES[SECTION]), "w", encoding="utf-8") as file:
            json.dump({"views": [{"name": "Home", "angle": 0.0}], "pivot": "outline", "pivot_xy": None,
                       "home": {"a": -60, "b": 30}}, file)
        with self.assertRaises(UserError):
            self.manager.turn(0)

    def test_the_current_position_can_be_home(self):
        self.manager.turn(60)
        self.manager.set_home()
        self.assertEqual((self.manager.angle(), self.saved()["home"]), (0, {"a": 60, "b": 150}))

    def test_views_do_not_touch_the_rest_of_the_file(self):
        self.manager.turn(60)
        self.manager.save_views(self.board.folder, [{"name": "USB", "angle": 60}])
        self.assertEqual(self.saved()["views"], [{"name": "USB", "angle": 60}])
        self.assertEqual(self.manager.angle(), 60)

    def test_a_board_without_a_project_is_refused(self):
        self.board.folder = ""
        self.assertEqual(self.manager.read()["angle"], 0)
        with self.assertRaises(UserError):
            self.manager.turn(60)


if __name__ == "__main__":
    unittest.main()
