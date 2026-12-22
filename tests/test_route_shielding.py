"""Placement engine and geometry, on snapshots built by hand. No KiCad needed.

From the plugin folder, with any Python that has shapely (the plugin's venv has it):

    python -m unittest tests.test_route_shielding
"""
import math
import tempfile
import unittest
from unittest import mock

from shapely.geometry import LineString, Point, Polygon

from pcb.geometry import board_area, dist_point_arc, mm_to_nm
from pcb.placement import build_obstacles, check_board_minimums, fit_default_via_to_board, via_rules
from pcb.snapshot import BoardSnapshot, PadData, TrackData, ViaData, ZoneData
from pcb.types import DesignRules
from tools.route_shielding.placed import Placed, bare_length, moved_by_hand, places_now, read_placed, save_placed
from tools.route_shielding.placement import plan_vias
from tools.route_shielding.route import PathPiece, build_chains, iter_shielding_points
from tools.route_shielding.tool import RouteShieldingTool
from tools.route_shielding.types import ShieldingOptions, Side
from tools.via_review import find_loose, find_off_track

MM = 1_000_000
# Via radius 0.225 + gap 0.5 + half track width 0.1
VIA_Y = 0.825
# Board minimums out of the way, except KiCad's default copper-to-edge clearance.
RULES = DesignRules(
    min_clearance=0, min_via_diameter=0, min_through_drill=0, min_via_annular_width=0,
    copper_edge_clearance=mm_to_nm(0.5), hole_clearance=0, hole_to_hole=0,
)


def P(x, y):
    return mm_to_nm(x), mm_to_nm(y)


def ring(points):
    return [P(x, y) for x, y in points]


class Board:
    """Builds a BoardSnapshot in mm."""

    def __init__(self, rules=RULES):
        self.snapshot = BoardSnapshot(rules=rules, net_names=["GND", "SIG", "VCC"])

    def track(self, a, b, width=0.2, net="SIG", selected=True, mid=None):
        self.snapshot.tracks.append(TrackData(
            start=P(*a), end=P(*b), width=mm_to_nm(width), clearance=0, net=net,
            mid=P(*mid) if mid else None, selected=selected,
        ))
        return self

    def arc(self, a, m, b, **kwargs):
        return self.track(a, b, mid=m, **kwargs)

    def via(self, position, net="GND", diameter=0.45, drill=0.2):
        self.snapshot.vias.append(ViaData(
            id="", position=P(*position), diameter=mm_to_nm(diameter), drill=mm_to_nm(drill),
            net=net, clearance=0,
        ))
        return self

    def pad(self, position, size=1.0, net="", hole=0.0, clearance=0.0):
        x, y = position
        h = size / 2
        copper = Polygon(ring([(x - h, y - h), (x + h, y - h), (x + h, y + h), (x - h, y + h)])) if size else Polygon()
        self.snapshot.pads.append(PadData(
            copper=copper, position=P(x, y), hole_radius=mm_to_nm(hole / 2),
            clearance=mm_to_nm(clearance), net=net,
        ))
        return self

    def edge(self, points, closed=False):
        pts = ring(points)
        self.snapshot.edges.append(LineString(pts + pts[:1] if closed else pts))
        return self

    def outline(self, x0, y0, x1, y1):
        return self.edge([(x0, y0), (x1, y0), (x1, y1), (x0, y1)], closed=True)

    def zone(self, x0, y0, x1, y1, layer, net="VCC"):
        area = Polygon(ring([(x0, y0), (x1, y0), (x1, y1), (x0, y1)]))
        self.snapshot.zones.append(ZoneData(
            id="", net=net, layers=[layer], outline=area, fills={layer: area}, clearance=0, thermal_gap=0,
        ))
        return self

    def keepout(self, points):
        self.snapshot.via_keepouts.append(Polygon(ring(points)))
        return self


def options(side=Side.BOTH, pitch=1.0, offset=0.5, net="GND"):
    o = ShieldingOptions()
    o.side, o.pitch_mm, o.offset_mm, o.net_name = side, pitch, offset, net
    return o


