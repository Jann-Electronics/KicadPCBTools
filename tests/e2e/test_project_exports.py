"""Full Project Exporter: the tool against a real KiCad and kicad-cli."""
import json
import os
import zipfile

from host.bridge import Bridge
from host.project_file import FILENAME, OLD_FILES
from host.session import Host, NoDialogs
from kipy.geometry import Vector2
from tools import TOOLS

from .isolated_kicad import KiCadTestCase


class Dialogs(NoDialogs):
    answer = ""

    def folder(self, *_) -> str:
        return self.answer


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
        answer = self.call("export", folder=self.state["folder"], config=config, ids=list(ids), names={i: i for i in ids}, save=save)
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
        with open(os.path.join(self.folder, FILENAME), encoding="utf-8") as file:
            self.assertEqual(set(json.load(file)["tools"]), {"project-exporter", "bom", "pick-and-place"})
        self.assertFalse(any(os.path.exists(os.path.join(self.folder, name)) for name in OLD_FILES.values()))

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

    def test_5_a_damaged_file_is_not_overwritten(self):
        path = os.path.join(self.folder, FILENAME)
        with open(path, "w", encoding="utf-8") as file:
            file.write("{ broken")
        try:
            state = self.call("open")
            self.assertEqual(len(state["warnings"]), 1)
            self.assertIn(FILENAME, self.export(state["config"], "bom")["warning"])
            with open(path, encoding="utf-8") as file:
                self.assertEqual(file.read(), "{ broken")
        finally:
            os.remove(path)

    def test_6_changes_are_kept_and_an_old_damaged_file_is_no_obstacle(self):
        old = os.path.join(self.folder, OLD_FILES["bom"])
        with open(old, "w", encoding="utf-8") as file:
            file.write("{ broken")
        try:
            state = self.call("open")
            self.assertEqual(len(state["warnings"]), 1)
            self.call("set_field", row=0, show=True, rename="Designator")
            self.call("save", folder=state["folder"], config={**state["config"], "base": "fab"})
            again = self.call("open")
            self.assertEqual((again["warnings"], again["config"]["base"]), ([], "fab"))
            self.assertIn("Designator", again["bom"]["headers"])
            with open(old, encoding="utf-8") as file:
                self.assertEqual(file.read(), "{ broken")
        finally:
            os.remove(old)
