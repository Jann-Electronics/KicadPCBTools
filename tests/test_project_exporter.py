"""Manager tests on hand-made boards (BoardSnapshot).

No KiCad needed. With the Python of the plugin's venv,
from the plugin folder:

    python -m unittest tests.test_project_exporter -v

They write to temporary folders; nothing in the repository. Reading the board over
IPC and the comparison with kicad-cli are in test_ipc_e2e.py.
"""

import json
import math
import os
import shutil
import sys
import tempfile
import unittest

sys.dont_write_bytecode = True
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from tools.project_exporter.managers.bom_manager import BOMManager  # noqa: E402
from tools.project_exporter.managers.pnp_manager import PickAndPlaceManager  # noqa: E402
from tools.project_exporter.managers.project_manager import ProjectManager  # noqa: E402
from tools.project_exporter.models.board import BoardSnapshot  # noqa: E402
from tools.project_exporter.models.components import (  # noqa: E402
    MOUNTING_SMD, MOUNTING_THROUGH_HOLE, Angle, Attributes, Component, Position,
)
from tools.project_exporter.models.configs import BOM_CONFIG_FILENAME, PNP_CONFIG_FILENAME  # noqa: E402
from tools.project_exporter.models.origin import ORIGIN_DRILL, ORIGIN_GRID, BoardOrigins, Coordinates  # noqa: E402
from tools.project_exporter.models.table_data import TableData  # noqa: E402
from tools.project_exporter.utils.errors import ExportError  # noqa: E402
from tools.project_exporter.utils.table_data_exporter import export_table  # noqa: E402


def component(ref, value, x, y, rot=0.0, smd=True, bottom=False, dnp=False,
              ex_bom=False, ex_pos=False, footprint="R_0402", fields=None) -> Component:
    all_fields = {"Reference": ref, "Value": value, "Datasheet": "", "Description": "", "Footprint": footprint}
    all_fields.update(fields or {})
    return Component(
        fields=all_fields,
        position=Position(x=x, y=y, angle=Angle(rot, math.radians(rot)), bottom=bottom),
        attributes=Attributes(
            do_not_populate=dnp, exclude_from_bom=ex_bom, exclude_from_position_files=ex_pos,
            mounting_style=MOUNTING_SMD if smd else MOUNTING_THROUGH_HOLE,
        ),
    )


def make_snapshot(directory: str, saved: bool = True) -> BoardSnapshot:
    """The same board as tests/e2e_make_board.py."""
    components = [
        component("R1", "10k", 110, 90, fields={"MPN": "RC0402-10K"}),
        component("R10", "10k", 125, 90, fields={"MPN": "RC0402-10K"}),
        component("R2", "10k", 120, 90, footprint="R_0603", fields={"MPN": "RC0603-10K"}),
        component("R3", "1k", 130, 90, dnp=True),
        component("FID1", "Fiducial", 140, 90, ex_bom=True),      # placed, not bought
        component("H1", "MountingHole", 150, 90, ex_pos=True),    # not placed
        component("C1", "100nF", 160, 90, rot=90.0, bottom=True),
        component("C2", "4.7µF", 170, 90, footprint="C_0805"),
        component("J1", "Conn", 180, 90, smd=False, footprint="Conn"),
        component("Z1", "Origin", 100, 100),                      # right on the drill origin
    ]
    snapshot = BoardSnapshot(
        title="Demo", company="ACME", revision="B",
        origins=BoardOrigins(grid=Coordinates(50.0, 50.0), drill=Coordinates(100.0, 100.0)),
        components={f"uuid-{i}": c for i, c in enumerate(components)},
    )
    if saved:
        snapshot.project_path = directory
        snapshot.project_name = "demo"
        snapshot.filename = "demo.kicad_pcb"
    return snapshot


class ManagerTestCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="pcbt-test-")
        self.snapshot = make_snapshot(self.tmp)
        self.project = ProjectManager(self.snapshot)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def pnp_rows(self, pnp):
        return {row[0]: row for row in pnp.get_table_data().components}

    def bom_with_columns(self, *names):
        bom = BOMManager(self.project)
        for item in bom.get_available_fields():
            if item.parameter in names:
                bom.modify_item_from_config_table(item.index, True, "")
        return bom

    def write_json(self, name, data):
        path = os.path.join(self.tmp, name)
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f)
        return path


class ProjectManagerTests(ManagerTestCase):
    def test_fields_default_first_then_alphabetical(self):
        self.assertEqual(self.project.get_all_unique_fields(),
                         ["Reference", "Value", "Datasheet", "Footprint", "Description", "MPN"])

    def test_config_path_empty_for_unsaved_board(self):
        project = ProjectManager(make_snapshot(self.tmp, saved=False))
        self.assertEqual(project.get_config_path(BOM_CONFIG_FILENAME), "")