def run(board: Board, **kwargs):
    return plan_vias(board.snapshot, options(**kwargs))


def mm_positions(plan):
    return [(round(x / MM, 3), round(y / MM, 3)) for x, y in plan.positions]


def ys(plan):
    return {y for _, y in mm_positions(plan)}


class Review(unittest.TestCase):
    """What tells that a shield is no longer right."""

    def shielded(self, build):
        """The board of 'build' with the vias of its shield, as they are placed."""
        plan = run(build())
        self.assertGreater(plan.result.placed, 5)
        return [ViaData(str(i), p, mm_to_nm(0.45), mm_to_nm(0.2), "GND", 0) for i, p in enumerate(plan.positions)]

    def off(self, board, vias, tracks=()):
        return len(find_off_track(board.snapshot, vias, list(tracks), mm_to_nm(0.5)))

    def test_a_shield_as_it_was_placed_is_right(self):
        def bent():
            return (Board().track((0, 0), (10, 0)).track((10, 0), (15, 5), width=0.4).track((15, 5), (15, 12))
                    .arc((15, 12), (18, 15), (21, 12)))
        self.assertEqual(self.off(bent(), self.shielded(bent)), 0)

    def test_it_notices_a_track_that_moved_or_changed_its_width(self):
        vias = self.shielded(lambda: Board().track((0, 0), (10, 0)))
        self.assertEqual(self.off(Board().track((0, 0.05), (10, 0.05)), vias), len(vias))
        self.assertEqual(self.off(Board().track((0, 0), (10, 0), width=0.3), vias), len(vias))
        self.assertEqual(self.off(Board(), vias), len(vias))
        self.assertEqual(self.off(Board().track((0, 0), (5, 0)), vias), sum(x > 5 * MM for via in vias for x in via.position[:1]))

    def test_tracks_of_the_net_of_the_vias_count_only_if_they_were_shielded(self):
        vias = self.shielded(lambda: Board().track((0, 0), (10, 0)))
        board = Board().track((0, 0), (10, 0), net="GND")
        board.snapshot.tracks[0].id = "t"
        self.assertEqual(self.off(board, vias), len(vias))
        self.assertEqual(self.off(board, vias, ["t"]), 0)

    def test_it_counts_the_vias_that_do_not_join_two_layers(self):
        vias = [ViaData(str(x), P(x, 0), mm_to_nm(0.45), mm_to_nm(0.2), "GND", 0) for x in (1, 11)]
        board = Board().zone(0, -5, 20, 5, 1, net="GND").zone(0, -5, 10, 5, 2, net="GND")
        self.assertEqual(find_loose(board.snapshot, vias, frozenset()), (["11"], []))
        board.snapshot.zones[0].id = "one"
        self.assertEqual(find_loose(board.snapshot, vias, frozenset({"one"})), ([], []))
        board.track((11, 0), (12, 0), net="GND")
        board.snapshot.tracks[0].layer = 2
        self.assertEqual(find_loose(board.snapshot, vias, frozenset()), ([], []))
        board.snapshot.zones[0].fills = {}
        self.assertEqual(find_loose(board.snapshot, vias, frozenset()), ([], ["1", "11"]))

    def test_it_knows_who_moved_when_the_board_is_turned_or_flipped(self):
        vias = self.shielded(lambda: Board().track((0, 0), (10, 0)).track((10, 0), (15, 5)))
        placed = Placed({via.id: via.position for via in vias}, ["SIG"])
        for flip in (1, -1):
            turn = complex(math.cos(0.7), math.sin(0.7))
            for via in vias:
                x, y = placed.places[via.id]
                z = complex(x * flip, y) * turn + complex(3 * MM, -MM)
                via.position = round(z.real), round(z.imag)
            self.assertEqual(moved_by_hand(placed, places_now(placed.places, vias), vias), set())
            x, y = vias[4].position
            vias[4].position = x + mm_to_nm(0.2), y
            now = places_now(placed.places, vias)
            self.assertEqual(moved_by_hand(placed, now, vias), {"4"})
            self.assertLess(math.dist(now["4"], (x, y)), 1000)

    def test_it_measures_what_has_no_vias_beside_it(self):
        def bent():
            return Board().track((0, 0), (10, 0)).track((10, 0), (15, 5), width=0.4).arc((15, 5), (17, 10), (15, 15))
        points = [via.position for via in self.shielded(bent)]
        gap = mm_to_nm(0.725)
        self.assertLess(bare_length(bent().snapshot.tracks, points, gap, MM), 0.5)
        longer = bent().track((0, 0), (-5, 0)).snapshot.tracks
        self.assertAlmostEqual(bare_length(longer, points, gap, MM), 4.4, delta=0.1)
        self.assertEqual(bare_length(Board().track((0, 0), (5, 0)).snapshot.tracks, [], gap, MM), 5)

    def test_what_is_kept_can_be_read_again(self):
        with tempfile.TemporaryDirectory() as folder:
            self.assertEqual(read_placed(folder), {})
            a, b = Placed({"v": (1, -2), "w": None}, ["SIG"], ["t"], 1.5), Placed({}, [])
            save_placed(folder, {"a": a})
            save_placed(folder, {"b": b})
            self.assertEqual(read_placed(folder), {"a": a, "b": b})


