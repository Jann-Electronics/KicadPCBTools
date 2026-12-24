"""Via Stitching against a real KiCad, checked with the kicad-cli DRC."""
import time
import unittest

from kipy.proto.common.types import KiCadObjectType
from shapely.geometry import Point

from pcb.board_reader import BoardReader
from pcb.geometry import mm_to_nm
from pcb.placement import build_obstacles, via_rules
from pcb.via_manager import read_board_rules
from tools.via_stitching.manager import ViaStitchingManager
from tools.via_stitching.types import FillKind, StitchingOptions

from .isolated_kicad import KiCadTestCase, undo


def options(copper=0.6, drill=0.3, grid=5.0, net="GND", refill=True) -> StitchingOptions:
    o = StitchingOptions()
    o.via.copper_diameter_mm = copper
    o.via.drill_diameter_mm = drill
    o.grid_mm = grid
    o.net_name = net
    o.refill = "all" if refill else "none"
    return o


class _Session(KiCadTestCase):
    SCRIPT = "stitching"

    def zones_of(self, net: str) -> frozenset[str]:
        return frozenset(z.id.value for z in self.kicad.get_board().get_zones()
                         if z.proto.copper_settings.net.name == net)

    def manager(self, **kwargs) -> ViaStitchingManager:
        m = ViaStitchingManager(self.kicad.get_board)
        m.options = options(**kwargs)
        return m


class Features(_Session):
    BOARD = "features"

    def test_1_reader_sees_every_obstacle(self):
        cases = {
            "arc apex": ((140, 120), True),
            "arc chord": ((140, 130), False),
            "keepout": ((165, 110), True),
            "outside keepout": ((159, 110), False),
            "footprint keepout": ((185, 110), True),
            "edge arc": ((120, 165.1), True),
            "edge circle": ((172.1, 145), True),
            "centre of the circle cutout": ((170, 145), False),
            "footprint edge": ((180, 152.1), True),
            "copper graphic": ((115, 150), True),
            "footprint copper graphic": ((192, 150), True),
            "copper text": ((150, 150), True),
            # Pad edge 120.5 + its own clearance 1.0 + via radius 0.3 = 121.8.
            "pad clearance override": ((121.75, 110), True),
            "beyond the override": ((121.85, 110), False),
            # Hole r 0.4: max(0.3 + 0.4 + 0.5, 0.15 + 0.4 + 0.25) = 1.2; copper 0.8 + 0.65 = 1.45.
            "pad copper": ((186.4, 130), True),
            "beyond the pad": ((186.5, 130), False),
        }
        board = self.kicad.get_board()
        snapshot = BoardReader(board).read(read_board_rules(board))
        index = build_obstacles(snapshot, via_rules(snapshot, options().via, "GND"))
        for name, ((x, y), expected) in cases.items():
            with self.subTest(name):
                self.assertEqual(index.collides(mm_to_nm(x), mm_to_nm(y)), expected)

    def test_2_rules_come_from_the_project(self):
        rules = read_board_rules(self.kicad.get_board())
        self.assertEqual(rules.hole_clearance, mm_to_nm(0.5))
        self.assertTrue(rules.source.endswith("features.kicad_pro"))

    def test_3_apply_is_drc_clean(self):
        result = self.manager().apply()
        self.assertGreater(result.placed, 50, result)
        self.assertEqual(result.group_error, "")
        self.assertTrue(result.refilled, result.refill_error)
        self.assert_drc_clean("features")


    def test_4_a_row_along_the_edge_is_drc_clean(self):
        manager = self.manager(grid=2.0)
        manager.options.fill = FillKind.EDGE
        result = manager.apply(replaced_group=manager.list_groups()[0].group_id)
        # 320 mm around the board.
        self.assertGreater(result.placed, 130, result)
        self.assert_drc_clean("features")


class Planes(_Session):
    BOARD = "planes"

    def test_1_foreign_inner_plane_blocks_by_default(self):
        result = self.manager().apply()
        self.assertEqual(result.placed, 0, result)
        self.assertGreater(sum(result.blocked.values()), 100)

    def test_2_allowed_foreign_plane_is_refilled_around_the_vias(self):
        manager = self.manager()
        manager.options.cross_zones = self.zones_of("VCC")
        result = manager.apply()
        self.assertGreater(result.placed, 100, result)
        self.assertTrue(result.refilled, result.refill_error)
        board = self.kicad.get_board()
        snapshot = BoardReader(board).read(read_board_rules(board))
        plane = next(z for z in snapshot.zones if z.net == "VCC")
        fill = next(iter(plane.fills.values()))
        for via in snapshot.vias:
            self.assertFalse(fill.contains(Point(via.position)), "the plane must open around the via")
        self.assert_drc_clean("planes")


