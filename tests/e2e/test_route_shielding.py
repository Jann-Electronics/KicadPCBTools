"""Route Shielding against a real KiCad, checked with the kicad-cli DRC."""
import math
import time
import unittest

from kipy.board_types import Track
from kipy.geometry import Vector2
from kipy.proto.common.types import KiCadObjectType
from shapely.geometry import Point

from pcb.board_reader import TRACK_TYPES, BoardReader, polyset_area
from pcb.geometry import mm_to_nm
from pcb.via_manager import GroupNotFoundError, read_board_rules
from host.session import Host
from tools.route_shielding.manager import RouteShieldingManager
from tools.route_shielding.tool import RouteShieldingTool
from tools.route_shielding.types import ShieldingOptions, Side

from .isolated_kicad import KiCadTestCase, undo


def options(copper=0.6, drill=0.3, pitch=1.27, offset=0.5, side=Side.BOTH, net="GND", refill=True) -> ShieldingOptions:
    o = ShieldingOptions()
    o.via.copper_diameter_mm = copper
    o.via.drill_diameter_mm = drill
    o.pitch_mm = pitch
    o.offset_mm = offset
    o.side = side
    o.net_name = net
    o.refill = "all" if refill else "none"
    return o


def via_positions_mm(board) -> list[tuple[float, float]]:
    return [(v.position.x / 1e6, v.position.y / 1e6) for v in board.get_vias()]


class _Session(KiCadTestCase):
    SCRIPT = "shielding"

    def select_route(self, net="SIG") -> int:
        board = self.kicad.get_board()
        board.clear_selection()
        tracks = [t for t in board.get_tracks() if t.net.name == net]
        board.add_to_selection(tracks)
        return len(tracks)

    def manager(self, **kwargs) -> RouteShieldingManager:
        m = RouteShieldingManager(self.kicad.get_board)
        m.options = options(**kwargs)
        return m


class Features(_Session):
    BOARD = "features"

    def test_1_reader_sees_the_selected_route(self):
        self.assertEqual(self.select_route(), 3)
        board = self.kicad.get_board()
        snapshot = BoardReader(board).read(read_board_rules(board))
        selected = snapshot.selected_tracks
        self.assertEqual(len(selected), 3)
        self.assertEqual({t.net for t in selected}, {"SIG"})
        self.assertEqual([t.mid for t in selected if t.mid], [(mm_to_nm(150), mm_to_nm(120))])
        self.assertEqual(sorted(p.net for p in snapshot.pads), ["SIG", "SIG", "VCC", "VCC"])
        self.assertEqual(len(snapshot.via_keepouts), 1)
        self.assertEqual(snapshot.net_clearance.get("SIG"), mm_to_nm(0.2))

    def test_tracks_are_selected_from_the_window(self):
        self.select_route()
        tool = RouteShieldingTool(Host(connect=lambda **_: self.kicad))
        tool.defaults()
        picks = tool.preview("GND", None, True, lambda *_a, **_k: True)["board"]["picks"]
        wanted = sorted(t.id.value for t in self.kicad.get_board().get_tracks() if t.net.name == "SIG")[:2]
        self.assertLessEqual(set(wanted), {p["id"] for p in picks})
        tool.select(wanted)
        self.assertEqual(sorted(tool.selection()), wanted)
        tool.select([])
        self.assertEqual(tool.selection(), [])

    def test_2_nothing_selected_is_reported(self):
        self.kicad.get_board().clear_selection()
        with self.assertRaisesRegex(RuntimeError, "No tracks selected"):
            self.manager().apply()

    def test_3_apply_avoids_obstacles_and_is_drc_clean(self):
        self.select_route()
        result = self.manager().apply()
        self.assertGreater(result.placed, 80, result)
        self.assertEqual(len(result.tracks), 3)
        self.assertEqual(result.group_error, "")
        self.assertTrue(result.refilled, result.refill_error)

        vias = via_positions_mm(self.kicad.get_board())
        self.assertEqual(len(vias), result.placed)
        for x, y in vias:
            with self.subTest(via=(x, y)):
                self.assertFalse(120 <= x <= 135 and y < 130, "above the VCC track")
                self.assertFalse(164.7 <= x <= 175.3 and 129.7 <= y <= 135.3, "in the keepout")
                self.assertFalse(177.5 <= x <= 186.5 and 124.5 <= y <= 129.4, "in the board cutout")
                on_arc = 140 < x < 160 and y < 130
                if on_arc:
                    # Half track 0.125 + gap 0.5 + via radius 0.3 off the arc of radius 10, on either side.
                    offset = abs(math.hypot(x - 150, y - 130) - 10)
                    self.assertAlmostEqual(offset, 0.925, delta=0.002)
        self.assert_drc_clean("features")


