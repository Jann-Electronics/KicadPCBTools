"""The file of the project and what is brought from another one. No KiCad needed."""
import json
import os
import tempfile
import unittest
from types import SimpleNamespace

from host.errors import UserError
from host.project_file import FILENAME, OLD_FILES, has_section, read_section, write_sections
from tests.test_impedance_profiles import PROFILE
from tools.board_rotate.home import Saved, read_saved, write_saved
from tools.impedance_profiles.storage import read_profiles, write_profiles
from tools.project_exporter.config import SECTION as OUTPUTS
from tools.project_exporter.config import section_of
from tools.project_exporter.outputs import default_config
from tools.project_import import ImportTool, join


def same(data):
    return data


class FolderTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix="pcbt-test-")
        self.addCleanup(folder.cleanup)
        self.folder = os.path.join(folder.name, "own")
        self.source = os.path.join(folder.name, "other")
        os.mkdir(self.folder)
        os.mkdir(self.source)

    def write(self, name: str, content: str, folder: str = "") -> str:
        path = os.path.join(folder or self.folder, name)
        with open(path, "w", encoding="utf-8") as file:
            file.write(content)
        return path


class SectionTests(FolderTest):
    def test_sections_share_a_file(self):
        self.assertEqual(read_section(self.folder, "bom", same), [])
        write_sections(self.folder, {"bom": {"a": 1}})
        write_sections(self.folder, {"via-stitching": {"b": 2}})
        self.assertEqual(os.listdir(self.folder), [FILENAME])
        self.assertEqual(read_section(self.folder, "bom", same), {"a": 1})
        self.assertEqual(read_section(self.folder, "via-stitching", same), {"b": 2})

    def test_the_old_file_is_read_until_the_section_exists_and_is_never_changed(self):
        old = self.write(OLD_FILES["bom"], '{"old": 1}')
        write_sections(self.folder, {"via-stitching": {}})
        self.assertEqual(read_section(self.folder, "bom", same), {"old": 1})
        self.assertFalse(has_section(self.folder, "bom"))
        write_sections(self.folder, {"bom": {"new": 1}})
        self.assertEqual(read_section(self.folder, "bom", same), {"new": 1})
        with open(old, encoding="utf-8") as file:
            self.assertEqual(file.read(), '{"old": 1}')

    def test_a_damaged_file_is_not_overwritten(self):
        for content in ("{", "[]", "{}", '{"version": 2, "tools": {}}'):
            with self.subTest(content):
                path = self.write(FILENAME, content)
                with self.assertRaises(UserError):
                    read_section(self.folder, "bom", same)
                with self.assertRaises(UserError):
                    write_sections(self.folder, {"bom": {}})
                with open(path, encoding="utf-8") as file:
                    self.assertEqual(file.read(), content)


class ImportTests(FolderTest):
    def setUp(self):
        super().setUp()
        board = SimpleNamespace(document=SimpleNamespace(project=SimpleNamespace(path=self.folder)))
        dialogs = SimpleNamespace(folder=lambda _start: self.source)
        self.tool = ImportTool(SimpleNamespace(get_board=lambda: board, dialogs=dialogs))

    def run_import(self, *ids: str) -> dict[str, dict]:
        return {result["id"]: result for result in self.tool.run(self.folder, self.source, list(ids))}

    def test_lists_only_what_there_is(self):
        with self.assertRaises(UserError):
            self.tool.find()
        write_profiles(self.source, [PROFILE])
        self.write(OLD_FILES["bom"], json.dumps({"version": 2, "grouped_by": "MPN", "parameters": [
            {"field": "Reference", "rename": ""}, {"field": "MPN", "rename": "Part"}]}), self.source)
        self.write(OLD_FILES["pick-and-place"], "{", self.source)
        write_sections(self.folder, {"bom": {"version": 2}})
        parts = {part["id"]: part for part in self.tool.find()["parts"]}
        self.assertEqual(set(parts), {"bom", "pnp", "profiles"})
        self.assertEqual((parts["bom"]["detail"], parts["bom"]["replaces"]), ("Reference, Part. Grouped by MPN", True))
        self.assertTrue(parts["pnp"]["error"])
        self.assertEqual((parts["profiles"]["detail"], parts["profiles"]["replaces"]), (PROFILE["name"], False))

    def test_outputs_replace_and_the_rest_stays(self):
        config = {**default_config(["F.Cu", "B.Cu"]), "base": "release"}
        write_sections(self.source, {OUTPUTS: section_of(config)})
        write_sections(self.folder, {"bom": {"version": 2}})
        self.assertEqual(self.run_import("outputs")["outputs"]["done"], "imported")
        self.assertEqual(read_section(self.folder, OUTPUTS, same), section_of(config))
        self.assertEqual(read_section(self.folder, "bom", same), {"version": 2})

    def test_profiles_are_added_once(self):
        write_profiles(self.folder, [PROFILE])
        write_profiles(self.source, [PROFILE, {**PROFILE, "target": 100}])
        self.assertEqual(self.run_import("profiles")["profiles"]["done"], "1 added, 1 already here")
        own, added = read_profiles(self.folder)
        self.assertEqual((own, added["name"], added["target"]), (PROFILE, PROFILE["name"] + " (2)", 100))
        self.assertNotEqual(added["id"], PROFILE["id"])
        self.assertEqual(self.run_import("profiles")["profiles"]["done"], "1 added, 1 already here")

    def test_views_do_not_bring_the_home(self):
        write_saved(self.folder, Saved(home={"a": 10}))
        write_saved(self.source, Saved(views=[{"name": "USB", "angle": 30.0}], home={"z": 5}))
        self.run_import("views")
        saved = read_saved(self.folder)
        self.assertEqual((saved.views, saved.home), ([{"name": "USB", "angle": 30.0}], {"a": 10}))

    def test_the_same_folder_and_another_project_are_refused(self):
        with self.assertRaises(UserError):
            self.tool.run(self.source, self.source, ["bom"])
        self.source = self.folder
        with self.assertRaises(UserError):
            self.tool.find()

    def test_join_keeps_what_is_there(self):
        own = [{"id": "1", "name": "A", "x": 1}, {"id": "2", "name": "A (2)", "x": 2}]
        joined = join(own, [{"id": "3", "name": "A", "x": 3}])
        self.assertEqual(joined, [*own, {"id": "3", "name": "A (3)", "x": 3}])


if __name__ == "__main__":
    unittest.main()
