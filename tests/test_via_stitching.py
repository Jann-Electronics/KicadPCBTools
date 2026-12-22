"""Placement and geometry tests on hand-made snapshots. Need shapely, not KiCad.

From the plugin folder:
    python -m unittest tests.test_via_stitching
"""
import json
import math
import os
import tempfile
import unittest

from shapely.geometry import LineString, Point, box

from pcb.design_rules import read_design_rules, rules_from_mapping
from pcb.geometry import MAX_CHORD_ERROR_NM, dist_point_arc, flatten_arc, make_polygon, mm_to_nm
from pcb.obstacles import ShapeObstacle
from pcb.placement import build_obstacles, check_board_minimums, fit_default_via_to_board, via_rules
from pcb.snapshot import BoardSnapshot, PadData, TrackData, ViaData, ZoneData
from pcb.types import ViaSpec
from tools.via_stitching.placement import _connections, _target_fills, plan_vias
from tools.via_stitching.types import FillKind, StitchingOptions

F, IN1, B = 3, 4, 34  # BoardLayer values of F.Cu, In1.Cu and B.Cu.


def nm(*mm):
    return tuple(mm_to_nm(v) for v in mm)


def rect(x0, y0, x1, y1):
    return box(*nm(x0, y0, x1, y1))


def zone(net="GND", layers=(F, B), area=(100, 100, 200, 160), fills=None, selected=False, gap=0.5):
    outline = rect(*area)
    if fills is None:
        fills = {layer: outline for layer in layers}
    return ZoneData(
        id=f"z{id(outline)}", net=net, layers=list(layers), outline=outline, fills=fills,
        clearance=mm_to_nm(0.2), thermal_gap=mm_to_nm(gap), selected=selected,
    )


def snapshot(*zones, **kwargs):
    rules = kwargs.pop("rules", rules_from_mapping({
        "min_clearance": 0, "min_via_diameter": 0.4, "min_through_hole_diameter": 0.2,
        "min_via_annular_width": 0.1, "min_copper_edge_clearance": 0.5,
        "min_hole_clearance": 0.25, "min_hole_to_hole": 0.25,
    }))
    s = BoardSnapshot(rules=rules, net_names=["GND", "SIG", "VCC"],
                      net_clearance={"GND": mm_to_nm(0.2), "SIG": mm_to_nm(0.2), "VCC": mm_to_nm(0.2)})
    s.zones = list(zones)
    for key, value in kwargs.items():
        setattr(s, key, value)
    return s


def options(copper=0.6, drill=0.3, grid=5.0, net="GND"):
    o = StitchingOptions()
    o.via.copper_diameter_mm = copper
    o.via.drill_diameter_mm = drill
    o.grid_mm = grid
    o.net_name = net
    return o


def rejects(s, o, x, y):
    return build_obstacles(s, via_rules(s, o.via, o.net_name)).collides(*nm(x, y))


