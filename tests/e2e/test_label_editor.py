"""Silkscreen Art against a real KiCad."""
import math
import os
import re
import time

from kipy.geometry import Vector2

from host.session import Host
from pcb.footprints import read_footprints
from tools.label_editor.design import NO_CUT
from tools.label_editor.tool import LabelEditorTool

from .isolated_kicad import SHORT, KiCadTestCase, drc, undo

LETTERING = {"text": "CAN", "font": "Arial", "size": 1.8, "bold": True}
ITEMS = [{"id": "t", "kind": "text", "x": 0, "y": 0, **LETTERING, "angle": 0, "look": "cut", "margin": 0.25}]
# Longer on the right than on the left, to notice a rotation or a mirror.
POINTS = [[-4, -1.5], [4, -1.5], [6, 0], [4, 1.5], [-4, 1.5]]
STEPS = [
    {"kind": "area", "add": True, "points": POINTS},
    {"kind": "text", "add": False, "x": 0, "y": 0, "angle": 0, **LETTERING},
]

CUT = {"pads": True, "silk": True, "loose": False, "drawings": False, "edge": False, "clearance": 0.3}


def drawing(steps, items, origin, back=False, replace="", cut=NO_CUT):
    return {"steps": steps, "items": items, "origin": origin, "back": back, "replace": replace, "cut": cut}


def square(size):
    return [{"kind": "area", "add": True, "points": [[0, 0], [size, 0], [size, size], [0, size]]}]


