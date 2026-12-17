"""Full Project Exporter: the tool against a real KiCad and kicad-cli."""
import json
import os
import tempfile
import zipfile

from host.bridge import Bridge
from host.session import Host, NoDialogs
from kipy.geometry import Vector2
from tools import TOOLS

from .isolated_kicad import KiCadTestCase


class Dialogs(NoDialogs):
    answer = ""

    def folder(self, *_) -> str:
        return self.answer

    open_json = save_json = open_file = folder


class ProjectExportTests(KiCadTestCase):
    SCRIPT = "fabrication"
    BOARD = "demo"

    def setUp(self):
        self.dialogs = Dialogs()
        self.bridge = Bridge(Host(self.dialogs, lambda **_: self.kicad), TOOLS)
        self.folder = os.path.dirname(self.session.board_path)
        self.state = self.call("open")

    def call(self, command: str, **args):
        answer = self.bridge.call("project-exporter", command, args)
        self.assertNotIn("error", answer)
        return answer["value"]

    def export(self, config: dict, *ids: str, save: bool = False) -> dict:
        answer = self.call("export", config=config, ids=list(ids), names={i: i for i in ids}, save=save)
        return {**answer, "results": {result["id"]: result for result in answer["results"]}}

    def test_1_first_time(self):
        self.assertFalse(self.state["hasSchematic"])
        self.assertFalse(self.state["unsaved"])
        ids = [output["id"] for output in self.state["config"]["outputs"]]
        self.assertEqual(ids, ["layers-pdf", "views-3d", "gerbers", "bom", "pnp", "model-3d", "drc"])
        self.assertEqual(self.state["bom"]["headers"], ["Qty", "Reference", "Value", "Footprint"])
        self.assertEqual([layer["name"] for layer in self.state["layers"]][:2], ["F.Cu", "B.Cu"])

    def test_2_every_board_output_writes_its_file(self):
        config = self.state["config"]
        present = {output["kind"] for output in config["outputs"]}
        config["outputs"] += [output for kind, output in self.state["kinds"].items() if kind not in present]
        config["base"] = "release/${REVISION}"
        answer = self.export(config, *(output["id"] for output in config["outputs"]), save=True)
        results = answer["results"]
        missing = {i for i, result in results.items() if result["error"]}
        self.assertEqual(missing, {"schematic-pdf", "netlist", "erc"}, results)
        for result in results.values():
            for path in result["files"]:
                self.assertTrue(path.startswith(os.path.join(self.folder, "release", "B")), path)
                self.assertGreater(os.path.getsize(path), 0, path)
        with zipfile.ZipFile(results["gerbers"]["files"][0]) as archive:
            self.assertIn("demo.drl", archive.namelist())
        self.assertEqual(answer["warning"], "")
        self.assertEqual(self.call("open")["config"], config)
        with open(os.path.join(self.folder, "bom_config.json"), encoding="utf-8") as file:
            self.assertEqual(json.load(file)["output"]["path"], "release/${REVISION}/assembly")

    def test_3_unsaved_board(self):
        board = self.kicad.get_board()
        board.save()
        self.assertFalse(self.call("check")["unsaved"])
        footprint = next(f for f in board.get_footprints() if f.reference_field.text.value == "R1")
        before = footprint.position
        footprint.position = Vector2.from_xy(before.x + 1_000_000, before.y)
        board.update_items([footprint])
        config = self.state["config"]
        answer = self.export(config, "gerbers", "pnp")
        self.assertEqual(answer["results"], {})
        self.assertTrue(answer["state"]["unsaved"])
        self.assertEqual(self.export(config, "pnp")["results"]["pnp"]["error"], "")
        answer = self.export(config, "gerbers", "pnp", save=True)
        self.assertEqual([result["error"] for result in answer["results"].values()], ["", ""])
        self.assertFalse(answer["state"]["unsaved"])

    def test_4_folders_are_written_relative_to_the_project(self):
        os.makedirs(os.path.join(self.folder, "outputs", "doc"), exist_ok=True)
        cases = [
            (os.path.join(self.folder, "outputs", "doc"), False, "doc"),
            (os.path.join(self.folder, "outputs"), False, ""),
            (self.folder, False, "${KIPRJMOD}"),
            (os.path.dirname(self.folder), False, os.path.dirname(self.folder)),
            (os.path.join(self.folder, "outputs"), True, "outputs"),
            ("", False, None),
        ]
        for answer, is_base, expected in cases:
            with self.subTest(answer=answer, is_base=is_base):
                self.dialogs.answer = answer
                self.assertEqual(self.call("pick_folder", base="outputs", current="doc", is_base=is_base), expected)

    def test_5_broken_configuration_is_not_overwritten(self):
        path = os.path.join(self.folder, "project_export.json")
        with open(path, "w", encoding="utf-8") as file:
            file.write("{ broken")
        try:
            state = self.call("open")
            self.assertEqual(len(state["warnings"]), 1)
            self.export(state["config"], "bom")
            with open(path, encoding="utf-8") as file:
                self.assertEqual(file.read(), "{ broken")
            self.call("save", config=state["config"])
            self.assertEqual(self.call("open")["warnings"], [])
        finally:
            os.remove(path)

    def test_6_configuration_of_another_project(self):
        config = self.state["config"]
        config["base"] = "fab"
        self.call("set_field", row=0, show=True, rename="Designator")
        with tempfile.TemporaryDirectory(prefix="pcbt-e2e-") as other:
            self.dialogs.answer = os.path.join(other, "bom_config")
            self.assertEqual(self.call("export_table_config", file="bom", config=config), self.dialogs.answer + ".json")
            self.call("set_field", row=0, show=True, rename="")
            self.dialogs.answer = other
            copied = self.call("copy_config")
            self.assertIn("Designator", copied["bom"]["headers"])
            folders = {output["id"]: output["folder"] for output in copied["config"]["outputs"]}
            self.assertEqual(folders["bom"], "${KIPRJMOD}/fab/assembly")
            self.call("set_field", row=0, show=True, rename="")
            self.dialogs.answer = os.path.join(other, "bom_config.json")
            imported = self.call("import_table_config", file="bom")
            self.assertIn("Designator", imported["headers"])
            self.assertEqual(imported["format"], "csv")
            self.dialogs.answer = ""
            self.assertIsNone(self.call("copy_config"))