class Edge(unittest.TestCase):

    def row(self, board, grid=2.0, gap=0.5):
        o = options(grid=grid)
        o.fill, o.edge_gap_mm = FillKind.EDGE, gap
        return plan_vias(board, o)

    def assert_closed(self, positions, longest):
        for p in positions:
            near = sorted(math.dist(p, q) for q in positions if q != p)[:2]
            self.assertLessEqual(near[1], mm_to_nm(longest))
            self.assertGreaterEqual(near[0], mm_to_nm(0.8))

    def test_the_row_has_a_via_in_each_corner_and_no_openings(self):
        board = snapshot(zone(area=(100, 100, 121, 110)), edges=[rect(100, 100, 121, 110).exterior])
        plan = self.row(board)
        self.assertEqual(plan.result.skipped, 0)
        # 0.5 to the edge + 0.3 of radius + 0.01 of margin.
        for corner in ((100.81, 100.81), (120.19, 100.81), (120.19, 109.19), (100.81, 109.19)):
            self.assertIn(nm(*corner), plan.positions)
        self.assert_closed(plan.positions, 2.0)

    def test_a_zone_larger_than_the_board_follows_the_board(self):
        edge = Point(*nm(120, 120)).buffer(mm_to_nm(10), 64).exterior
        plan = self.row(snapshot(zone(area=(100, 100, 140, 140)), edges=[edge]))
        for p in plan.positions:
            self.assertAlmostEqual(math.dist(p, nm(120, 120)) / 1e6, 9.19, delta=0.01)
        self.assert_closed(plan.positions, 2.0)

    def test_the_distance_respects_the_edge_of_the_board_only_where_there_is_one(self):
        edges = [rect(100, 100, 140, 140).exterior]
        with self.assertRaisesRegex(ValueError, "at least 0.5 mm"):
            self.row(snapshot(zone(area=(100, 100, 120, 120)), edges=edges), gap=0.2)
        self.assertGreater(self.row(snapshot(zone(area=(110, 110, 120, 120)), edges=edges), gap=0).result.placed, 10)

    def test_zones_with_almost_the_same_edge_share_the_row(self):
        front, back = zone(layers=(F,), area=(100, 100, 130, 120)), zone(layers=(B,), area=(100.1, 100.1, 129.9, 119.9))
        alone = self.row(snapshot(zone(area=(100, 100, 130, 120))), gap=0.7).result.placed
        self.assertEqual(self.row(snapshot(front, back), gap=0.7).result.placed, alone)

    def test_a_taken_spot_moves_along_the_edge(self):
        # The pad covers the via that would be in the middle of the upper side.
        pad = PadData(rect(109.9, 100.4, 110.1, 101.2), nm(110, 100.8), 0, 0, net="SIG")
        plan = self.row(snapshot(zone(area=(100, 100, 120, 120)), pads=[pad]), grid=2.4)
        self.assertEqual(plan.result.skipped, 0)
        self.assert_closed(plan.positions, 3.4)

    def test_vias_closer_than_the_clearance_are_refused(self):
        with self.assertRaisesRegex(ValueError, "spacing must be at least 0.8 mm"):
            self.row(snapshot(zone()), grid=0.7)


class Geometry(unittest.TestCase):

    def test_arc_distance(self):
        arc = (0, 0, 10, -10, 20, 0)  # Radius 10 around (10, 0), bulging towards -y.
        self.assertAlmostEqual(dist_point_arc(10, -10, *arc), 0)
        self.assertAlmostEqual(dist_point_arc(10, -15, *arc), 5)
        self.assertAlmostEqual(dist_point_arc(10, 0, *arc), 10)
        # The side of the circle the arc does not cover: nearest point is an endpoint.
        self.assertAlmostEqual(dist_point_arc(10, 10, *arc), 200 ** 0.5)
        self.assertAlmostEqual(dist_point_arc(10, 10, 20, 0, 10, -10, 0, 0), 200 ** 0.5)
        self.assertAlmostEqual(dist_point_arc(5, 3, 0, 0, 5, 0, 10, 0), 3)

    def test_flatten_arc_follows_the_side_of_mid(self):
        r = mm_to_nm(10)
        for mid in ((r, -r), (r, r)):
            points = flatten_arc((0, 0), mid, (2 * r, 0))
            self.assertEqual(points[0], (0, 0))
            self.assertEqual(points[-1], (2 * r, 0))
            for x, y in points:
                self.assertAlmostEqual(math.hypot(x - r, y), r, delta=2)
                self.assertEqual(y == 0 or (y > 0) == (mid[1] > 0), True)
            for a, b in zip(points, points[1:]):
                mx, my = (a[0] + b[0]) / 2, (a[1] + b[1]) / 2
                self.assertLessEqual(r - math.hypot(mx - r, my), MAX_CHORD_ERROR_NM + 2)

    def test_fractured_fill_keeps_its_hole(self):
        # Square 0..10 with a hole 4..6 joined to the outline by a zero-width cut at y=0..4, x=5.
        ring = [(0, 0), (5, 0), (5, 4), (4, 4), (4, 6), (6, 6), (6, 4), (5, 4), (5, 0), (10, 0), (10, 10), (0, 10)]
        area = make_polygon(ring)
        self.assertTrue(area.is_valid)
        self.assertFalse(area.contains(Point(5, 5)), "inside the hole")
        self.assertTrue(area.contains(Point(2, 2)))
        self.assertAlmostEqual(area.area, 100 - 4)