class Review(_Session):
    BOARD = "features"

    def test_it_warns_when_the_track_moves_and_stops_when_it_is_undone(self):
        self.select_route()
        tool = RouteShieldingTool(Host(connect=lambda **_: self.kicad))
        options = {**tool.defaults()["options"], "net": "GND", "copper": 0.6, "drill": 0.3, "offset": 0.5, "pitch": 1.27, "side": "both"}
        placed = tool.apply(options, lambda *_, **__: True)
        self.assertGreater(placed["placed"], 50)
        self.assertEqual(placed["settings_error"], "")
        self.assertEqual([row["off"] for row in tool.review()], [0] if placed["loose"] else [])

        board = self.kicad.get_board()
        track = next(t for t in board.get_tracks() if t.net.name == "SIG")
        track.width = track.width + 100_000
        commit = board.begin_commit()
        board.update_items(track)
        board.push_commit(commit)
        row, = tool.review()
        self.assertEqual(row["vias"], placed["placed"])
        self.assertGreater(row["off"], 5)
        undo(self.kicad)
        self.assertFalse(any(row["off"] for row in tool.review()))

        # A via moved by hand is on purpose.
        board = self.kicad.get_board()
        via = board.get_vias()[0]
        via.position = Vector2.from_xy(via.position.x + 150_000, via.position.y + 150_000)
        self.push(via)
        self.assertFalse(any(row["off"] or row["bare"] for row in tool.review()))
        undo(self.kicad)

        # The route gets longer.
        board = self.kicad.get_board()
        end = next(t for t in board.get_tracks() if t.net.name == "SIG")
        longer = Track()
        longer.net, longer.layer, longer.width = end.net, end.layer, end.width
        longer.start, longer.end = end.start, Vector2.from_xy(end.start.x, end.start.y + 6_000_000)
        commit = board.begin_commit()
        made, = board.create_items(longer)
        board.push_commit(commit)
        row, = [row for row in tool.review() if row["bare"]]
        self.assertAlmostEqual(row["bare"], 5, delta=1.2)
        self.assertEqual(row["route"], "SIG")
        self.assertEqual(tool.added_tracks(placed["group_id"]), [made.id.value])
        shielded = tool.groups()[0]["options"]["tracks"]
        tool.apply({**options, "tracks": [*shielded, made.id.value]}, lambda *_, **__: True, placed["group_id"])
        self.assertFalse(any(row["off"] or row["bare"] for row in tool.review()))

    def push(self, item):
        board = self.kicad.get_board()
        commit = board.begin_commit()
        board.update_items(item)
        board.push_commit(commit)


class Planes(_Session):
    BOARD = "planes"

    def test_1_foreign_inner_plane_blocks_by_default(self):
        self.select_route()
        result = self.manager().apply()
        self.assertEqual(result.placed, 0, result)
        self.assertGreater(sum(result.blocked.values()), 110)

    def test_2_allowed_foreign_plane_is_refilled_around_the_vias(self):
        self.select_route()
        manager = self.manager()
        manager.options.cross_zones = frozenset(
            z.id.value for z in self.kicad.get_board().get_zones() if z.proto.copper_settings.net.name == "VCC")
        result = manager.apply()
        # 80 mm route, both sides, minus the positions next to the end pads.
        self.assertGreater(result.placed, 110, result)
        self.assertTrue(result.refilled, result.refill_error)
        board = self.kicad.get_board()
        snapshot = BoardReader(board).read(read_board_rules(board))
        self.assertEqual(len(snapshot.vias), result.placed)
        plane = next(z for z in board.get_zones() if z.proto.copper_settings.net.name == "VCC")
        fill = polyset_area(plane.proto.filled_polygons[0].shapes)
        for via in snapshot.vias:
            self.assertFalse(fill.contains(Point(via.position)), "the plane must open around the via")
        self.assert_drc_clean("planes")