class ReviewOfOldGroups(unittest.TestCase):
    """The ones made before their places were kept."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = folder.name
        self.board = Board().track((0, 0), (10, 0))
        plan = run(self.board)
        self.vias = [ViaData(str(i), p, mm_to_nm(0.45), mm_to_nm(0.2), "GND", 0) for i, p in enumerate(plan.positions)]
        self.board.snapshot.vias = self.vias
        self.track, = self.board.snapshot.tracks
        self.track.id = "t"
        self.tool = RouteShieldingTool(mock.Mock())
        self.options = {"tracks": ["t"], "offset": 0.5, "pitch": 1.0}

    def review(self):
        row = {"id": "g", "marks": {}}
        self.tool._review_route(row, self.board.snapshot, self.vias, self.options, self.folder)
        return row

    def remember(self, accept):
        groups = {"g": (self.vias, self.options)}
        with mock.patch.object(self.tool, "_read_groups", lambda ids: (self.board.snapshot, self.folder, read_placed(self.folder), groups)):
            self.tool.remember(["g"], accept)

    def move(self, via, mm):
        via.position = via.position[0], via.position[1] + mm_to_nm(mm)

    def test_a_right_one_is_remembered_and_then_who_moved_is_known(self):
        self.assertTrue(self.review()["unsaved"])
        self.remember(False)
        self.assertFalse(self.review()["unsaved"])
        self.move(self.vias[3], 0.3)
        self.assertEqual(self.review()["off"], 0)
        self.track.width += mm_to_nm(0.1)
        self.assertEqual(self.review()["off"], len(self.vias) - 1)

    def test_a_wrong_one_keeps_warning_until_it_is_accepted(self):
        self.move(self.vias[3], 0.3)
        self.remember(False)
        first = self.review()
        self.assertEqual(first["off"], 1)
        self.move(self.vias[3], 0.1)
        self.assertNotEqual(self.review()["marks"]["off"], first["marks"]["off"])
        self.remember(True)
        self.move(self.vias[3], 0.1)
        self.assertEqual(self.review()["off"], 0)

    def test_what_has_no_vias_is_said_from_the_start(self):
        self.board.track((10, 0), (20, 0))
        self.remember(False)
        row = self.review()
        self.assertTrue(row["partial"])
        self.assertAlmostEqual(row["bare"], 9.4, delta=0.2)


class SidesAndPitch(unittest.TestCase):

    def test_left_is_left_on_screen(self):
        # Y grows downwards: travelling towards +X, left is -Y.
        self.assertEqual(ys(run(Board().track((0, 0), (5, 0)), side=Side.LEFT)), {-VIA_Y})

    def test_right_is_right_on_screen(self):
        self.assertEqual(ys(run(Board().track((0, 0), (5, 0)), side=Side.RIGHT)), {VIA_Y})

    def test_side_stays_the_same_across_opposite_segments(self):
        board = Board().track((0, 0), (5, 0)).track((10, 0), (5, 0))
        self.assertEqual(len(ys(run(board, side=Side.LEFT))), 1)

    def test_pitch_is_kept_across_short_segments(self):
        board = Board()
        for i in range(10):
            board.track((i * 0.5, 0), ((i + 1) * 0.5, 0))
        plan = run(board, side=Side.LEFT, pitch=2.0)
        self.assertEqual(sorted(x for x, _ in mm_positions(plan)), [0.0, 2.0, 4.0])

    def test_pitch_is_kept_when_segments_are_stored_shuffled(self):
        board = Board()
        for i in (3, 0, 2, 1):
            board.track((i * 2.5, 0), ((i + 1) * 2.5, 0))
        plan = run(board, side=Side.LEFT, pitch=2.0)
        self.assertEqual(sorted(x for x, _ in mm_positions(plan)), [0.0, 2.0, 4.0, 6.0, 8.0, 10.0])

    def test_branch_splits_the_route(self):
        pieces = [
            PathPiece((0, 0), (5, 0), 0),
            PathPiece((5, 0), (10, 0), 0),
            PathPiece((5, 0), (5, 5), 0),
        ]
        self.assertEqual(len(build_chains(pieces)), 3)

    def test_closed_loop_is_a_single_route(self):
        square = [(0, 0), (10, 0), (10, 10), (0, 10)]
        pieces = [PathPiece(a, b, 0) for a, b in zip(square, square[1:] + square[:1])]
        self.assertEqual([len(c) for c in build_chains(pieces)], [4])

    def test_gap_is_measured_edge_to_edge(self):
        plan = run(Board().track((0, 0), (5, 0), width=1.0), side=Side.LEFT, offset=0.5)
        # 0.5 (half track) + 0.5 (gap) + 0.225 (via radius)
        self.assertEqual(ys(plan), {-1.225})

    def test_only_selected_tracks_are_shielded(self):
        board = Board().track((0, 0), (5, 0)).track((0, 10), (5, 10), selected=False)
        self.assertEqual(ys(run(board, side=Side.LEFT)), {-VIA_Y})


class Arcs(unittest.TestCase):

    def test_vias_follow_the_curve(self):
        plan = run(Board().arc((0, 0), (5, 5), (10, 0)), side=Side.BOTH, pitch=1.5)
        self.assertGreater(plan.result.placed, 0)
        for x, y in mm_positions(plan):
            self.assertAlmostEqual(abs(math.hypot(x - 5, y) - 5), VIA_Y, delta=0.002)

    def test_via_is_not_placed_on_unselected_arc(self):
        board = Board().arc((0, 0), (5, 5), (10, 0), selected=False)
        board.track((4, 5 - VIA_Y), (6, 5 - VIA_Y))
        plan = run(board, side=Side.RIGHT, pitch=1.0)
        self.assertNotIn((5.0, 5.0), mm_positions(plan))

    def test_distance_outside_the_sweep_uses_the_endpoints(self):
        d = dist_point_arc(*P(5, -5), *P(0, 0), *P(5, 5), *P(10, 0))
        self.assertAlmostEqual(d / MM, math.hypot(5, 5), places=3)

    def test_distance_inside_the_sweep_uses_the_radius(self):
        d = dist_point_arc(*P(5, 7), *P(0, 0), *P(5, 5), *P(10, 0))
        self.assertAlmostEqual(d / MM, 2.0, places=3)

    def test_offset_never_crosses_the_center_of_an_arc(self):
        chain = build_chains([PathPiece((0, 0), (2 * MM, 0), 0, mid=(MM, MM))])[0]
        for left in (True, False):
            for x, y in iter_shielding_points(chain, MM // 2, 3 * MM, left):
                self.assertGreater(math.hypot(x - MM, y), 3.5 * MM)


class BoardEdges(unittest.TestCase):

    def assertOnlySafeSide(self, board):
        plan = run(board.track((0, 0), (5, 0)), side=Side.BOTH)
        self.assertGreater(plan.result.skipped, 0)
        self.assertEqual(ys(plan), {VIA_Y})

    def test_closed_outline(self):
        self.assertOnlySafeSide(Board().outline(-5, -0.3, 15, 10))

    def test_arc_edge(self):
        board = Board().edge([(-20, 0.5), (2.5, -0.3), (25, 0.5)])
        self.assertEqual(run(board.track((0, 0), (5, 0)), side=Side.LEFT).result.placed, 0)

    def test_via_cannot_jump_outside_the_board(self):
        board = Board().outline(-5, -1, 15, 10).track((0, 0), (5, 0))
        self.assertEqual(ys(run(board, side=Side.BOTH, offset=2.0)), {2.325})

    def test_via_cannot_fall_into_a_cutout(self):
        board = Board().outline(-20, -20, 20, 20).outline(-10, -10, 10, -1.5).track((0, 0), (5, 0))
        self.assertEqual(ys(run(board, side=Side.BOTH, offset=2.0)), {2.325})

    def test_open_outline_only_applies_edge_clearance(self):
        self.assertOnlySafeSide(Board().edge([(-5, -0.3), (15, -0.3)]))

    def test_board_without_outline_has_no_limits(self):
        self.assertEqual(run(Board().track((0, 0), (5, 0))).result.skipped, 0)

    def test_edge_clearance_comes_from_the_board_rules(self):
        # Via at y=-0.825 with radius 0.225 is 0.425 from the edge at y=-1.475.
        for edge_clearance, placed in ((0.4, 6), (0.45, 0)):
            rules = DesignRules(0, 0, 0, 0, mm_to_nm(edge_clearance), 0, 0)
            board = Board(rules).edge([(-5, -1.475), (15, -1.475)]).track((0, 0), (5, 0))
            with self.subTest(edge_clearance=edge_clearance):
                self.assertEqual(run(board, side=Side.LEFT).result.placed, placed)


class BoardArea(unittest.TestCase):

    def square(self, x0, y0, x1, y1):
        pts = ring([(x0, y0), (x1, y0), (x1, y1), (x0, y1)])
        return LineString(pts + pts[:1])

    def test_outline_with_cutout_and_island(self):
        area = board_area([self.square(0, 0, 30, 30), self.square(5, 5, 25, 25), self.square(10, 10, 20, 20)])
        inside = lambda x, y: area.contains(Point(P(x, y)))  # noqa: E731
        self.assertEqual((inside(2, 2), inside(7, 7), inside(15, 15), inside(40, 40)), (True, False, True, False))

    def test_circle_cutout(self):
        circle = Point(P(15, 15)).buffer(3 * MM).exterior
        area = board_area([self.square(0, 0, 30, 30), circle])
        self.assertFalse(area.contains(Point(P(15, 15))))
        self.assertTrue(area.contains(Point(P(2, 2))))

    def test_outline_made_of_separate_lines(self):
        corners = [(0, 0), (10, 0), (10, 10), (0, 10)]
        lines = [LineString(ring([a, b])) for a, b in zip(corners, corners[1:] + corners[:1])]
        self.assertAlmostEqual(board_area(lines).area / MM ** 2, 100)

    def test_open_lines_give_no_area(self):
        self.assertIsNone(board_area([LineString(ring([(0, 0), (10, 0), (10, 10)]))]))
        self.assertIsNone(board_area([self.square(0, 0, 10, 10), LineString(ring([(20, 0), (30, 0)]))]))
        self.assertIsNone(board_area([]))


class Keepouts(unittest.TestCase):

    def test_keepout_counts_the_via_radius(self):
        # Vias at |y|=0.825 with radius 0.225: the centre is outside, the copper overlaps 0.175 mm.
        board = Board().track((0, 0), (5, 0))
        board.keepout([(-5, -0.875), (10, -0.875), (10, -5), (-5, -5)])
        board.keepout([(-5, 0.875), (10, 0.875), (10, 5), (-5, 5)])
        self.assertEqual(run(board).result.placed, 0)


class Nets(unittest.TestCase):

    def test_same_net_track_does_not_block(self):
        board = Board().track((0, 0), (5, 0)).track((0, -0.725), (5, -0.725), net="GND", selected=False)
        result = run(board, side=Side.LEFT).result
        self.assertEqual((result.placed, result.skipped), (6, 0))

    def test_other_net_track_blocks(self):
        board = Board().track((0, 0), (5, 0)).track((0, -0.725), (5, -0.725), net="VCC", selected=False)
        self.assertEqual(run(board, side=Side.LEFT).result.placed, 0)

    def test_via_never_lands_inside_a_same_net_pad(self):
        board = Board().track((0, 0), (5, 0)).pad((2, -VIA_Y), net="GND")
        self.assertNotIn((2.0, -VIA_Y), mm_positions(run(board, side=Side.LEFT)))

    def test_same_net_pad_needs_no_clearance(self):
        # One via at x=0 (radius 0.225); the pad is 0.1 mm away, less than the 0.127 clearance.
        rules = DesignRules(mm_to_nm(0.127), 0, 0, 0, 0, 0, 0)
        placed = {}
        for net in ("GND", "VCC"):
            board = Board(rules).track((0, 0), (0.5, 0)).pad((0.825, -VIA_Y), net=net)
            placed[net] = run(board, side=Side.LEFT).result.placed
        self.assertEqual(placed, {"GND": 1, "VCC": 0})

    def test_other_net_pad_blocks(self):
        board = Board().track((0, 0), (5, 0)).pad((2, -VIA_Y), net="VCC")
        self.assertEqual(run(board, side=Side.LEFT).result.skipped, 1)

    def test_pad_clearance_override_is_used(self):
        # Pad edge at y=-1.5; via edge at -1.05: 0.45 apart.
        for clearance, placed in ((0.4, 6), (0.5, 0)):
            board = Board().track((0, 0), (5, 0)).pad((2.5, -6.5), size=10, net="VCC", clearance=clearance)
            with self.subTest(clearance=clearance):
                self.assertEqual(run(board, side=Side.LEFT).result.placed, placed)

    def test_bare_hole_blocks(self):
        board = Board().track((0, 0), (5, 0)).pad((2, -VIA_Y), size=0, hole=0.5)
        self.assertEqual(run(board, side=Side.LEFT).result.skipped, 1)

    def test_net_class_clearance_of_the_target_net_is_used(self):
        board = Board().track((0, 0), (5, 0))
        board.snapshot.net_clearance["GND"] = mm_to_nm(0.6)
        rules = via_rules(board.snapshot, options().via, "GND")
        self.assertEqual(rules.clearance, mm_to_nm(0.6))
        # The selected track is now too close for every via.
        with self.assertRaisesRegex(ValueError, "gap must be at least 0.6 mm"):
            run(board, side=Side.LEFT, pitch=2.0)
        self.assertEqual(run(board, side=Side.LEFT, pitch=2.0, offset=0.6).result.placed, 3)

    def test_missing_net_is_reported(self):
        with self.assertRaisesRegex(ValueError, "not found"):
            run(Board().track((0, 0), (5, 0)), net="NOPE")


class ExistingVias(unittest.TestCase):

    def test_second_run_does_not_duplicate_vias(self):
        board = Board().track((0, 0), (5, 0))
        first = run(board)
        for x, y in mm_positions(first):
            board.via((x, y))
        result = run(board).result
        self.assertEqual((result.placed, result.skipped), (0, 12))

    def test_new_vias_keep_apart_where_routes_meet(self):
        # Two routes that meet at a right angle: their inner vias would overlap at the corner.
        board = Board().track((0, 0), (5, 0)).track((5, 0), (5, 5)).track((5, 0), (10, 0))
        plan = run(board, side=Side.BOTH)
        rules = via_rules(board.snapshot, options().via, "GND")
        for i, (ax, ay) in enumerate(plan.positions):
            for bx, by in plan.positions[i + 1:]:
                self.assertGreaterEqual(math.hypot(ax - bx, ay - by), rules.via_to_via)


class Connection(unittest.TestCase):

    def test_vias_do_not_depend_on_the_copper_of_their_net(self):
        def placed(board):
            result = run(board, side=Side.LEFT).result
            return result.placed, result.loose

        def route():
            return Board().track((0, 0), (5, 0))

        f_cu, b_cu = 3, 34
        self.assertEqual(placed(route()), (6, 6))
        one = route().zone(-5, -5, 9, 5, f_cu, net="GND")
        self.assertEqual(placed(one), (6, 6))
        self.assertEqual(placed(one.zone(-5, -5, 2.5, 5, b_cu, net="GND")), (6, 3))
        guard = route().zone(-5, -5, 9, 5, b_cu, net="GND").track((0, -VIA_Y), (5, -VIA_Y), net="GND", selected=False)
        guard.snapshot.tracks[-1].layer = f_cu
        self.assertEqual(placed(guard), (6, 0))


class Pairs(unittest.TestCase):

    def test_no_vias_between_the_tracks_of_a_pair(self):
        for one, other, inside in (("D+", "D-", 0), ("/USB_N", "/USB_P", 0), ("A", "B", 11)):
            with self.subTest(one):
                board = Board().track((0, 0), (10, 0), net=one).track((0, 3), (10, 3), net=other)
                plan = run(board)
                between = [y for _, y in mm_positions(plan) if 0 < y < 1.5]
                self.assertEqual((len(between), plan.result.reasons.get("pair", 0)), (inside, 0 if inside else 22))
                self.assertEqual(sum(y < 0 or y > 3 for _, y in mm_positions(plan)), 22)


class Walls(unittest.TestCase):

    def test_the_wall_has_no_opening_at_corners_and_arcs(self):
        corner = Board().track((0, 0), (10.3, 0)).track((10.3, 0), (10.3, 10))
        curve = Board().track((0, 0), (10, 0)).arc((10, 0), (12.121, 0.879), (13, 3)).track((13, 3), (13, 10))
        for name, board in (("corner", corner), ("arc", curve)):
            with self.subTest(name):
                wall = run(board, side=Side.LEFT, pitch=1.27).positions
                gaps = [math.dist(a, b) / MM for a, b in zip(wall, wall[1:])]
                self.assertLess(max(gaps), 1.272)
                self.assertGreater(min(gaps), 1.0)

    def test_a_gap_equal_to_the_clearance_leaves_no_holes_in_a_corner(self):
        rules = DesignRules(mm_to_nm(0.127), 0, 0, 0, 0, 0, 0)
        for turn in ((5.6, 5.6), (5.6, 0), (3.1, 5.3), (5.6, -2)):
            for side in (Side.LEFT, Side.RIGHT):
                with self.subTest(turn=turn, side=side):
                    plan = run(Board(rules).track(turn, (0, 0)).track((0, 0), (0, -15)), side=side, pitch=0.6, offset=0.127)
                    gaps = [math.dist(a, b) / MM for a, b in zip(plan.positions, plan.positions[1:])]
                    self.assertEqual(plan.result.skipped, 0, plan.result.reasons)
                    self.assertGreater(min(gaps), 0.5999)
                    self.assertLess(max(gaps), 0.95)

    def test_another_pitch_does_not_mix_with_the_vias_there_are(self):
        board = Board().track((0, 0), (20, 0))
        for position in mm_positions(run(board, pitch=1.27)):
            board.via(position)
        self.assertEqual(run(board, pitch=2.0).result.reasons, {"existingVia": 22})


class BoardRules(unittest.TestCase):

    def test_default_via_grows_to_the_board_minimums(self):
        o = ShieldingOptions()
        fit_default_via_to_board(o.via, DesignRules(0, mm_to_nm(0.6), mm_to_nm(0.3), mm_to_nm(0.15), 0, 0, 0))
        self.assertAlmostEqual(o.via.drill_diameter_mm, 0.3)
        self.assertAlmostEqual(o.via.copper_diameter_mm, 0.6)

    def test_via_below_the_minimums_is_refused(self):
        rules = DesignRules(0, mm_to_nm(0.6), 0, 0, 0, 0, 0)
        with self.assertRaisesRegex(ValueError, "board minimum"):
            check_board_minimums(options().via, rules)

    def test_the_pitch_respects_the_distance_between_holes(self):
        with self.assertRaisesRegex(ValueError, "at least 1.2 mm"):
            run(Board(DesignRules(0, 0, 0, 0, 0, 0, mm_to_nm(1.0))).track((0, 0), (5, 0)), pitch=1.0)

    def test_extra_clearance_is_added_to_the_other_nets_only(self):
        rules = DesignRules(mm_to_nm(0.127), 0, 0, 0, 0, 0, 0)
        # The edge of the VCC track is 0.3 mm away from the vias.
        board = Board(rules).track((0, 0), (5, 0)).track((0, -1.35), (5, -1.35), width=0.2, net="VCC", selected=False)
        o = options(side=Side.LEFT, offset=0.4)
        for extra, placed in ((0, 6), (0.09, 6), (0.2, 0)):
            o.extra_clearance_mm = extra
            self.assertEqual(plan_vias(board.snapshot, o).result.placed, placed, extra)
        # The route itself keeps the gap that was asked.
        o.extra_clearance_mm, o.side = 0.5, Side.RIGHT
        self.assertEqual(plan_vias(board.snapshot, o).result.placed, 6)

    def test_zones_of_other_nets_block_and_can_be_crossed(self):
        f_cu, in1_cu, b_cu = 3, 4, 34
        for layer, cross, expected in ((b_cu, False, 3), (b_cu, True, 6), (in1_cu, False, 3), (in1_cu, True, 6)):
            with self.subTest(layer=layer, cross=cross):
                board = Board().track((0, 0), (5, 0)).zone(2.5, -5, 9, 5, layer).zone(-5, -5, 9, 5, f_cu, net="GND")
                o = options(side=Side.LEFT)
                zone = board.snapshot.zones[0]
                zone.id = "power"
                o.cross_zones = frozenset({"power"}) if cross else frozenset()
                plan = plan_vias(board.snapshot, o)
                self.assertEqual(plan.result.placed, expected)
                self.assertEqual((plan.result.blocked, plan.result.crossed), ({}, {"power": 3}) if cross else ({"power": 3}, {}))

    def test_obstacles_accept_an_empty_board(self):
        snapshot = Board().snapshot
        index = build_obstacles(snapshot, via_rules(snapshot, options().via, "GND"), "GND")
        self.assertFalse(index.collides(0, 0))


class Validation(unittest.TestCase):

    def test_gap_and_pitch_below_the_board_clearance_are_explained(self):
        board = Board(DesignRules(mm_to_nm(0.2), 0, 0, 0, 0, 0, 0)).track((0, 0), (5, 0))
        with self.assertRaisesRegex(ValueError, "gap must be at least 0.2 mm"):
            run(board, offset=0.1)
        with self.assertRaisesRegex(ValueError, "pitch must be at least 0.65 mm"):
            run(board, pitch=0.6)

    def test_nothing_selected_is_reported(self):
        with self.assertRaisesRegex(RuntimeError, "No tracks selected"):
            run(Board().track((0, 0), (5, 0), selected=False))


if __name__ == "__main__":
    unittest.main()
