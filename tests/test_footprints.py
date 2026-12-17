"""Footprints with items that kipy does not know, such as reference points."""
import unittest

from kipy.proto.board.board_types_pb2 import BoardLayer

from pcb.footprints import read_footprints
from tools.toggle_references.manager import Action, Scope, ToggleReferencesManager

from .test_detach_silkscreen import FakeKiCad, footprint, line

UNKNOWN = "type.googleapis.com/kiapi.board.types.ReferencePoint"


class UnknownItems(unittest.TestCase):

    def setUp(self):
        fp = footprint("11111111-1111-1111-1111-111111111111", line("a", BoardLayer.BL_F_Fab))
        fp.reference_field.visible = True
        item = fp.definition.items.add()
        item.type_url, item.value = UNKNOWN, b"\x0a\x00"
        self.board = FakeKiCad(fp)

    def test_toggle_references_sends_them_back_untouched(self):
        manager = ToggleReferencesManager(lambda: self.board)
        for scope in Scope:
            self.board.selected = list(self.board.footprints)
            manager.apply_action(Action.TOGGLE, scope)
            fp, = read_footprints(self.board)
            self.assertIn((UNKNOWN, b"\x0a\x00"), [(i.type_url, i.value) for i in fp.definition.items])
        self.assertTrue(fp.reference_field.visible)
        self.assertEqual(self.board.commits, 2)


if __name__ == "__main__":
    unittest.main()
