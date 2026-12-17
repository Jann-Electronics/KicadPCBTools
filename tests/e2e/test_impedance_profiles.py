"""Net classes written by Impedance Profiles, against a real KiCad."""
import json
import os

from host.session import Host
from tools.impedance_profiles.tool import ImpedanceProfilesTool

from .isolated_kicad import KiCadTestCase, drc, undo


class ImpedanceProfiles(KiCadTestCase):
    SCRIPT = "shielding"
    BOARD = "features"

    def saved_classes(self) -> dict:
        board = self.kicad.get_board()
        board.save()
        project = board.get_project()
        with open(os.path.join(project.path, f"{project.name}.kicad_pro"), encoding="utf-8") as file:
            return {c["name"]: c for c in json.load(file)["net_settings"]["classes"]}

    def test_a_class_is_created_and_updated_without_touching_the_rest(self):
        tool = ImpedanceProfilesTool(Host(connect=lambda timeout_ms: self.kicad))
        state = tool.open()
        self.assertEqual([l["id"] for l in state["stackup"] if l["kind"] == "copper"], ["BL_F_Cu", "BL_B_Cu"])
        self.assertTrue(all(l["thickness"] > 0 for l in state["stackup"]))
        default = self.saved_classes()["Default"]

        tool.apply(state["folder"], "First", True, {"trackWidth": 0.3}, "trackWidth", [])
        tool.apply(state["folder"], "DP90", True, {"pairWidth": 0.1725, "pairGap": 0.127}, "pairWidth", [])
        created = self.saved_classes()
        self.assertEqual(created["Default"], default)
        self.assertEqual((created["DP90"]["diff_pair_width"], created["DP90"]["diff_pair_gap"]), (0.1725, 0.127))
        self.assertEqual((created["First"]["priority"], created["DP90"]["priority"]), (0, 1))
        # Without its own value, the net class follows Default.
        self.assertNotIn("track_width", created["DP90"])

        tool.apply(state["folder"], "DP90", False, {"pairGap": 0.15, "clearance": 0.21}, "pairWidth", [])
        self.assertEqual(self.saved_classes()["DP90"], {**created["DP90"], "diff_pair_gap": 0.15, "clearance": 0.21})

    def test_the_routed_tracks_of_the_class_change_and_one_undo_brings_them_back(self):
        tool = ImpedanceProfilesTool(Host(connect=lambda timeout_ms: self.kicad))
        board = self.kicad.get_board()
        before = tool.tracks("Default", "trackWidth")
        # Two straight segments and an arc of SIG, plus one of VCC.
        self.assertEqual([(g["layer"], g["width"], g["count"]) for g in before], [("BL_F_Cu", 0.25, 4)])
        self.assertAlmostEqual(before[0]["length"], 30 + 30 + 15 + 31.42, places=1)
        changes = [{"layer": "BL_F_Cu", "width": 0.25, "gap": None, "toWidth": 0.3087, "toGap": None}]
        done = tool.apply(board.get_project().path, "Default", False, {"trackWidth": 0.3087}, "trackWidth", changes)
        self.assertEqual(done["resized"], 4)
        self.assertEqual([(g["width"], g["count"]) for g in tool.tracks("Default", "trackWidth")], [(0.3087, 4)])
        undo(self.kicad)
        self.assertEqual(tool.tracks("Default", "trackWidth"), before)


class DifferentialPair(KiCadTestCase):
    SCRIPT = "pairs"
    BOARD = "pair"
    SINGLE_FILE = True

    def test_the_gap_opens_and_one_undo_closes_it(self):
        tool = ImpedanceProfilesTool(Host(connect=lambda timeout_ms: self.kicad))
        board = self.kicad.get_board()

        def groups():
            return [(g["width"], g["gap"], g["count"]) for g in tool.tracks("Default", "pairWidth")]

        folder = board.get_project().path
        # The default clearance is larger than the pair gap.
        tool.apply(folder, "Default", False, {"clearance": 0.1}, "pairWidth", [])
        before = {t.id.value: t.proto.SerializeToString() for t in board.get_tracks()}
        violations = drc(board, "pair-before")
        self.assertNotIn("clearance", violations)
        self.assertEqual(groups(), [(0.2, 0.15, 10)])
        for group in (None, {"layer": "BL_F_Cu", "width": 0.2, "gap": 0.15}):
            self.assertEqual(tool.select("Default", "pairWidth", group), 10)
            self.assertEqual({t.id.value for t in board.get_selection()}, set(before))
        changes = [{"layer": "BL_F_Cu", "width": 0.2, "gap": 0.15, "toWidth": 0.224, "toGap": 0.18}]
        done = tool.apply(folder, "Default", False, {"pairWidth": 0.224}, "pairWidth", changes)
        self.assertEqual((done["resized"], done["stuck"]), (10, 0))
        # The short segments leave the four pads, which do not move.
        self.assertEqual(groups(), [(0.224, 0.18, 10), (0.224, None, 4)])
        self.assertEqual(drc(board, "pair-after"), violations)
        undo(self.kicad)
        self.assertEqual({t.id.value: t.proto.SerializeToString() for t in board.get_tracks()}, before)