class Obstacles(unittest.TestCase):

    def test_arc_uses_the_curve_not_the_chord(self):
        s = snapshot(zone(), tracks=[TrackData(nm(130, 130), nm(150, 130), mm_to_nm(0.25), 0, mid=nm(140, 120))])
        self.assertTrue(rejects(s, options(), 140, 120), "via on the arc apex must be rejected")
        self.assertFalse(rejects(s, options(), 140, 130), "the chord is empty space")

    def test_nearly_full_circle_arc_has_the_right_box(self):
        obstacle_box = build_obstacles(
            snapshot(zone(), tracks=[TrackData(nm(150, 129.9), nm(150, 130.1), 1000, 0, mid=nm(130, 130))]),
            via_rules(snapshot(zone()), options().via, "GND"),
        )
        self.assertTrue(obstacle_box.collides(*nm(140, 120)), "top of the circle")

    def test_keepout_counts_via_radius(self):
        s = snapshot(zone(), via_keepouts=[rect(160, 105, 170, 115)])
        o = options()
        self.assertTrue(rejects(s, o, 159.95, 110))
        self.assertTrue(rejects(s, o, 165, 110))
        self.assertFalse(rejects(s, o, 159, 110))

    def test_hole_clearance_applies_to_smd_pads(self):
        s = snapshot(zone(), rules=rules_from_mapping({"min_hole_clearance": 0.5}),
                     pads=[PadData(rect(119.5, 129.5, 120.5, 130.5), nm(120, 130), 0, 0)])
        # Pad edge at 120.5; the via hole (r 0.1) needs 0.5 to the copper: 121.1.
        self.assertTrue(rejects(s, options(0.45, 0.2), 121.05, 130))
        self.assertFalse(rejects(s, options(0.45, 0.2), 121.15, 130))

    def test_via_copper_keeps_hole_clearance_from_pad_hole(self):
        rules = rules_from_mapping({"min_hole_clearance": 1.0, "min_hole_to_hole": 0})
        s = snapshot(zone(), rules=rules,
                     pads=[PadData(rect(119.5, 129.5, 120.5, 130.5), nm(120, 130), mm_to_nm(0.4), 0)])
        o = options(0.45, 0.2)
        # Copper needs 0.4 + 0.225 + 1.0 = 1.625 from the hole centre.
        self.assertTrue(rejects(s, o, 121.62, 130), "only the pad hole is too close here")
        self.assertFalse(rejects(s, o, 121.63, 130))

    def test_extra_clearance_keeps_the_vias_farther_from_other_nets_only(self):
        copper = rect(119.5, 129.5, 120.5, 130.5)
        o = options(grid=1)
        # Via radius 0.3 + clearance 0.2, plus 0.7 only for another net.
        for net, extra, farther in (("SIG", 0, False), ("SIG", 0.7, True), ("GND", 0.7, False)):
            with self.subTest(net=net, extra=extra):
                o.extra_clearance_mm = extra
                board = snapshot(zone(area=(110, 120, 130, 140)), pads=[PadData(copper, nm(120, 130), 0, 0, net=net)])
                nearest = min(copper.distance(Point(*p)) for p in plan_vias(board, o).positions)
                self.assertGreaterEqual(nearest, mm_to_nm(0.5))
                self.assertEqual(nearest >= mm_to_nm(1.2), farther)

    def test_pad_clearance_override_is_used(self):
        pad = PadData(rect(119.5, 129.5, 120.5, 130.5), nm(120, 130), 0, mm_to_nm(1.0))
        s = snapshot(zone(), pads=[pad])
        # Pad edge 120.5 + clearance 1.0 + via radius 0.3 = 121.8.
        self.assertTrue(rejects(s, options(), 121.75, 130))
        self.assertFalse(rejects(s, options(), 121.85, 130))

    def test_edges_and_copper_graphics(self):
        edges = [LineString([nm(100, 100), nm(200, 100), nm(200, 160), nm(100, 160), nm(100, 100)])]
        graphics = [rect(105, 145, 125, 155)]
        s = snapshot(zone(), edges=edges, copper_graphics=graphics)
        o = options()
        self.assertTrue(rejects(s, o, 100.05, 130))
        self.assertFalse(rejects(s, o, 101, 130))
        self.assertTrue(rejects(s, o, 115, 150), "inside the copper graphic")
        self.assertFalse(rejects(s, o, 150, 150))

    def test_shape_obstacle_is_exact(self):
        obstacle = ShapeObstacle(Point(0, 0).buffer(1000, 64), 500)
        self.assertTrue(obstacle.hits(1400, 0))
        self.assertFalse(obstacle.hits(1510, 0))