class PickAndPlaceTests(ManagerTestCase):
    def test_origins_are_not_swapped(self):
        pnp = PickAndPlaceManager(self.project)

        pnp.set_selected_origin(ORIGIN_GRID)          # (50, 50)
        r1 = self.pnp_rows(pnp)["R1"]                 # at (110, 90); Y up
        self.assertEqual((r1[2], r1[3]), ("60.00000", "-40.00000"))

        pnp.set_selected_origin(ORIGIN_DRILL)         # (100, 100)
        r1 = self.pnp_rows(pnp)["R1"]
        self.assertEqual((r1[2], r1[3]), ("10.00000", "10.00000"))

    def test_default_is_drill_origin_with_y_up(self):
        pnp = PickAndPlaceManager(self.project)
        self.assertEqual(pnp.get_selected_origin(), ORIGIN_DRILL)
        self.assertFalse(pnp.get_invert_y())

    def test_uses_exclude_from_position_files_not_bom(self):
        rows = self.pnp_rows(PickAndPlaceManager(self.project))
        self.assertNotIn("H1", rows)   # Exclude from position files
        self.assertIn("FID1", rows)    # Exclude from BOM: still placed
        self.assertNotIn("R3", rows)   # DNP excluded by default

    def test_smd_only_and_side(self):
        pnp = PickAndPlaceManager(self.project)
        self.assertEqual(self.pnp_rows(pnp)["C1"][5], "Bottom")
        pnp.set_smd_only(True)
        self.assertNotIn("J1", self.pnp_rows(pnp))

    def test_warns_when_the_gerbers_have_another_origin(self):
        pnp = PickAndPlaceManager(self.project)
        self.assertEqual(pnp.get_notes(gerbers_from_drill=True), [])
        self.assertIn("page corner", pnp.get_notes(gerbers_from_drill=False)[0])
        pnp.set_selected_origin(ORIGIN_GRID)
        self.assertIn("drill/place", pnp.get_notes(gerbers_from_drill=True)[0])

    def test_the_total_ignores_the_filters(self):
        pnp = PickAndPlaceManager(self.project)
        pnp.set_include_top_components(False)
        self.assertEqual(pnp.get_total_components_count(), 10)
        self.assertEqual(len(pnp.get_table_data().components), 1)

    def test_rows_in_natural_order_and_no_negative_zero(self):
        pnp = PickAndPlaceManager(self.project)
        pnp.set_invert_x(True)
        pnp.set_invert_y(True)
        rows = pnp.get_table_data().components
        refs = [r[0] for r in rows]
        self.assertLess(refs.index("R2"), refs.index("R10"))
        z1 = self.pnp_rows(pnp)["Z1"]
        self.assertEqual((z1[2], z1[3]), ("0.00000", "0.00000"))

    def test_legacy_config_keeps_previous_coordinates(self):
        # Format 1: "selected": 0 actually used the drill origin and Y was not negated
        path = self.write_json("old_pnp.json", {
            "parameters": [{"field": "Reference", "rename": "Designator"}],
            "config": {"include_top": True, "include_bottom": True, "smd_only": False,
                       "exclude_dnp": True, "coordinate_units": 0, "rotation_format": 0},
            "output": {"format": 0, "name": "x", "path": "", "name_modified": True},
            "origin": {"selected": 0, "invert_x": False, "invert_y": False},
        })
        pnp = PickAndPlaceManager(self.project)
        pnp.import_configs(path)

        r1 = self.pnp_rows(pnp)["R1"]
        self.assertEqual((r1[2], r1[3]), ("10.00000", "-10.00000"))  # what the previous version gave
        self.assertEqual(pnp.get_selected_origin(), ORIGIN_DRILL)
        self.assertTrue(pnp.get_invert_y())
        self.assertEqual(pnp.get_table_data().headers[0], "Designator")

    def test_invalid_config_is_rejected_without_changes(self):
        pnp = PickAndPlaceManager(self.project)
        before = pnp.get_table_data()
        path = self.write_json("bad.json", {
            "version": 2,
            "config": {"coordinate_units": 7, "smd_only": "yes"},
            "output": {"format": 9},
        })
        with self.assertRaises(ExportError) as ctx:
            pnp.import_configs(path)
        message = str(ctx.exception)
        for key in ("config.coordinate_units", "config.smd_only", "output.format"):
            self.assertIn(key, message)
        self.assertEqual(pnp.get_table_data(), before)

    def test_roundtrip_and_autoload(self):
        pnp = PickAndPlaceManager(self.project)
        pnp.set_selected_origin(ORIGIN_GRID)
        pnp.set_coordinate_units(1)
        pnp.modify_rename_from_preview_table(0, "Designator")
        saved = pnp.save_to_project()
        self.assertEqual(saved, os.path.join(self.tmp, PNP_CONFIG_FILENAME))

        reloaded = PickAndPlaceManager(self.project)
        self.assertEqual(reloaded.load_errors, [])
        self.assertEqual(reloaded.get_table_data(), pnp.get_table_data())

    def test_set_project_keeps_configuration(self):
        pnp = PickAndPlaceManager(self.project)
        pnp.set_selected_origin(ORIGIN_GRID)
        pnp.modify_rename_from_preview_table(0, "Designator")

        moved = make_snapshot(self.tmp)
        moved.components["uuid-0"].position.x = 111.0
        pnp.set_project(ProjectManager(moved))

        self.assertEqual(pnp.get_selected_origin(), ORIGIN_GRID)
        self.assertEqual(pnp.get_table_data().headers[0], "Designator")
        self.assertEqual(self.pnp_rows(pnp)["R1"][2], "61.00000")