class Power(_Session):
    BOARD = "power"

    def test_1_vias_stay_out_of_a_power_zone_on_an_outer_layer(self):
        self.assertGreater(self.manager(grid=1.0).apply().placed, 1000)
        for via in self.kicad.get_board().get_vias():
            x, y = via.position.x / 1e6, via.position.y / 1e6
            self.assertFalse(119.5 < x < 170.5 and 114.5 < y < 145.5, (x, y))
        self.assert_drc_clean("power")

    def test_2_a_group_is_replaced_in_one_step(self):
        manager = self.manager(grid=2.0)
        old = manager.list_groups()[0]
        before = {(v.position.x, v.position.y) for v in self.kicad.get_board().get_vias()}
        manager.options.via.copper_diameter_mm = 0.8
        result = manager.apply(replaced_group=old.group_id)
        self.assertGreater(result.placed, 100)
        self.assertTrue(result.refilled)
        groups = manager.list_groups()
        self.assertEqual([(g.group_id, g.via_count, g.copper_diameter) for g in groups],
                         [(result.group_id, result.placed, mm_to_nm(0.8))])
        self.assertEqual(len(self.kicad.get_board().get_vias()), result.placed)
        self.assert_drc_clean("power")
        for _ in range(3):  # The refill, the group and the vias.
            undo(self.kicad)
        self.assertEqual({(v.position.x, v.position.y) for v in self.kicad.get_board().get_vias()}, before)
        self.assertEqual([g.group_id for g in manager.list_groups()], [old.group_id])


class InnerPlanes(_Session):
    BOARD = "inner"

    def test_ground_is_stitched_under_zones_of_another_net_if_allowed(self):
        manager = self.manager()
        self.assertEqual(manager.apply().placed, 0)
        manager.options.cross_zones = self.zones_of("VCC")
        self.assertGreater(manager.apply().placed, 100)
        self.assert_drc_clean("inner")


class TwoLayersAndGroups(_Session):
    BOARD = "two_layers"

    def test_1_default_via_follows_board_rules(self):
        m = ViaStitchingManager(self.kicad.get_board)
        self.assertGreaterEqual(m.options.via.copper_diameter_mm, 0.7)
        self.assertGreaterEqual(m.options.via.drill_diameter_mm, 0.35)
        with self.assertRaisesRegex(ValueError, "board minimum"):
            self.manager(copper=0.6, drill=0.3).apply()

    def test_2_vias_only_where_two_layers_meet(self):
        result = self.manager(copper=0.7, drill=0.35).apply()
        self.assertGreater(result.placed, 0)
        self.assertGreater(result.reasons["oneLayer"], 0)
        vias = self.kicad.get_board().get_vias()
        self.assertTrue(all(v.position.x < mm_to_nm(150) for v in vias))
        self.assert_drc_clean("two_layers")

    def test_3_groups_list_highlight_delete_and_undo(self):
        board = self.kicad.get_board
        first = self.manager(copper=0.7, drill=0.35, grid=10, refill=False)
        # The vias of the previous test would take every position of these grids.
        for info in first.list_groups():
            first.delete_group(info.group_id)
        before_vias = len(board().get_vias())
        self.assertEqual(before_vias, 0)
        a = first.apply().placed
        time.sleep(1.1)  # Group names carry a timestamp in seconds.
        b = self.manager(copper=0.7, drill=0.35, grid=7, refill=False).apply().placed
        self.assertTrue(a and b)

        infos = first.list_groups()
        newest = infos[0]
        self.assertEqual(newest.via_count, b)
        self.assertEqual(infos[1].via_count, a)

        first.highlight_group(newest.group_id)
        selected = {v.id.value for v in board().get_selection(KiCadObjectType.KOT_PCB_VIA)}
        self.assertEqual(selected, set(newest.via_ids))
        first.clear_highlight()
        self.assertEqual(len(board().get_selection()), 0)

        self.assertEqual(first.delete_group(newest.group_id), b)
        self.assertEqual(len(board().get_vias()), before_vias + a)
        self.assertNotIn(newest.group_id, [g.group_id for g in first.list_groups()])

        # One Ctrl+Z brings the deleted vias and their group back.
        undo(self.kicad)
        self.assertEqual(len(board().get_vias()), before_vias + a + b)
        restored = {g.name: g.via_count for g in first.list_groups()}
        self.assertEqual(restored.get(newest.name), b, restored)

        # Placing takes two steps: the group, then the vias.
        undo(self.kicad)
        self.assertNotIn(newest.name, [g.name for g in first.list_groups()])
        self.assertEqual(len(board().get_vias()), before_vias + a + b)
        undo(self.kicad)
        self.assertEqual(len(board().get_vias()), before_vias + a)


if __name__ == "__main__":
    unittest.main()
