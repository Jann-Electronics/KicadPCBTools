"""Detach Silkscreen against a fake KiCad. Needs kipy, but not KiCad."""
import unittest

from kipy.proto.board.board_types_pb2 import (
    BoardGraphicShape,
    BoardLayer,
    BoardText,
    BoardTextBox,
    FootprintInstance,
    Group,
    Pad,
)
from kipy.proto.common.commands import editor_commands_pb2
from kipy.proto.common.types import DocumentSpecifier, KiCadObjectType

from tools.detach_silkscreen.manager import DetachSilkscreenManager, Scope, loose_copy

MM = 1_000_000
U1 = "11111111-1111-1111-1111-111111111111"
R1 = "22222222-2222-2222-2222-222222222222"
LOGO = "33333333-3333-3333-3333-333333333333"


def line(uid, layer=BoardLayer.BL_F_SilkS, x=0):
    item = BoardGraphicShape(layer=layer)
    item.id.value = uid
    item.shape.segment.start.x_nm = x * MM
    item.shape.segment.end.x_nm = (x + 2) * MM
    item.shape.attributes.stroke.width.value_nm = 120_000
    return item


def text(uid, content="1", angle=0, upright=True, visible=True):
    item = BoardText(layer=BoardLayer.BL_F_SilkS)
    item.id.value = uid
    item.text.text = content
    item.text.attributes.angle.value_degrees = angle
    item.text.attributes.keep_upright = upright
    item.text.attributes.visible = visible
    return item


def footprint(uid, *items, pads=1):
    fp = FootprintInstance()
    fp.id.value = uid
    for item in (*items, *(Pad() for _ in range(pads))):
        fp.definition.items.add().Pack(item)
    return fp


class FakeKiCad:
    """The board and its connection. Changes are saved when the commit is closed."""

    def __init__(self, *footprints):
        self.document = DocumentSpecifier()
        self.client = self
        self.footprints = {fp.id.value: fp for fp in footprints}
        self.loose = {}
        self.selected = []
        self.commits = 0
        self.reject_create = self.reject_groups = False
        self.groups = []
        self.text = ""
        self._pending = None

    def get_as_string(self):
        return self.text

    def get_shapes(self):
        return []

    def send(self, command, response_type):
        return getattr(self, "_" + type(command).__name__)(command, response_type())

    def _GetItems(self, command, reply):
        footprints = KiCadObjectType.KOT_PCB_FOOTPRINT in command.types
        for item in (self.footprints if footprints else self.loose).values():
            reply.items.add().Pack(item)
        return reply

    def _GetSelection(self, _command, reply):
        for uid in self.selected:
            reply.items.add().Pack(self.footprints[uid])
        return reply

    def _GetBoundingBox(self, command, reply):
        for uid in command.items:
            reply.items.add().value = uid.value
            box = reply.boxes.add()
            box.size.x_nm, box.size.y_nm = 2 * MM, MM
        return reply

    def _GetTextAsShapes(self, command, reply):
        for _ in command.text:
            reply.text_with_shapes.add().shapes.shapes.add().CopyFrom(line("t").shape)
        return reply

    def _BeginCommit(self, _command, reply):
        self._pending = ({}, {})
        return reply

    def _CreateItems(self, command, reply):
        for packed in command.items:
            code = editor_commands_pb2.ItemStatusCode
            group = Group()
            if packed.Unpack(group):
                created = reply.created_items.add()
                created.item.CopyFrom(packed)
                created.status.code = code.ISC_INVALID_DATA if self.reject_groups else code.ISC_OK
                self.groups.append((group.name, len(group.items)))
                continue
            item = BoardGraphicShape() if packed.Is(BoardGraphicShape.DESCRIPTOR) else BoardText()
            packed.Unpack(item)
            self._pending[0][item.id.value] = item
            reply.created_items.add().status.code = code.ISC_INVALID_DATA if self.reject_create else code.ISC_OK
        return reply

    def _UpdateItems(self, command, reply):
        for packed in command.items:
            fp = FootprintInstance()
            packed.Unpack(fp)
            self._pending[1][fp.id.value] = fp
            reply.updated_items.add().status.code = editor_commands_pb2.ItemStatusCode.ISC_OK
        return reply

    def _AddToSelection(self, command, reply):
        self.selected = [uid.value for uid in command.items]
        return reply

    def _EndCommit(self, command, reply):
        if command.action == editor_commands_pb2.CommitAction.CMA_COMMIT:
            self.commits += 1
            created, updated = self._pending
            self.loose.update(created)
            self.footprints.update(updated)
            self.selected = [uid for uid in self.selected if uid not in updated]
        return reply

    @staticmethod
    def _id(packed):
        for cls in (BoardGraphicShape, BoardText, Pad):
            item = cls()
            if packed.Unpack(item):
                return item.id.value

    def update_from_library(self, uid, *items):
        self.footprints[uid] = footprint(uid, *items)


