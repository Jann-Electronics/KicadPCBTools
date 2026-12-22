"""The outputs kicad-cli generates, with a fake program in its place. No KiCad needed.

    python -m unittest tests.test_project_exports -v
"""
import json
import os
import sys
import tempfile
import unittest
import zipfile

from host.project_file import FILENAME, OLD_FILES, write_sections
from tests.test_project_exporter import make_snapshot
from tools.project_exporter.config import SECTION, read_config, section_of
from tools.project_exporter.exporter import Exporter
from tools.project_exporter.jobs import Jobs, Source, _batches, fit_scale, read_paper
from tools.project_exporter.kicad_cli import Cancelled, CliError, KiCadCli
from tools.project_exporter.managers.bom_manager import BOMManager
from tools.project_exporter.managers.pnp_manager import PickAndPlaceManager
from tools.project_exporter.managers.project_manager import ProjectManager
from tools.project_exporter.outputs import BOM, KINDS, PNP, check_config, default_config, new_output
from tools.project_exporter.utils.errors import ExportError
from tools.project_exporter.utils.output_path import join_folder

COPPER = ["F.Cu", "In1.Cu", "B.Cu"]
LAYERS = [*COPPER, "F.SilkS", "B.SilkS", "F.Fab", "B.Fab", "Edge.Cuts"]


class FakeCli:
    """Records the calls and writes something to the requested output."""

    def __init__(self, output: str = "", content: str = "x", fails: bool = False):
        self.calls: list[tuple[str, ...]] = []
        self._output = output
        self._content = content
        self._fails = fails

    def run(self, *args: str) -> str:
        self.calls.append(args)
        target = args[args.index("-o") + 1]
        if os.path.isdir(target):
            target = os.path.join(target, "demo.drl" if "drill" in args else "demo-F_Cu.gtl")
        with open(target, "w", encoding="utf-8") as file:
            file.write(self._content)
        if self._fails:
            raise CliError("Last lines.", self._output)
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

    def make(self, kind: str, cli: FakeCli, schematic: str = "demo.kicad_sch", unfilled: int = 0, **options):
        output = new_output(kind, COPPER)
        output["options"].update(options)
        source = Source(board="demo.kicad_pcb", schematic=schematic, layers=LAYERS, copper=COPPER, unfilled=unfilled)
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
        printed = "Encontradas 0 infracciones\nSe encontraron 1 elementos\nSe encontraron 3 problemas\nInforme guardado a demo.rpt\n"
        report = "** Found 0 DRC violations **\n** Found 1 unconnected pads **\n** Found 3 Footprint errors **\n"
        self.assertEqual(self.make("drc", FakeCli(printed, report)).notes, ["1 unconnected item.", "3 schematic parity issues."])
        data = json.dumps({"violations": [{}, {}], "unconnected_items": [], "schematic_parity": []})
        self.assertEqual(self.make("drc", FakeCli(printed, data), format="json").notes, ["2 violations."])
        self.assertEqual(self.make("erc", FakeCli("", " ** ERC messages: 44  Errors 0  Warnings 44\n")).notes, ["44 violations."])
        data = json.dumps({"sheets": [{"violations": [{}]}, {"violations": []}]})
        self.assertEqual(self.make("erc", FakeCli("", data), format="json").notes, ["1 violation."])

    def test_drc_says_when_the_schematic_was_not_compared(self):
        made = self.make("drc", FakeCli("Found 0 violations\nFound 0 unconnected items\nSaved DRC Report to C:/tmp 1/demo.rpt\n"))
        self.assertIn("not compared", made.notes[0])

    def test_step_with_an_error_code_is_kept_only_if_complete(self):
        text = "Cannot use VRML models.\nArchivo no encontrado: ${LIB}/R 1.step\nSTEP file 'demo.step' created."
        made = self.make("model-3d", FakeCli(text, "ISO\nEND-ISO-10303-21;\n", fails=True))
        self.assertIn("VRML", made.notes[0])
        self.assertIn("R 1.step", made.notes[1])
        self.assertNotIn("demo.step", made.notes[1])
        with self.assertRaises(ExportError):
            self.make("model-3d", FakeCli(text, "ISO\n", fails=True))

    def test_zones_without_fill(self):
        cli = FakeCli()
        self.assertEqual(self.make("gerbers", cli, unfilled=2, layers=LAYERS).notes, [])
        self.assertIn("--check-zones", cli.calls[0])
        with tempfile.TemporaryDirectory() as self.temp.name:
            cli = FakeCli()
            self.assertIn("2 zones", self.make("gerbers", cli, unfilled=2, layers=LAYERS, refill=False).notes[0])
            self.assertNotIn("--check-zones", cli.calls[0])

    def test_the_model_only_needs_the_fill_with_copper(self):
        self.assertEqual(self.make("model-3d", FakeCli(), unfilled=2).notes, [])
        self.assertIn("1 zone has", self.make("model-3d", FakeCli(), unfilled=1, copper=True).notes[0])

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
        write_sections(self.folder, {SECTION: section_of(config)})
        self.assertEqual(read_config(self.folder, self.managers(), ["F.Cu"]), config)

    def test_newer_version_is_not_loaded(self):
        with open(os.path.join(self.folder, OLD_FILES[SECTION]), "w", encoding="utf-8") as file:
            json.dump({"version": 2, "base": "", "outputs": []}, file)
        with self.assertRaises(Exception) as caught:
            read_config(self.folder, self.managers(), COPPER)
        self.assertIn("version 2", str(caught.exception))

    def test_default_columns_give_a_table(self):
        bom = BOMManager(self.project)
        bom.use_default_columns()
        self.assertEqual(bom.get_table_data().headers, ["Qty", "Reference", "Value", "Footprint"])
        self.assertFalse(os.path.exists(os.path.join(self.folder, FILENAME)))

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

    def test_loose_gerbers_need_their_own_folder(self):
        first = new_output("gerbers", COPPER)
        first["options"]["zip"] = False
        second = {**first, "id": "gerbers-2", "file": "other"}
        with self.assertRaises(ExportError) as caught:
            self.export([first, second], {})
        self.assertIn("same files in", str(caught.exception))

    def test_leftover_gerbers_are_named(self):
        names = ["demo-F_Cu.gtl", "demo-In1_Cu.g1", "demo-job.gbrjob", "demo.drl", "demo.glb", "demo-notes.txt", "demo2-F_Cu.gtl"]
        for name in names:
            open(os.path.join(self.folder, name), "w").close()
        exporter = Exporter(self.project, Source("", "", LAYERS, COPPER), {}, lambda step: True)
        note, = exporter._leftovers(self.folder, [os.path.join(self.folder, "demo-F_Cu.gtl")])
        self.assertTrue(note.endswith(": demo-In1_Cu.g1, demo-job.gbrjob, demo.drl."), note)

    def test_a_revision_with_a_slash_is_one_folder(self):
        self.project._snapshot.revision = "1.0/2"
        exporter = Exporter(self.project, Source("", "", LAYERS, COPPER), {}, lambda step: True)
        target = exporter.target("${REVISION}", new_output("drc", COPPER))
        self.assertEqual(target, os.path.join(self.folder, "1.0_2", "reports", "demo-drc.rpt"))

    def test_cancelling_reports_every_output(self):
        results = self.export([new_output(BOM, COPPER), new_output("drc", COPPER)], {BOM: lambda: "x"}, lambda step: False)
        self.assertEqual([r["error"] for r in results], ["Cancelled.", "Cancelled."])


if __name__ == "__main__":
    unittest.main()
