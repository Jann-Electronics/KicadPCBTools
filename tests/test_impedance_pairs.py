"""Differential pair spacing, without KiCad."""
import math
import unittest

from tools.impedance_profiles.pairs import Path, complement, couple, spread

WIDTH = 200_000
CENTRE = 400_000


def nm(point):
    return round(point[0] * 1e6), round(point[1] * 1e6)


def route(net, *points, width=WIDTH):
    """Straight segments, or an arc where the point is (middle, end)."""
    paths, at = [], points[0]
    for point in points[1:]:
        mid, end = point if isinstance(point[0], tuple) else (None, point)
        paths.append(Path(net, nm(at), nm(end), width, nm(mid) if mid else None))
        at = end
    return paths


def on_circle(radius, degrees):
    return radius * math.cos(math.radians(degrees)), radius * math.sin(math.radians(degrees))


class Pairs(unittest.TestCase):
    def couple(self, paths):
        return couple(paths, lambda width: 3 * width)

    def open_to(self, paths, centre, fixed=()):
        """The segments as they end up, with the ones that join them, and the ones that could not be moved."""
        couplings = self.couple(paths)
        moves = spread(paths, couplings, {i: centre for i in couplings}, {(net, nm(p)) for net, p in fixed}, {})
        after = [Path(p.net, *(moves.points[i][0], moves.points[i][2]), p.width, moves.points[i][1]) if i in moves.points else p
                 for i, p in enumerate(paths)]
        return after + [Path(paths[i].net, a, b, WIDTH) for i, a, b in moves.joints], moves.stuck

    def assert_joined(self, before, after):
        """Each net is still a single path between the same two ends."""
        def loose(paths, net):
            points = [p for path in paths if path.net == net for p in (path.start, path.end)]
            return {p for p in points if points.count(p) == 1}
        for net in {p.net for p in before}:
            self.assertEqual(loose(after, net), loose(before, net))

    def test_the_other_net_of_a_pair(self):
        for net, other in (("USB.DP", "USB.DN"), ("/CAN_N", "/CAN_P"), ("D+", "D-"), ("TX_P_1", "TX_N_1"),
                           ("GND", None), ("+5V0", None), ("SDA", None), ("P", None), ("", None)):
            with self.subTest(net):
                self.assertEqual(complement(net), other)

    def test_only_tracks_side_by_side_are_coupled(self):
        paths = [*route("D+", (0, 0), (10, 0), (12, 2)), *route("D-", (0, 0.4), (4, 0.4), (9.8, 0.4), (9.8, 3)),
                 *route("GND", (0, -0.4), (10, -0.4))]
        found = self.couple(paths)
        self.assertEqual({a: (round(c.distance), c.partners) for a, c in found.items()},
                         {0: (CENTRE, [2, 3]), 2: (CENTRE, [0]), 3: (CENTRE, [0])})

    def test_a_short_stretch_beside_a_long_track_is_not_a_pair(self):
        self.assertEqual(self.couple([*route("D+", (0, 0), (2.8, 0)), *route("D-", (0, 0.5), (0.75, 0.5))]), {})

    def test_too_far_apart_is_not_a_pair(self):
        self.assertEqual(self.couple([*route("D+", (0, 0), (5, 0)), *route("D-", (0, 0.81), (5, 0.81))]), {})

    def test_the_gap_opens_the_same_to_both_sides_and_corners_meet_again(self):
        corner = 0.4 * math.tan(math.radians(22.5))
        before = [*route("D+", (-1, -1), (0, 0), (10, 0), (15, 5), (16, 5)),
                  *route("D-", (-1, 1.4), (0, 0.4), (10 - corner, 0.4), (14.6, 5 + corner), (14.6, 7))]
        after, stuck = self.open_to(before, 500_000)
        self.assertEqual(stuck, set())
        self.assertEqual(len(after), len(before))
        self.assert_joined(before, after)
        self.assertEqual((after[1].start[1], after[1].end[1], after[5].start[1]), (-50_000, -50_000, 450_000))
        self.assertTrue(all(abs(c.distance - 500_000) < 5 for c in self.couple(after).values()))
        self.assertEqual(len(self.couple(after)), 4)
        # The 45 degree exit keeps its angle.
        self.assertAlmostEqual(after[0].direction[0], after[0].direction[1], places=4)

    def test_the_gap_also_closes(self):
        before = [*route("D+", (-1, -1), (0, 0), (10, 0), (11, -1)), *route("D-", (-1, 1.4), (0, 0.4), (10, 0.4), (11, 1.4))]
        after, stuck = self.open_to(before, 300_000)
        self.assertEqual((stuck, after[1].start[1], after[4].start[1]), (set(), 50_000, 350_000))
        self.assert_joined(before, after)

    def test_ends_stay_in_place_and_get_a_short_joint(self):
        before = [*route("D+", (0, 0), (5, 0), (10, 0)), *route("D-", (0, 0.4), (10, 0.4))]
        after, stuck = self.open_to(before, 500_000, fixed=[("D+", (5, 0))])
        self.assertEqual(stuck, set())
        self.assert_joined(before, after)
        joints = after[len(before):]
        self.assertEqual(len(joints), 6)
        self.assertEqual({(abs(j.end[0] - j.start[0]), abs(j.end[1] - j.start[1])) for j in joints}, {(50_000, 50_000)})
        self.assertEqual((after[0].start, after[0].end), ((50_000, -50_000), (4_950_000, -50_000)))

    def test_a_pair_that_goes_on_alone_in_a_straight_line(self):
        before = [*route("D+", (0, 0), (5, 0), (15, 0)), *route("D-", (0, 0.4), (5, 0.4), (5, 3))]
        after, stuck = self.open_to(before, 500_000)
        self.assertEqual(stuck, set())
        self.assertEqual(after[1], before[1])
        self.assert_joined(before, after)

    def test_round_corners_keep_their_centre(self):
        def turn(net, radius):
            return route(net, (-5, -radius), (0, -radius), (on_circle(radius, -45), (radius, 0)), (radius, 5))
        before = [*turn("D+", 2), *turn("D-", 2.4)]
        after, stuck = self.open_to(before, 500_000)
        self.assertEqual(stuck, set())
        self.assert_joined(before, after)
        for arc, radius in ((after[1], 1_950_000), (after[4], 2_450_000)):
            self.assertAlmostEqual(arc.circle[2], radius, delta=5)
            self.assertLess(math.dist(arc.circle[:2], (0, 0)), 10)

    def test_a_pair_without_room_stays_whole(self):
        # The 0.06 mm segment between two fixed ends is too short for both joins.
        before = [*route("D+", (0, 0), (0.06, 0)), *route("D-", (0, 0.4), (0.06, 0.4)),
                  *route("D+", (20, 0), (30, 0)), *route("D-", (20, 0.4), (30, 0.4))]
        after, stuck = self.open_to(before, 500_000)
        self.assertEqual(stuck, {0, 1})
        self.assertEqual(after[:2], before[:2])
        self.assertEqual(after[2].start[1], -50_000)

    def test_what_touches_the_middle_is_not_left_behind(self):
        pair = [*route("D+", (0, 0), (10, 0)), *route("D-", (0, 0.4), (10, 0.4))]
        branch = [*pair, *route("D+", (5, 0), (5, -3))]
        # It still touches at 0.05 mm, half the shift of the centre distance, but not at 0.15.
        self.assertEqual([self.open_to(branch, centre)[1] for centre in (500_000, 700_000)], [set(), {0, 1}])
        self.assertEqual(self.open_to(pair, 700_000, fixed=[("D+", (5, 0))])[1], {0, 1})
        self.assertEqual(self.open_to(pair, 700_000, fixed=[("D-", (5, 0)), ("D+", (5, -2)), ("D+", (0.05, 0))])[1], set())

    def test_what_touches_the_middle_of_a_round_corner(self):
        def turn(net, radius):
            return route(net, (-5, -radius), (0, -radius), (on_circle(radius, -45), (radius, 0)), (radius, 5))
        paths = [*turn("D+", 2), *turn("D-", 2.4)]
        self.assertIn(1, self.open_to(paths, 700_000, fixed=[("D+", on_circle(2, -30))])[1])
        self.assertEqual(self.open_to(paths, 700_000, fixed=[("D+", on_circle(2, 150))])[1], set())

    def test_the_same_distance_moves_nothing(self):
        before = [*route("D+", (0, 0), (5, 0)), *route("D-", (0, 0.4), (5, 0.4))]
        self.assertEqual(self.open_to(before, CENTRE + 900), (before, set()))


if __name__ == "__main__":
    unittest.main()