class Detaching(unittest.TestCase):

    def setUp(self):
        self.board = FakeKiCad(
            footprint(U1, line("a"), text("b"), line("c", BoardLayer.BL_F_Fab)),
            footprint(R1, line("d", BoardLayer.BL_B_SilkS, x=5)),
            footprint(LOGO, line("e"), pads=0),
        )
        self.manager = DetachSilkscreenManager(lambda: self.board)

    def detach(self, scope=Scope.ALL, keep_copy=True, group=False):
        result = self.manager.detach(scope, keep_copy, group)
        return result.components, result.copied, result.deleted

    def items_left(self, uid):
        return [FakeKiCad._id(i) for i in self.board.footprints[uid].definition.items if not i.Is(Pad.DESCRIPTOR)]

    def part(self, uid):
        return next(p for p in self.manager.read_drawing()["parts"] if p["id"] == uid)

    def test_silkscreen_moves_to_the_board_in_one_commit(self):
        self.assertEqual(self.detach(), (2, 3, 0))
        self.assertEqual(self.board.commits, 1)
        self.assertEqual(self.items_left(U1), ["c"])
        copies = [i for i in self.board.loose.values() if i.layer == BoardLayer.BL_B_SilkS]
        self.assertEqual(copies[0].shape, line("d", x=5).shape)

    def test_logos_change_only_when_selected(self):
        self.detach()
        self.assertEqual(self.items_left(LOGO), ["e"])
        self.board.selected = [LOGO]
        self.assertEqual(self.detach(Scope.SELECTION), (1, 1, 0))

    def test_selection_leaves_the_rest_alone(self):
        self.board.selected = [R1]
        self.assertEqual(self.detach(Scope.SELECTION), (1, 1, 0))
        self.assertEqual(self.items_left(U1), ["a", "b", "c"])
        self.assertEqual(self.board.selected, [R1])

    def test_losing_the_selection_does_not_widen_the_scope(self):
        with self.assertRaisesRegex(ValueError, "No components"):
            self.detach(Scope.SELECTION)
        self.assertEqual(self.board.commits, 0)

    def test_delete_without_a_copy(self):
        self.assertEqual(self.detach(keep_copy=False), (2, 0, 3))
        self.assertEqual(self.board.loose, {})

    def test_after_a_library_update_the_edited_copy_is_not_duplicated(self):
        self.detach()
        before = dict(self.board.loose)
        self.board.update_from_library(U1, line("new"))
        self.assertTrue(self.part(U1)["hasCopy"])
        self.assertEqual(self.detach(Scope.RETURNED), (1, 0, 1))
        self.assertEqual(self.board.loose, before)
        self.assertEqual(self.items_left(U1), [])

    def test_one_remaining_piece_is_enough_to_know_the_copy(self):
        self.detach()
        keep = sorted(self.board.loose)[-1]
        self.board.loose = {keep: self.board.loose[keep]}
        owner = U1 if self.part(U1)["hasCopy"] else R1
        self.board.update_from_library(owner, line("new"))
        self.assertEqual(self.detach(Scope.RETURNED), (1, 0, 1))

    def test_deleting_the_copy_allows_a_new_one(self):
        self.detach()
        self.board.loose.clear()
        self.board.update_from_library(U1, line("new"))
        self.assertEqual(self.detach(), (1, 1, 0))

    def test_each_component_gets_a_group_in_another_commit(self):
        self.board.footprints[U1].reference_field.text.text.text = "U1"
        self.assertEqual(self.detach(group=True), (2, 3, 0))
        self.assertEqual(self.board.groups, [("U1 silkscreen", 2)])  # R1 has one drawing.
        self.assertEqual(self.board.commits, 2)

    def test_the_drawings_stay_on_the_board_without_their_group(self):
        self.board.reject_groups = True
        result = self.manager.detach(Scope.ALL, True, True)
        self.assertEqual((result.copied, result.grouped, bool(result.group_error)), (3, False, True))
        self.assertEqual(len(self.board.loose), 3)

    def test_components_that_kicad_would_damage_are_not_touched(self):
        self.board.text = f'\t(footprint "a"\n\t\t(uuid "{U1}")\n\t\t(fp_poly\n\t\t\t(fill hatch)\n'
        self.assertTrue(self.part(U1)["fragile"])
        self.assertEqual(self.detach(), (1, 1, 0))
        self.assertEqual(self.items_left(U1), ["a", "b", "c"])

    def test_what_stays_is_counted(self):
        boxes = [BoardTextBox(layer=layer) for layer in (BoardLayer.BL_F_SilkS, BoardLayer.BL_F_Fab)]
        self.board.footprints[U1] = footprint(U1, *boxes, text("r", "${REFERENCE}"), text("h", "${VALUE}", visible=False))
        self.assertEqual(self.part(U1)["fixed"], {"variables": 1, "boxes": 1})

    def test_nothing_to_do_writes_nothing(self):
        self.detach()
        self.assertEqual(self.detach(), (0, 0, 0))
        self.assertEqual(self.board.commits, 1)

    def test_a_rejected_copy_changes_nothing(self):
        self.board.reject_create = True
        with self.assertRaisesRegex(RuntimeError, "nothing was changed"):
            self.detach()
        self.assertEqual((self.items_left(U1), self.board.loose), (["a", "b", "c"], {}))

    def test_texts_that_depend_on_the_component_stay(self):
        self.board.footprints[U1] = footprint(U1, text("r", "${REFERENCE}"), text("h", visible=False), text("k"))
        self.board.selected = [U1]
        self.detach(Scope.SELECTION)
        self.assertEqual(self.items_left(U1), ["r", "h"])

    def test_drawing(self):
        part = self.part(U1)
        self.assertEqual((part["items"], part["isLogo"], part["hasCopy"], len(part["pads"])), (2, False, False, 1))
        self.assertEqual(part["silk"]["front"], [
            {"d": "M0.000 0.000L2.000 0.000" * 2, "width": 0.12, "filled": False}])
        self.assertEqual(part["silk"]["back"], [])
        self.detach()
        self.assertEqual(len(self.manager.read_drawing()["loose"]["back"]), 1)


class UprightTexts(unittest.TestCase):

    def angle(self, degrees, upright=True):
        return loose_copy(text("a", angle=degrees, upright=upright), U1, 0).text.attributes.angle.value_degrees

    def test_the_copy_reads_like_the_original(self):
        self.assertEqual([self.angle(a) for a in (0, 90, 127, 180, 270, 300, -127)], [0, 90, 307, 0, 90, 300, 53])
        self.assertEqual(self.angle(127, upright=False), 127)


if __name__ == "__main__":
    unittest.main()
