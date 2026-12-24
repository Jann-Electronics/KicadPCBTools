"""The settings of an earlier version."""
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from host.app_tool import AppTool
from host.session import Settings


class CarriedRefill(unittest.TestCase):

    def open(self, folder, saved=None):
        if saved is not None:
            (Path(folder) / "settings.json").write_text(json.dumps(saved), encoding="utf-8")
        host = SimpleNamespace(kicad=SimpleNamespace(get_plugin_settings_path=lambda _id: folder))
        host.settings = Settings(host)
        return AppTool(host)

    def test_off_in_one_tool_is_off_in_all_and_it_is_said_until_something_is_chosen(self):
        with tempfile.TemporaryDirectory() as folder:
            app = self.open(folder, {"vias": {"via-stitching": {"refill": False}}})
            self.assertEqual((app.refill(), app.refill_notice()), ("none", True))
            app.set_theme("dark")
            app = self.open(folder)
            self.assertEqual((app.refill(), app.refill_notice()), ("none", True))
            app.set_refill("none")
            app = self.open(folder)
            self.assertEqual((app.refill(), app.refill_notice()), ("none", False))

    def test_nothing_to_say_if_it_was_on_or_there_is_nothing_saved(self):
        for saved in ({}, {"vias": {"via-stitching": {"refill": True}}, "zoneRounding": {"refill": True}}):
            with self.subTest(saved), tempfile.TemporaryDirectory() as folder:
                app = self.open(folder, saved)
                self.assertEqual((app.refill(), app.refill_notice()), ("all", False))


class OnTop(unittest.TestCase):
    def test_the_window_changes_and_it_is_remembered(self):
        with tempfile.TemporaryDirectory() as folder:
            asked = []
            host = SimpleNamespace(kicad=SimpleNamespace(get_plugin_settings_path=lambda _id: folder),
                                   dialogs=SimpleNamespace(keep_on_top=asked.append))
            host.settings = Settings(host)
            app = AppTool(host)
            self.assertTrue(app.on_top())
            app.set_on_top(False)
            self.assertEqual(asked, [False])
            self.assertFalse(Settings(host)["onTop"])


class Saving(unittest.TestCase):
    def test_a_write_cut_half_way_keeps_what_was_saved(self):
        def cut(_data, file, **_options):
            file.write('{"theme":')
            raise OSError("cut")

        with tempfile.TemporaryDirectory() as folder:
            host = SimpleNamespace(kicad=SimpleNamespace(get_plugin_settings_path=lambda _id: folder))
            Settings(host).update(theme="dark")
            with mock.patch("host.project_file.json.dump", cut):
                Settings(host).update(theme="light")
            self.assertEqual(Settings(host)["theme"], "dark")


if __name__ == "__main__":
    unittest.main()
