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

    def test_toggle_references_can_leave_out_types_and_what_kicad_would_damage(self):
        uids = [f"{i}{i}111111-1111-1111-1111-111111111111" for i in range(4)]
        parts = [footprint(uid) for uid in uids]
        for part, reference in zip(parts, ("R1", "RN2", "U3", "12")):
            part.reference_field.text.text.text = reference
            part.reference_field.visible = True
        self.board = FakeKiCad(*parts)
        self.board.text = f'\t(footprint "a"\n\t\t(uuid "{uids[2]}")\n\t\t(dimension\n'
        result = ToggleReferencesManager(lambda: self.board).apply_action(Action.HIDE, Scope.ALL, ["R"])
        self.assertEqual((result.processed, result.hidden), (4, 2))
        self.assertEqual([fp.reference_field.visible for fp in read_footprints(self.board)], [True, False, True, False])


if __name__ == "__main__":
    unittest.main()