class LabelEditor(KiCadTestCase):
    SCRIPT = "pads"
    BOARD = "pads"

    def setUp(self):
        self.board = self.kicad.get_board()
        self.board.clear_selection()
        self.tool = LabelEditorTool(Host(connect=lambda timeout_ms: self.kicad))

    def place(self, *args, **values):
        """The id of a drawing written alone."""
        result = self.tool.manager.save([drawing(*args, **values)], [])
        self.assertEqual(result["refused"], {})
        return result["ids"][0]

    def check(self, steps, origin, back=False, own=(), cut=NO_CUT):
        return self.tool.check([drawing(steps, ITEMS, origin, back, cut=cut)], list(own))

    def part(self, uid):
        return next((p for p in self.tool.drawing()["parts"] if p["id"] == uid), None)

    def act(self, action):
        self.kicad.run_action(f"pcbnew.InteractiveEdit.{action}")
        time.sleep(0.5)

    def test_it_is_one_piece_and_one_undo(self):
        before = len(read_footprints(self.board))
        part = self.part(self.place(STEPS, ITEMS, [20, 24]))
        self.assertEqual([round(v, 3) for v in part["silkBounds"]], [16, 22.5, 26, 25.5])
        self.assertEqual(part["label"]["items"], ITEMS)
        self.assertEqual((part["label"]["x"], part["label"]["y"]), (21, 24))
        undo(self.kicad)
        self.assertEqual(len(read_footprints(self.board)), before)

    def test_it_warns_about_what_is_below(self):
        """U1 has a 1 x 0.5 mm pad at 10.2, 8.1; the board goes from 0 to 50 by 30 mm."""
        check = self.check
        self.assertEqual(check(square(1), [40, 24], False)["mark"], "")
        self.assertEqual(check(square(1), [10, 8], False)["pads"], ["U1"])
        self.assertTrue(check(square(2), [49, 29], False)["outside"])
        self.assertFalse(check(square(2), [-49, 24], True)["outside"])
        self.assertTrue(check(square(2), [2, 24], True)["outside"])
        uid = self.place(STEPS, ITEMS, [20, 24])
        self.tool.drawing()
        self.assertTrue(check(STEPS, [20, 24], False)["label"])
        self.assertFalse(check(STEPS, [20, 24], own=[uid])["label"])
        undo(self.kicad)

    def test_it_is_cut_around_a_pad(self):
        """A 4 mm square over the 1 x 0.5 mm pad 1 of U1, centred at 10.2, 8.1."""
        found = self.check(square(4), [7.5, 5], cut=CUT)
        self.assertEqual((found["cut"], found["pads"]), (True, []))
        uid = self.place(square(4), ITEMS, [7.5, 5], cut=CUT)
        self.assertEqual(self.part(uid)["label"]["cut"], CUT)
        self.assertEqual(self.check(square(4), [7.5, 5], own=[uid])["pads"], ["U1"])
        lost = self.tool.manager.save([drawing(square(0.4), ITEMS, [10, 8], cut=CUT), drawing(square(1), ITEMS, [40, 24])], [])
        self.assertEqual((lost["ids"][0], list(lost["refused"])), (None, [0]))
        self.assertIsNotNone(self.part(lost["ids"][1]))
        undo(self.kicad)
        undo(self.kicad)

    def test_it_is_cut_at_the_edge_of_the_board(self):
        cut = {**CUT, "edge": True}
        uid = self.place(square(6), ITEMS, [46, 26], cut=cut)
        part = self.part(uid)
        self.assertEqual([round(v, 2) for v in part["silkBounds"]], [46, 26, 49.7, 29.7])
        self.assertEqual(part["label"]["cut"], cut)
        undo(self.kicad)

    def test_crossed_lines_over_the_whole_board(self):
        steps = [{"kind": "hatch", "add": True, "points": [[0, 0], [50, 0], [50, 30], [0, 30]], "width": 0.15,
                  "angle": 45, "gap": 0.3, "crossed": True, "outline": False}]
        cut = {**CUT, "loose": True, "edge": True}
        before = drc(self.board, "hatch_before")
        started = time.time()
        uid = self.place(steps, ITEMS, [0, 0], cut=cut)
        self.assertLess(time.time() - started, 5)
        self.tool.drawing()
        started = time.time()
        self.check(steps, [0, 0], own=[uid], cut=cut)
        self.assertLess(time.time() - started, 2)
        self.assertEqual(drc(self.board, "hatch_after") - before, {})
        undo(self.kicad)

    def test_choosing_a_label_leaves_only_it_selected(self):
        first = self.place(STEPS, ITEMS, [20, 24])
        self.place(STEPS, ITEMS, [35, 24])
        self.tool.select([first])
        self.assertEqual(self.tool.selection(), [first])
        self.tool.select([])
        self.assertEqual(self.tool.selection(), [])
        undo(self.kicad)
        undo(self.kicad)

    def test_turning_and_flipping_it_in_kicad_is_seen(self):
        uid = self.place(STEPS, ITEMS, [20, 24])
        self.tool.select([uid])
        self.assertEqual(self.assert_tip_matches(uid), (False, 0))
        for _ in range(3):
            self.act("rotateCcw")
        back, angle = self.assert_tip_matches(uid)
        self.assertEqual((back, angle in (90, 270)), (False, True))
        self.act("flip")
        self.assertTrue(self.assert_tip_matches(uid)[0])
        self.act("rotateCcw")
        self.assert_tip_matches(uid)
        for _ in range(6):
            undo(self.kicad)

    def assert_tip_matches(self, uid) -> tuple[bool, float]:
        """The tip of the shape is where the read angle and side say."""
        part = self.part(uid)
        read = part["label"]
        angle = math.radians(read["angle"])
        x = read["x"] + 5 * math.cos(angle)
        y = read["y"] - 5 * math.sin(angle)
        drawn = part["silk"]["back" if read["back"] else "front"][0]["d"]
        points = [tuple(map(float, p.split())) for p in re.split("[MLZ]", drawn) if p]
        wanted = (-x if read["back"] else x), y
        self.assertLess(min(math.dist(wanted, p) for p in points), 0.002, read)
        return read["back"], read["angle"]

    def test_a_label_flipped_by_kicad_matches_one_made_for_the_back(self):
        uid = self.place(STEPS, ITEMS, [20, 24])
        self.tool.select([uid])
        self.act("flip")
        flipped = self.part(uid)
        made = self.part(self.place(STEPS, ITEMS, [-22, 24], True))
        self.assertEqual((made["label"]["angle"], made["back"]), (0, True))
        width = [p["silkBounds"][2] - p["silkBounds"][0] for p in (flipped, made)]
        self.assertAlmostEqual(*width, places=3)
        if flipped["label"]["angle"] == 0:
            self.assertEqual([round(v, 3) for v in flipped["silkBounds"]], [round(v, 3) for v in made["silkBounds"]])
        for _ in range(3):
            undo(self.kicad)

    def test_updating_keeps_the_label_and_one_undo_returns_the_old_one(self):
        uid = self.place(STEPS, ITEMS, [20, 24])
        wide = [{**STEPS[0], "points": [[x * 1.5, y] for x, y in POINTS]}, STEPS[1]]
        self.board.clear_selection()
        self.assertEqual(self.place(wide, ITEMS, [20, 24], replace=uid), uid)
        self.assertEqual(self.tool.selection(), [])
        self.assertEqual(round(self.part(uid)["silkBounds"][2], 3), 29)
        undo(self.kicad)
        self.assertEqual(round(self.part(uid)["silkBounds"][2], 3), 26)
        undo(self.kicad)

    def test_deleting_it_leaves_nothing_and_one_undo_returns_it(self):
        before = len(read_footprints(self.board))
        uid = self.place(STEPS, ITEMS, [20, 24])
        self.tool.manager.save([], [uid])
        self.assertEqual(len(read_footprints(self.board)), before)
        self.tool.manager.save([], [uid])  # Already gone: nothing to do.
        undo(self.kicad)
        self.assertEqual(self.part(uid)["label"]["items"], ITEMS)
        undo(self.kicad)

    def test_grouping_is_one_undo_that_returns_the_parts(self):
        parts = self.tool.manager.save([drawing(square(2), ITEMS, [20, 24]), drawing(square(2), ITEMS, [25, 24])], [])["ids"]
        both = square(2) + [{"kind": "area", "add": True, "points": [[5, 0], [7, 0], [7, 2], [5, 2]]}]
        group = self.tool.manager.save([drawing(both, ITEMS, [20, 24])], parts)["ids"][0]
        self.assertEqual([self.part(uid) for uid in parts], [None, None])
        undo(self.kicad)
        self.assertIsNone(self.part(group))
        self.assertTrue(all(self.part(uid) for uid in parts))
        # What would replace them cannot be printed, so they stay.
        refused = self.tool.manager.save([drawing([], ITEMS, [20, 24]), drawing(square(1), ITEMS, [30, 24])], parts)
        self.assertEqual((refused["ids"], list(refused["refused"])), ([None, None], [0]))
        self.assertTrue(all(self.part(uid) for uid in parts))
        undo(self.kicad)
        self.assertEqual([self.part(uid) for uid in parts], [None, None])

    def test_a_moved_component_leaves_an_old_cut(self):
        [pad] = [p for p in self.tool.drawing()["parts"] if p["pads"] and not p["back"]][:1]
        fp = next(f for f in self.board.get_footprints() if f.id.value == pad["id"])
        start = [fp.position.x / 1e6, fp.position.y / 1e6]
        spec = drawing(square(8), ITEMS, [start[0] - 4, start[1] - 4], cut={**CUT, "silk": False})
        spec["replace"] = self.place(spec["steps"], ITEMS, spec["origin"], cut=spec["cut"])

        def outdated():
            self.tool.drawing()
            found = self.tool.outdated([spec])
            # The review of the home page reads the board on its own.
            self.assertIn(spec["replace"], [row["id"] for row in self.tool.placed()["labels"]])
            marks = self.tool.placed_outdated([spec])
            self.assertEqual(list(marks), found)
            self.assertEqual(self.tool.placed_outdated([spec]), marks)
            return found

        self.assertEqual(outdated(), [])
        fp.position = Vector2.from_xy(fp.position.x + 1_000_000, fp.position.y)
        commit = self.board.begin_commit()
        self.board.update_items(fp)
        self.board.push_commit(commit)
        self.assertEqual(outdated(), [spec["replace"]])
        self.tool.manager.save([spec], [])
        self.assertEqual(outdated(), [])
        undo(self.kicad)
        self.assertEqual(outdated(), [spec["replace"]])
        undo(self.kicad)
        self.assertEqual(outdated(), [])
        undo(self.kicad)

    def test_a_background_gives_way_to_a_text(self):
        before = drc(self.board, "way_before")
        text = drawing(STEPS, ITEMS, [20, 24])
        behind = drawing([{"kind": "area", "add": True, "points": [[0, 0], [20, 0], [20, 5], [0, 5]]}], ITEMS, [10, 21.5],
                         cut={**NO_CUT, "drawings": True})
        # Together, then one after the other.
        ids = self.tool.manager.save([behind, text], [])["ids"]
        self.assertEqual(self.tool.drawing()["overlaps"], [])
        self.assertEqual(drc(self.board, "way") - before, {})
        self.assertEqual(self.tool.outdated([{**behind, "replace": ids[0]}]), [])
        self.tool.manager.save([{**text, "origin": [21, 24], "replace": ids[1]}], [])
        self.tool.drawing()
        self.assertEqual(self.tool.outdated([{**behind, "replace": ids[0]}]), [ids[0]])
        self.tool.manager.save([{**behind, "replace": ids[0]}], [])
        self.assertEqual(self.tool.drawing()["overlaps"], [])
        [clear] = [o for o in self.tool.drawing()["labelSilk"]["front"] if o["id"] == ids[1] and o["box"][2] - o["box"][0] > 5]
        self.assertEqual(clear["d"].count("M"), 1)
        for _ in range(3):
            undo(self.kicad)
        self.assertEqual([self.part(uid) for uid in ids], [None, None])

    def test_two_drawings_that_overlap_are_a_warning_of_the_drc_and_a_group_is_not(self):
        before = drc(self.board, "apart_before")
        self.tool.manager.save([drawing(square(2), ITEMS, [20, 24]), drawing(square(2), ITEMS, [21, 25])], [])
        self.assertEqual(len(self.tool.drawing()["overlaps"]), 1)
        self.assertEqual(set(drc(self.board, "apart") - before), {"silk_overlap"})
        undo(self.kicad)
        both = square(2) + [{"kind": "area", "add": True, "points": [[1, 1], [3, 1], [3, 3], [1, 3]]}]
        self.place(both, ITEMS, [20, 24])
        self.assertEqual(self.tool.drawing()["overlaps"], [])
        self.assertEqual(drc(self.board, "together") - before, {})
        undo(self.kicad)

    def test_the_file_keeps_the_design_and_the_drc_finds_nothing_new(self):
        before = drc(self.board, "labels_before")
        self.place(STEPS, ITEMS, [20, 24])
        self.assertEqual(drc(self.board, "labels_after") - before, {})
        with open(os.path.join(SHORT, "drc", "labels_after", "labels_after.kicad_pcb"), encoding="utf-8") as file:
            saved = file.read()
        block = saved[saved.index('(footprint "Silkscreen_Art"'):]
        self.assertIn('(property "PCB Tools label" "{\\"version\\": 1', block)
        self.assertRegex(block, r"\(attr [^)]*board_only[^)]*exclude_from_pos_files[^)]*exclude_from_bom")
        self.assertEqual(len(re.findall(r"\(fp_poly", block)), 1 + 1)  # The body and the inside of the A.
        undo(self.kicad)

    def test_text_is_centred_on_its_capitals(self):
        big, stroke, empty = self.tool.measure([
            LETTERING, {**LETTERING, "text": "Agp", "font": ""}, {**LETTERING, "text": ""}])
        x0, y0, x1, y1 = big["bounds"]
        self.assertAlmostEqual(x0, -x1)
        self.assertAlmostEqual(y1, big["cap"] / 2, delta=0.06)
        self.assertGreater(stroke["bounds"][3], stroke["cap"] / 2 + 0.1)
        self.assertEqual((empty["path"], empty["bounds"]), ("", None))

    def test_an_imported_drawing_with_a_lot_of_detail_is_kept_whole(self):
        """8000 points: what the interface accepts without a warning."""
        def star(points, radius):
            angles = (math.tau * n / points for n in range(points))
            return [
                [round(r * math.cos(a), 5), round(r * math.sin(a), 5)]
                for r, a in zip([radius, radius * 0.97] * (points // 2), angles)
            ]
        rings = [star(6000, 0.5), star(2000, 0.2)]
        item = {"id": "s", "kind": "art", "name": "logo", "x": 0, "y": 0, "width": 8, "height": 8, "rings": rings,
                "fill": "solid", "stroke": 0.15}
        steps = [{"kind": "area", "add": True, "rings": [[[8 * x, 8 * y] for x, y in ring] for ring in rings]}]
        started = time.time()
        uid = self.place(steps, [item], [20, 24])
        self.assertLess(time.time() - started, 5)
        part = self.part(uid)
        self.assertEqual(part["label"]["items"], [item])
        self.assertEqual([round(v, 1) for v in part["silkBounds"]], [16, 20, 24, 28])
        self.assertEqual(self.place(steps, [item], [21, 24], replace=uid), uid)
        self.assertEqual(drc(self.board, "art").get("silk_overlap", 0), 0)
        undo(self.kicad)
        undo(self.kicad)