class BOMTests(ManagerTestCase):
    def test_ungrouped_bom_excludes_dnp_and_excluded(self):
        bom = self.bom_with_columns("Reference", "Value")
        refs = [row[1] for row in bom.get_table_data().components]
        self.assertNotIn("R3", refs)    # DNP
        self.assertNotIn("FID1", refs)  # Exclude from BOM
        self.assertIn("H1", refs)       # only excluded from positions
        self.assertEqual(refs, ["C1", "C2", "H1", "J1", "R1", "R2", "R10", "Z1"])  # natural order

    def test_grouped_references_in_natural_order(self):
        bom = self.bom_with_columns("Reference", "Value", "MPN")
        values = [f.parameter for f in bom.get_visible_fields()]
        bom.set_grouping(values.index("MPN") + 1)
        rows = {row[3]: row for row in bom.get_table_data().components}
        self.assertEqual(rows["RC0402-10K"][:2], ["2", "R1, R10"])

    def test_components_without_the_grouping_value_keep_their_row(self):
        bom = self.bom_with_columns("Reference", "Value", "MPN")
        bom.set_grouping([f.parameter for f in bom.get_visible_fields()].index("MPN") + 1)
        alone = [row for row in bom.get_table_data().components if not row[3]]
        self.assertGreater(len(alone), 1)
        self.assertTrue(all(row[0] == "1" for row in alone))
        self.assertEqual(bom.get_notes(), [f"{len(alone)} components have no MPN, so each one has its own row."])
        bom.set_grouping(0)
        self.assertEqual(bom.get_notes(), [])

    def test_warns_when_a_group_joins_different_values(self):
        bom = self.bom_with_columns("Reference", "Value", "Footprint")
        names = [f.parameter for f in bom.get_visible_fields()]
        bom.set_grouping(names.index("Value") + 1)
        self.assertEqual(bom.get_notes(), ["Same Value but different values in other columns: 10k (Footprint). "
                                           "Check that they are the same part."])
        footprint = next(f for f in bom.get_available_fields() if f.parameter == "Footprint")
        bom.modify_item_from_config_table(footprint.index, False, "")
        self.assertEqual(bom.get_notes(), [])

    def test_a_saved_column_that_is_not_on_the_board_is_kept(self):
        path = self.write_json("other.json", {"version": 2, "grouped_by": "LCSC", "parameters": [
            {"field": "Reference", "rename": ""}, {"field": "LCSC", "rename": "Part"}]})
        bom = BOMManager(self.project)
        bom.import_configs(path)
        bom.set_project(ProjectManager(self.snapshot))
        self.assertEqual(bom.get_table_data().headers, ["Qty", "Reference", "Part"])
        self.assertTrue(all(row[0] == "1" and row[2] == "" for row in bom.get_table_data().components))
        self.assertEqual(bom.get_notes()[0], "No component has the field LCSC, so its column is empty.")
        with open(bom.export_configs(path), encoding="utf-8") as file:
            saved = json.load(file)
        self.assertEqual((saved["grouped_by"], saved["parameters"][1]), ("LCSC", {"field": "LCSC", "rename": "Part"}))
        lcsc = next(f for f in bom.get_available_fields() if f.parameter == "LCSC")
        bom.modify_item_from_config_table(lcsc.index, False, "")
        self.assertEqual(bom.get_notes(), [])

    def test_xlsx_values_are_always_text(self):
        try:
            import openpyxl
        except ImportError:
            self.skipTest("openpyxl is not installed")
        path = os.path.join(self.tmp, "a.xlsx")
        export_table(path, TableData(["A"], [["=5V"], ["x\x0bz"]]), "xlsx")
        book = openpyxl.load_workbook(path)
        self.assertEqual([(c.value, c.data_type) for c in book.active["A"]][1:], [("=5V", "s"), ("xz", "s")])
        book.close()

    def test_hiding_grouped_field_removes_grouping(self):
        bom = self.bom_with_columns("Reference", "Value", "MPN")
        values = [f.parameter for f in bom.get_visible_fields()]
        bom.set_grouping(values.index("MPN") + 1)

        mpn = next(f for f in bom.get_available_fields() if f.parameter == "MPN")
        bom.modify_item_from_config_table(mpn.index, False, "")

        self.assertEqual(bom.get_grouping(), 0)
        self.assertTrue(all(row[0] == "1" for row in bom.get_table_data().components))

    def test_set_project_keeps_columns_renames_and_grouping(self):
        bom = self.bom_with_columns("Reference", "Value", "MPN")
        mpn = next(f for f in bom.get_available_fields() if f.parameter == "MPN")
        bom.modify_item_from_config_table(mpn.index, True, "Part")
        bom.set_grouping([f.parameter for f in bom.get_visible_fields()].index("MPN") + 1)

        # A new field sorts before MPN and shifts the indexes
        changed = make_snapshot(self.tmp)
        changed.components["uuid-0"].fields["LCSC"] = "C25744"
        bom.set_project(ProjectManager(changed))

        self.assertEqual([f.parameter for f in bom.get_visible_fields()], ["Reference", "Value", "MPN"])
        self.assertEqual(bom.get_table_data().headers, ["Qty", "Reference", "Value", "Part"])
        self.assertEqual(bom.get_grouping_list()[bom.get_grouping()], "Part")

    def test_invalid_config_is_rejected_without_changes(self):
        bom = self.bom_with_columns("Reference")
        before = bom.get_table_data()
        path = self.write_json("bad.json", {"parameters": [{"field": "Value"}], "output": {"format": 9}})
        with self.assertRaises(ExportError) as ctx:
            bom.import_configs(path)
        self.assertIn("output.format", str(ctx.exception))
        self.assertEqual(bom.get_table_data(), before)

    def test_broken_project_config_is_reported(self):
        with open(os.path.join(self.tmp, BOM_CONFIG_FILENAME), "w", encoding="utf-8") as f:
            f.write("{ not json")
        bom = BOMManager(self.project)
        self.assertEqual(len(bom.load_errors), 1)
        self.assertIn("JSON", bom.load_errors[0])

    def test_generate_without_columns_explains_why(self):
        with self.assertRaises(ExportError) as ctx:
            BOMManager(self.project).generate_file()
        self.assertIn("column", str(ctx.exception))

    def test_csv_has_utf8_bom_and_name_variables(self):
        bom = self.bom_with_columns("Reference", "Value")
        bom.set_output_name("${PROJECTNAME}:${REVISION}")
        path = bom.generate_file()
        self.assertEqual(path, os.path.join(self.tmp, "demo_B.csv"))
        with open(path, "rb") as f:
            raw = f.read()
        self.assertTrue(raw.startswith(b"\xef\xbb\xbf"))
        self.assertIn("4.7µF", raw.decode("utf-8-sig"))

    def test_xlsx_without_openpyxl_fails_clearly(self):
        bom = self.bom_with_columns("Reference")
        bom.set_output_format(1)
        saved = sys.modules.get("openpyxl", "missing")
        sys.modules["openpyxl"] = None  # forces ImportError
        try:
            with self.assertRaises(ExportError) as ctx:
                bom.generate_file()
        finally:
            if saved == "missing":
                del sys.modules["openpyxl"]
            else:
                sys.modules["openpyxl"] = saved
        self.assertIn("openpyxl", str(ctx.exception))
        self.assertEqual([f for f in os.listdir(self.tmp) if f.endswith((".csv", ".xlsx"))], [])


class UnsavedBoardTests(unittest.TestCase):
    def test_generate_refuses_to_write_in_working_directory(self):
        tmp = tempfile.mkdtemp(prefix="pcbt-test-")
        cwd = os.getcwd()
        try:
            os.chdir(tmp)
            before = set(os.listdir(tmp))
            project = ProjectManager(make_snapshot(tmp, saved=False))
            bom = BOMManager(project)
            bom.modify_item_from_config_table(0, True, "")
            self.assertEqual(bom.default_output_name(), "BOM")
            with self.assertRaises(ExportError):
                bom.generate_file()
            with self.assertRaises(ExportError):
                bom.save_to_project()
            self.assertEqual(set(os.listdir(tmp)), before)
        finally:
            os.chdir(cwd)
            shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