class Placement(unittest.TestCase):

    def test_places_on_two_layers(self):
        plan = plan_vias(snapshot(zone()), options())
        self.assertGreater(plan.result.placed, 100)

    def test_via_needs_two_connected_layers(self):
        s = snapshot(zone(layers=(F,)), zone(layers=(B,), area=(100, 100, 150, 160)))
        plan = plan_vias(s, options())
        self.assertGreater(plan.result.placed, 0)
        self.assertGreater(plan.result.reasons["oneLayer"], 0)
        self.assertTrue(all(x < mm_to_nm(150) for x, _ in plan.positions))

    def test_single_layer_net_places_nothing_and_says_why(self):
        plan = plan_vias(snapshot(zone(layers=(F,))), options())
        self.assertEqual(plan.result.placed, 0)
        self.assertGreater(plan.result.reasons["oneLayer"], 0)

    def test_via_must_sit_fully_in_the_fill_or_clear_of_it(self):
        # B.Cu fill has a 4x4 void at 150,130. Via radius 0.3, zone gap 0.5.
        void = rect(148, 128, 152, 132)
        s = snapshot(zone(fills={F: rect(100, 100, 200, 160), B: rect(100, 100, 200, 160).difference(void)}))
        fills = _target_fills(s, "GND", 0)
        radius = mm_to_nm(0.3)

        def layers_at(x, y):
            found = _connections(Point(*nm(x, y)), fills, radius)
            return None if found is None else len(found)

        self.assertEqual(layers_at(140, 130), 2, "fully in both fills")
        self.assertEqual(layers_at(147.8, 130), None, "sticks out of the B.Cu fill into the void")
        self.assertEqual(layers_at(148.5, 130), None, "in the void but within radius + gap of the fill")
        self.assertEqual(layers_at(150, 130), 1, "clear of B.Cu: only F.Cu connects")

        plan = plan_vias(s, options(grid=0.6))
        for x, y in plan.positions:
            self.assertGreaterEqual(Point(x, y).distance(void), radius, (x, y))

    def test_new_vias_keep_clearance_from_each_other(self):
        plan = plan_vias(snapshot(zone(area=(100, 100, 110, 110))), options(grid=0.6))
        self.assertGreater(plan.result.placed, 1)
        p = plan.positions
        closest = min(math.dist(a, b) for i, a in enumerate(p) for b in p[i + 1:])
        self.assertGreaterEqual(closest, mm_to_nm(0.6 + 0.2))

    def test_vias_keep_their_clearance_to_a_zone_of_another_net(self):
        power = rect(130, 120, 160, 140)
        ground_back = rect(100, 100, 200, 160).difference(power.buffer(mm_to_nm(0.2)))
        s = snapshot(
            zone(layers=(F, IN1)),
            zone(layers=(B,), fills={B: ground_back}),
            zone(net="VCC", layers=(B,), area=(130, 120, 160, 140)),
        )
        plan = plan_vias(s, options(grid=1.0))
        self.assertGreater(plan.result.placed, 1000)
        # Via radius 0.3 + clearance 0.2.
        self.assertGreaterEqual(min(Point(p).distance(power) for p in plan.positions), mm_to_nm(0.5))
        self.assertEqual(list(plan.result.blocked), [s.zones[2].id])

    def test_the_gap_of_a_deleted_via_is_still_part_of_the_zone(self):
        power = rect(130, 120, 160, 140)
        gap = Point(*nm(145, 130)).buffer(mm_to_nm(0.6))
        for fills in ({B: power.difference(gap)}, {}):
            with self.subTest(filled=bool(fills)):
                s = snapshot(zone(layers=(F, IN1)), zone(net="VCC", layers=(B,), area=(130, 120, 160, 140), fills=fills))
                inside = [p for p in plan_vias(s, options()).positions if power.contains(Point(p))]
                self.assertEqual(inside, [])

    def test_vias_fit_in_an_island_of_the_net_inside_another_zone(self):
        island = rect(140, 125, 150, 135)
        power = rect(120, 110, 170, 150).difference(island.buffer(mm_to_nm(0.2)))
        s = snapshot(
            zone(layers=(F, IN1)),
            zone(layers=(B,), area=(140, 125, 150, 135)),
            zone(net="VCC", layers=(B,), area=(120, 110, 170, 150), fills={B: power}),
        )
        inside = [p for p in plan_vias(s, options(grid=1.0)).positions if rect(120, 110, 170, 150).contains(Point(p))]
        self.assertGreater(len(inside), 50)
        self.assertTrue(all(island.contains(Point(p)) for p in inside))

    def test_each_zone_of_another_net_is_crossed_only_if_allowed(self):
        s = snapshot(zone(), zone(net="VCC", layers=(IN1,), area=(100, 100, 150, 160)))
        o = options()
        plan = plan_vias(s, o)
        self.assertTrue(all(x > mm_to_nm(150) for x, _ in plan.positions))
        power = s.zones[1].id
        self.assertGreater(plan.result.blocked[power], 50)
        o.cross_zones = frozenset({power})
        crossed = plan_vias(s, o)
        self.assertEqual((crossed.result.blocked, crossed.result.crossed), ({}, plan.result.blocked))
        self.assertEqual(crossed.positions, plan_vias(snapshot(zone()), o).positions)

    def test_inner_planes_are_stitched_under_zones_of_another_net(self):
        whole = rect(100, 100, 200, 160)
        for name, ground in (("own zones", zone(layers=(IN1, 5))),
                             ("one zone on every layer", zone(layers=(F, IN1, 5, B), fills={IN1: whole, 5: whole}))):
            with self.subTest(name):
                front, back = zone(net="VCC", layers=(F,)), zone(net="VCC", layers=(B,))
                s, o = snapshot(ground, front, back), options()
                self.assertEqual(plan_vias(s, o).result.placed, 0)
                o.cross_zones = frozenset({front.id})
                self.assertEqual(plan_vias(s, o).result.placed, 0, "the back zone is still closed")
                o.cross_zones = frozenset({front.id, back.id})
                self.assertGreater(plan_vias(s, o).result.placed, 100)

    def test_a_zone_that_is_not_marked_still_connects_the_others(self):
        small, plane = zone(layers=(F,), area=(110, 110, 120, 120)), zone(layers=(B,), area=(100, 100, 140, 140))
        s, o = snapshot(small, plane), options(grid=2.0)
        o.skip_zones = frozenset({plane.id})
        plan = plan_vias(s, o)
        self.assertEqual(plan.result.placed, 25)
        self.assertTrue(all(small.outline.contains(Point(p)) for p in plan.positions))
        self.assertEqual(plan.result.zone_vias, {small.id: 25, plane.id: 25})
        o.skip_zones = frozenset({small.id, plane.id})
        with self.assertRaisesRegex(RuntimeError, "at least one"):
            plan_vias(s, o)

    def test_zones_that_overlap_share_one_grid(self):
        s = snapshot(zone(layers=(F,), area=(100, 100, 140, 140)), zone(layers=(B,), area=(100, 100, 143, 142)))
        p = plan_vias(s, options(grid=2.0)).positions
        self.assertGreater(len(p), 300)
        self.assertGreaterEqual(min(math.dist(a, b) for i, a in enumerate(p) for b in p[i + 1:]), mm_to_nm(2))

    def test_the_grid_moves_to_fit_in_narrow_zones(self):
        shape = rect(100, 100, 140, 101.4).union(rect(100, 100, 101.4, 140))
        narrow = zone(fills={F: shape, B: shape})
        narrow.outline = shape
        s = snapshot(narrow)
        first = plan_vias(s, options(grid=2.0)).positions
        self.assertGreater(len(first), 35)
        s.vias = [ViaData(str(i), p, mm_to_nm(0.6), mm_to_nm(0.3), "GND", 0) for i, p in enumerate(first)]
        self.assertEqual(plan_vias(s, options(grid=2.0)).positions, [], "it must not move away from its own vias")

    def test_the_grid_is_not_moved_in_vain(self):
        calls = []
        lone = zone(layers=(F,), area=(100, 100, 110, 110))
        plan_vias(snapshot(lone), options(grid=0.6), lambda _message: calls.append(1) or True)
        self.assertLess(len(calls), 3)

    def test_one_layer_zones_are_filled_only_if_asked(self):
        lone, both = zone(layers=(F,), area=(100, 100, 110, 110)), zone(area=(120, 100, 130, 110))
        s, o = snapshot(lone, both), options(grid=2.0)
        plan = plan_vias(s, o)
        self.assertEqual(plan.result.zone_vias, {lone.id: 0, both.id: 25})
        self.assertEqual(plan.result.zone_reasons, {lone.id: {"oneLayer": 25}})
        o.single_zones = frozenset({lone.id})
        self.assertEqual(plan_vias(s, o).result.zone_vias, {lone.id: 25, both.id: 25})

    def test_spots_outside_the_zones_are_not_skipped_spots(self):
        self.assertEqual(plan_vias(snapshot(zone(area=(100, 100, 110, 110))), options(grid=2.0)).result.skipped, 0)

    def test_existing_vias_are_respected(self):
        s = snapshot(zone())
        first = plan_vias(s, options()).positions
        s.vias = [ViaData(str(i), p, mm_to_nm(0.6), mm_to_nm(0.3), "GND", 0) for i, p in enumerate(first)]
        self.assertEqual(plan_vias(s, options()).result.placed, 0)

    def test_a_filled_zone_gets_vias_again_only_with_a_denser_grid(self):
        s = snapshot(zone())
        s.vias = [ViaData(str(i), p, mm_to_nm(0.45), mm_to_nm(0.2), "GND", 0)
                  for i, p in enumerate(plan_vias(s, options(0.45, 0.2, grid=1.5)).positions)]
        self.assertEqual(plan_vias(s, options(0.45, 0.2, grid=2.54)).positions, [])
        self.assertGreater(len(plan_vias(s, options(0.45, 0.2, grid=1.0)).positions), 1000)
        # Vias of other nets only need their clearance.
        for via in s.vias:
            via.net = "VCC"
        self.assertGreater(len(plan_vias(s, options(0.45, 0.2, grid=2.54)).positions), 100)

    def test_unfilled_zones_raise(self):
        with self.assertRaisesRegex(RuntimeError, "not filled"):
            plan_vias(snapshot(zone(fills={})), options())

    def test_missing_net_raises(self):
        with self.assertRaisesRegex(ValueError, "not found"):
            plan_vias(snapshot(zone()), options(net="NOPE"))

    def test_progress_can_cancel(self):
        plan = plan_vias(snapshot(zone()), options(grid=1.0), lambda _message: False)
        self.assertTrue(plan.result.cancelled)
        self.assertLess(plan.result.placed, 500)

    def test_net_class_clearance_is_used(self):
        s = snapshot(zone())
        s.net_clearance["GND"] = mm_to_nm(0.8)
        self.assertEqual(via_rules(s, options().via, "GND").clearance, mm_to_nm(0.8))


