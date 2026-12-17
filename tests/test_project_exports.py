"""The outputs kicad-cli generates, with a fake program in its place. No KiCad needed.

    python -m unittest tests.test_project_exports -v
"""
import json
import os
import sys
import tempfile
import unittest
import zipfile

from tests.test_project_exporter import make_snapshot
from tools.project_exporter.config import FILENAME, read_config, write_config
from tools.project_exporter.exporter import Exporter
from tools.project_exporter.jobs import Jobs, Source, _batches, fit_scale, read_paper
from tools.project_exporter.kicad_cli import Cancelled, KiCadCli
from tools.project_exporter.managers.bom_manager import BOMManager
from tools.project_exporter.managers.pnp_manager import PickAndPlaceManager
from tools.project_exporter.managers.project_manager import ProjectManager
from tools.project_exporter.models.configs import BOM_CONFIG_FILENAME
from tools.project_exporter.outputs import BOM, KINDS, PNP, check_config, default_config, new_output
from tools.project_exporter.utils.errors import ExportError
from tools.project_exporter.utils.output_path import join_folder

COPPER = ["F.Cu", "In1.Cu", "B.Cu"]
LAYERS = [*COPPER, "F.SilkS", "B.SilkS", "F.Fab", "B.Fab", "Edge.Cuts"]


class FakeCli:
    """Records the calls and writes something to the requested output."""

    def __init__(self, output: str = ""):
        self.calls: list[tuple[str, ...]] = []
        self._output = output

    def run(self, *args: str) -> str:
        self.calls.append(args)
        target = args[args.index("-o") + 1]
        if os.path.isdir(target):
            target = os.path.join(target, "demo.drl" if "drill" in args else "demo-F_Cu.gtl")
        with open(target, "w", encoding="utf-8") as file:
            file.write("x")
        return self._output


def page(*layers: str, mirror: bool = False) -> dict:
    return {"name": "-".join(layers), "layers": list(layers), "mirror": mirror}


class OutputTests(unittest.TestCase):
    def test_every_kind_is_valid_as_it_comes(self):
        config = {"base": "outputs", "outputs": [new_output(kind, COPPER) for kind in KINDS]}
        self.assertEqual(check_config(json.loads(json.dumps(config))), config)

    def test_default_pages_follow_the_copper_of_the_board(self):
        pages = new_output("layers-pdf", COPPER)["options"]["pages"]
        self.assertEqual([p["name"] for p in pages],
                         ["Assembly top", "Assembly bottom", "Top copper", "Inner copper 1", "Bottom copper"])
        self.assertEqual([p["mirror"] for p in pages], [False, True, False, False, True])

    def test_a_missing_option_takes_its_default(self):
        config = check_config({"outputs": [{"kind": "gerbers", "options": {"layers": ["F.Cu"]}}]})
        self.assertEqual(config["base"], "outputs")
        self.assertTrue(config["outputs"][0]["options"]["zip"])

    def test_bad_values_are_rejected(self):
        bad = [
            {"outputs": [{"kind": "nothing"}]},
            {"outputs": [{"kind": "gerbers", "options": {"zip": 1}}]},
            {"outputs": [{"kind": "gerbers", "options": {"drillUnits": "furlong"}}]},
            {"outputs": [{"kind": "layers-pdf", "options": {"pages": [{"name": "a"}]}}]},
            {"outputs": [{"kind": "drc"}, {"kind": "drc"}]},
            {"outputs": [{"kind": "drc", "folder": 3}]},
            {},
        ]
        for data in bad:
            with self.subTest(data=data), self.assertRaises(ValueError):
                check_config(data)


class LayoutTests(unittest.TestCase):
    def test_paper(self):
        self.assertEqual(read_paper('(paper "A3")'), (420, 297))
        self.assertEqual(read_paper('(paper "A4" portrait)'), (210, 297))
        self.assertEqual(read_paper('(paper "User" 100 50)'), (100, 50))

    def test_fit_scale_rounds_down(self):
        self.assertEqual(fit_scale((267, 10), (297, 210)), 1)
        self.assertAlmostEqual(fit_scale((100, 58), (297, 210)), 2)
        self.assertEqual(fit_scale(None, (297, 210)), 1)

    def test_pages_that_differ_in_one_layer_share_a_run(self):
        pages = [page("F.Fab", "F.SilkS"), page("F.Cu", "Edge.Cuts"), page("In1.Cu", "Edge.Cuts"),
                 page("B.Cu", "Edge.Cuts", mirror=True)]
        batches = _batches(pages, LAYERS)
        self.assertEqual([b.pages for b in batches], [[0], [1, 2], [3]])
        for batch in batches:
            self.assertEqual([batch.layers[i] for i in batch.pages], [pages[i]["layers"][0] for i in batch.pages])
            self.assertEqual(len(set(batch.layers)), len(pages))

    def test_more_pages_than_layers(self):
        batches = _batches([page("F.Cu"), page("F.Cu", mirror=True), page("B.Cu")], ["F.Cu", "B.Cu"])
        self.assertEqual(sorted(i for b in batches for i in b.pages), [0, 1, 2])
        self.assertTrue(all(len(b.layers) == 1 and b.first == b.pages[0] for b in batches))


class JobTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="pcbt-test-")
        self.addCleanup(self.temp.cleanup)

    def make(self, kind: str, cli: FakeCli, schematic: str = "demo.kicad_sch", **options):
        output = new_output(kind, COPPER)
        output["options"].update(options)
        source = Source(board="demo.kicad_pcb", schematic=schematic, layers=LAYERS, copper=COPPER)
        return Jobs(cli, source).make(output, "demo", self.temp.name)

    def test_gerbers_and_drills_share_the_origin(self):
        for origin, drill in (("drill", "plot"), ("absolute", "absolute")):
            with self.subTest(origin=origin), tempfile.TemporaryDirectory() as self.temp.name:
                cli = FakeCli()
                made = self.make("gerbers", cli, origin=origin)
                gerbers, drills = cli.calls
                self.assertEqual("--use-drill-file-origin" in gerbers, origin == "drill")
                self.assertEqual(drills[drills.index("--drill-origin") + 1], drill)
                with zipfile.ZipFile(made.files[0][0]) as archive:
                    self.assertEqual(sorted(archive.namelist()), ["demo-F_Cu.gtl", "demo.drl"])

    def test_gerbers_warn_about_missing_copper(self):
        made = self.make("gerbers", FakeCli(), layers=["F.Cu", "B.Cu", "Old.Layer"], zip=False)
        self.assertIn("In1.Cu", made.notes[0])
        self.assertEqual([name for _, name in made.files], ["demo-F_Cu.gtl", "demo.drl"])

    def test_checks_report_what_they_found(self):
        made = self.make("drc", FakeCli("Found 0 violations\nFound 1 unconnected items\nFound 3 schematic parity issues\n"))
        self.assertEqual(made.notes, ["1 unconnected item.", "3 schematic parity issues."])

    def test_without_schematic(self):
        cli = FakeCli()
        with self.assertRaises(ExportError):
            self.make("schematic-pdf", cli, schematic="")
        self.make("drc", cli, schematic="")
        self.assertNotIn("--schematic-parity", cli.calls[0])


class CliTests(unittest.TestCase):
    def test_failure_shows_what_the_program_said(self):
        with self.assertRaises(ExportError) as caught:
            KiCadCli(sys.executable, lambda: False).run("-c", "print('bad layer'); raise SystemExit(1)")
        self.assertEqual(str(caught.exception), "bad layer")

    def test_cancel_stops_the_program(self):
        answers = iter([False, True])
        with self.assertRaises(Cancelled):
            KiCadCli(sys.executable, lambda: next(answers)).run("-c", "import time; time.sleep(60)")


class ProjectTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix="pcbt-test-")
        self.addCleanup(folder.cleanup)
        self.folder = folder.name
        self.project = ProjectManager(make_snapshot(self.folder))

    def managers(self):
        return {BOM: BOMManager(self.project), PNP: PickAndPlaceManager(self.project)}

    def export(self, outputs: list[dict], tables: dict, progress=lambda step: True) -> list[dict]:
        exporter = Exporter(self.project, Source("", "", LAYERS, COPPER), tables, progress)
        return exporter.run("outputs", outputs, {o["id"]: o["id"] for o in outputs}, sys.executable)

    def test_join_folder(self):
        self.assertEqual(join_folder("outputs", "doc"), "outputs/doc")
        self.assertEqual(join_folder("outputs/", ""), "outputs")
        self.assertEqual(join_folder("", "doc"), "doc")
        self.assertEqual(join_folder("outputs", "${KIPRJMOD}/other"), "${KIPRJMOD}/other")

    def test_takes_the_folder_that_bom_already_had(self):
        for path, folder in (("outputs\\bom", "bom"), ("fab\\bom", "${KIPRJMOD}/fab/bom"), ("", "assembly")):
            with self.subTest(path=path):
                managers = self.managers()
                managers[BOM].set_output_path(path)
                outputs = {o["id"]: o for o in read_config(self.folder, managers, COPPER)["outputs"]}
                self.assertEqual(outputs[BOM]["folder"], folder)

    def test_saved_configuration_comes_back(self):
        config = default_config(COPPER)
        config["base"] = "release"
        write_config(self.folder, config)
        self.assertEqual(read_config(self.folder, self.managers(), ["F.Cu"]), config)

    def test_newer_version_is_not_loaded(self):
        with open(os.path.join(self.folder, FILENAME), "w", encoding="utf-8") as file:
            json.dump({"version": 2, "base": "", "outputs": []}, file)
        with self.assertRaises(Exception) as caught:
            read_config(self.folder, self.managers(), COPPER)
        self.assertIn("version 2", str(caught.exception))

    def test_default_columns_give_a_table(self):
        bom = BOMManager(self.project)
        bom.use_default_columns()
        self.assertEqual(bom.get_table_data().headers, ["Qty", "Reference", "Value", "Footprint"])
        self.assertFalse(os.path.exists(os.path.join(self.folder, BOM_CONFIG_FILENAME)))

    def test_one_failure_does_not_stop_the_rest(self):
        def fail():
            raise ExportError("No columns.")

        results = self.export([new_output(BOM, COPPER), new_output(PNP, COPPER)], {BOM: fail, PNP: lambda: "pnp.csv"})
        self.assertEqual([(r["files"], r["error"]) for r in results], [([], "No columns."), (["pnp.csv"], "")])

    def test_two_outputs_cannot_write_the_same_file(self):
        outputs = [new_output("drc", COPPER), {**new_output("erc", COPPER), "file": "${PROJECTNAME}-drc"}]
        with self.assertRaises(ExportError) as caught:
            self.export(outputs, {})
        self.assertIn("same file", str(caught.exception))

    def test_cancelling_reports_every_output(self):
        results = self.export([new_output(BOM, COPPER), new_output("drc", COPPER)], {BOM: lambda: "x"}, lambda step: False)
        self.assertEqual([r["error"] for r in results], ["Cancelled.", "Cancelled."])


if __name__ == "__main__":
    unittest.main()
