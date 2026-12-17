"""Reading over IPC against a real KiCad, compared with make_snapshot() in tests/test_project_exporter.py and with kicad-cli."""
import csv
import os
import shutil
import subprocess
import tempfile
import unittest

from tests.test_project_exporter import make_snapshot
from tools.project_exporter.managers.board_reader import read_board
from tools.project_exporter.managers.bom_manager import BOMManager
from tools.project_exporter.managers.pnp_manager import PickAndPlaceManager
from tools.project_exporter.managers.project_manager import ProjectManager

from .isolated_kicad import ENABLED, KICAD_BIN, IsolatedKiCad, KiCadTestCase


class DemoBoardTests(KiCadTestCase):
    SCRIPT = "fabrication"
    BOARD = "demo"

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.board_path = cls.session.board_path
        cls.snapshot = read_board(cls.kicad.get_board())

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="pcbt-e2e-")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_project_metadata(self):
        s = self.snapshot
        self.assertEqual(os.path.normcase(s.project_path), os.path.normcase(os.path.dirname(self.board_path)))
        self.assertEqual((s.project_name, s.filename), ("demo", "demo.kicad_pcb"))
        self.assertEqual((s.title, s.company, s.revision), ("Demo", "ACME", "B"))
        self.assertEqual((s.origins.grid.x, s.origins.grid.y), (50.0, 50.0))
        self.assertEqual((s.origins.drill.x, s.origins.drill.y), (100.0, 100.0))

    def test_matches_hand_made_snapshot(self):
        """The board read over IPC is the one the manager tests use."""
        expected = {c.fields["Reference"]: c for c in make_snapshot(os.path.dirname(self.board_path)).components.values()}
        actual = {c.fields["Reference"]: c for c in self.snapshot.components.values()}
        self.assertEqual(set(actual), set(expected))
        for ref, comp in actual.items():
            exp = expected[ref]
            self.assertEqual(comp.attributes, exp.attributes, ref)
            self.assertEqual(comp.position.bottom, exp.position.bottom, ref)
            self.assertAlmostEqual(comp.position.x, exp.position.x, places=6, msg=ref)
            self.assertAlmostEqual(comp.position.y, exp.position.y, places=6, msg=ref)
            self.assertAlmostEqual(comp.position.angle.degrees, exp.position.angle.degrees, places=6, msg=ref)
            for name in ("Reference", "Value", "Footprint", "MPN"):
                self.assertEqual(comp.fields.get(name), exp.fields.get(name), f"{ref}.{name}")

    def test_pnp_matches_kicad_cli(self):
        out = os.path.join(self.tmp, "native.csv")
        subprocess.run(
            [os.path.join(KICAD_BIN, "kicad-cli.exe"), "pcb", "export", "pos", "--format", "csv", "--units", "mm",
             "--side", "both", "--use-drill-file-origin", "--exclude-dnp", "--output", out, self.board_path],
            check=True, capture_output=True,
        )
        with open(out, encoding="utf-8") as f:
            native = {row["Ref"]: row for row in csv.DictReader(f)}

        pnp = PickAndPlaceManager(ProjectManager(self.snapshot))
        ours = {row[0]: row for row in pnp.get_table_data().components}
        self.assertEqual(set(ours), set(native))
        for ref, row in ours.items():
            n = native[ref]
            self.assertAlmostEqual(float(row[2]), float(n["PosX"]), places=4, msg=ref)
            self.assertAlmostEqual(float(row[3]), float(n["PosY"]), places=4, msg=ref)
            self.assertAlmostEqual(float(row[4]), float(n["Rot"]), places=3, msg=ref)
            self.assertEqual(row[5].lower(), n["Side"].lower(), msg=ref)

    def test_bom_file_from_live_board(self):
        project = ProjectManager(self.snapshot)
        bom = BOMManager(project)
        for item in bom.get_available_fields():
            if item.parameter in ("Reference", "Value"):
                bom.modify_item_from_config_table(item.index, True, "")
        bom.set_output_path(self.tmp)
        bom.set_output_name("${PROJECTNAME}-${REVISION}")
        path = bom.generate_file()
        self.assertEqual(os.path.basename(path), "demo-B.csv")
        with open(path, encoding="utf-8-sig") as f:
            refs = [row[1] for row in list(csv.reader(f))[1:]]
        self.assertEqual(refs, ["C1", "C2", "H1", "J1", "R1", "R2", "R10", "Z1"])

    def test_reading_again_sees_unsaved_changes(self):
        """What "Reload board" does: the API returns the editor state, not the file."""
        board = self.kicad.get_board()
        title_block = board.get_title_block_info()
        original = title_block.revision
        title_block.revision = "C"
        board.set_title_block_info(title_block)
        try:
            self.assertEqual(read_board(self.kicad.get_board()).revision, "C")
        finally:
            title_block.revision = original
            board.set_title_block_info(title_block)


class UnsavedBoardTests(unittest.TestCase):
    def test_new_board_has_no_project_folder(self):
        if not ENABLED:
            self.skipTest("PCB_TOOLS_E2E is not 1")
        session = IsolatedKiCad(None)
        kicad = session.start()
        try:
            snapshot = read_board(kicad.get_board())
        finally:
            session.stop()
        self.assertEqual((snapshot.project_path, snapshot.filename), ("", ""))
        self.assertEqual(ProjectManager(snapshot).get_config_path("x.json"), "")


if __name__ == "__main__":
    unittest.main()