class Rules(unittest.TestCase):

    def test_validation(self):
        for bad in (float("nan"), float("inf"), 1e-7, 0.0, -1.0):
            o = StitchingOptions()
            o.grid_mm = bad
            with self.assertRaisesRegex(ValueError, "Grid"):
                o.validate()
        o = StitchingOptions()
        o.grid_mm = 0.1
        with self.assertRaisesRegex(ValueError, "smaller than the via"):
            o.validate()
        with self.assertRaisesRegex(ValueError, "Copper"):
            ViaSpec(copper_diameter_mm=float("nan")).validate()

    def test_defaults_fit_board_minimums(self):
        rules = rules_from_mapping({})  # KiCad's defaults: 0.5 / 0.3.
        o = StitchingOptions()
        fit_default_via_to_board(o.via, rules)
        self.assertGreaterEqual(o.via.copper_diameter_mm, 0.5)
        self.assertGreaterEqual(o.via.drill_diameter_mm, 0.3)
        check_board_minimums(o.via, rules)

    def test_lenient_board_keeps_small_default(self):
        o = StitchingOptions()
        fit_default_via_to_board(o.via, rules_from_mapping({"min_via_diameter": 0.2, "min_through_hole_diameter": 0.1}))
        self.assertEqual(o.via.copper_diameter_mm, 0.45)
        self.assertEqual(o.via.drill_diameter_mm, 0.20)

    def test_via_below_board_minimum_is_refused(self):
        with self.assertRaisesRegex(ValueError, "board minimum"):
            check_board_minimums(options(0.45, 0.2).via, rules_from_mapping({}))

    def test_rules_are_read_from_the_project_file(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "p.kicad_pro")
            self.assertEqual(read_design_rules(path).min_via_diameter, mm_to_nm(0.5), "defaults without a file")
            with open(path, "w", encoding="utf-8") as f:
                json.dump({"board": {"design_settings": {"rules": {"min_via_diameter": 0.55, "min_hole_clearance": 0.3}}}}, f)
            rules = read_design_rules(path)
            self.assertEqual(rules.min_via_diameter, mm_to_nm(0.55))
            self.assertEqual(rules.hole_clearance, mm_to_nm(0.3))
            self.assertEqual(rules.min_through_drill, mm_to_nm(0.3), "missing keys take KiCad's default")
            self.assertEqual(rules.source, path)
            with open(path, "w", encoding="utf-8") as f:
                f.write("{broken")
            with self.assertRaisesRegex(RuntimeError, "Could not read"):
                read_design_rules(path)


if __name__ == "__main__":
    unittest.main()