class Groups(_Session):
    BOARD = "groups"

    def test_1_default_via_follows_board_rules(self):
        m = RouteShieldingManager(self.kicad.get_board)
        self.assertGreaterEqual(m.options.via.copper_diameter_mm, 0.7)
        self.assertGreaterEqual(m.options.via.drill_diameter_mm, 0.35)
        self.select_route()
        with self.assertRaisesRegex(ValueError, "board minimum"):
            self.manager(copper=0.6, drill=0.3).apply()

    def test_2_groups_list_highlight_delete_and_undo(self):
        board = self.kicad.get_board
        self.select_route()
        first = self.manager(copper=0.7, drill=0.35, side=Side.LEFT, refill=False)
        a = first.apply().placed
        time.sleep(1.1)  # Group names carry a timestamp in seconds.
        self.select_route()  # The window stays open: the selection is read again on each run.
        b = self.manager(copper=0.7, drill=0.35, side=Side.RIGHT, refill=False).apply().placed
        self.assertTrue(a and b)
        self.assertEqual(len(board().get_vias()), a + b)

        infos = first.list_groups()
        self.assertEqual([i.via_count for i in infos], [b, a])
        newest = infos[0]
        self.assertEqual(newest.net_name, "GND")

        first.highlight_group(newest.group_id)
        selected = {v.id.value for v in board().get_selection(KiCadObjectType.KOT_PCB_VIA)}
        self.assertEqual(selected, set(newest.via_ids))
        self.assertEqual(len(board().get_selection(TRACK_TYPES)), 1, "the route stays selected")
        first.clear_highlight()
        self.assertEqual(len(board().get_selection()), 1)

        self.assertEqual(first.delete_group(newest.group_id), b)
        self.assertEqual(len(board().get_vias()), a)
        self.assertNotIn(newest.group_id, [g.group_id for g in first.list_groups()])
        with self.assertRaises(GroupNotFoundError):
            first.highlight_group(newest.group_id)

        # One Ctrl+Z brings the deleted vias and their group back.
        undo(self.kicad)
        self.assertEqual(len(board().get_vias()), a + b)
        restored = {g.name: g.via_count for g in first.list_groups()}
        self.assertEqual(restored.get(newest.name), b, restored)

        # Placing takes two steps: the group, then the vias.
        undo(self.kicad)
        self.assertNotIn(newest.name, [g.name for g in first.list_groups()])
        self.assertEqual(len(board().get_vias()), a + b)
        undo(self.kicad)
        self.assertEqual(len(board().get_vias()), a)

    def test_3_delete_keeps_other_items_of_the_group(self):
        board = self.kicad.get_board
        manager = self.manager(copper=0.7, drill=0.35, side=Side.LEFT, refill=False)
        for info in manager.list_groups():
            manager.delete_group(info.group_id)
        self.select_route()
        placed = manager.apply().placed
        info = manager.list_groups()[0]
        track = next(t for t in board().get_tracks() if t.net.name == "SIG")
        group = next(g for g in board().get_groups() if g.id.value == info.group_id)
        group.proto.items.append(track.id)
        board().update_items(group)

        self.assertEqual(manager.delete_group(info.group_id), placed)
        self.assertEqual(len(board().get_vias()), 0)
        self.assertIn(track.id.value, [t.id.value for t in board().get_tracks()])


if __name__ == "__main__":
    unittest.main()
