"""Tests of the pure geometry. No KiCad needed.

From the plugin folder: python -m unittest tests.test_zone_geometry
"""
import math
import random
import unittest

from tools.zone_corner_rounding.geometry import (
    collapse_fillets,
    fit_tangent_scales,
    flatten_arc,
    interior_angle_deg,
    round_corner,
    segments_for_arc,
    signed_area,
    tangent_distance,
)

MM = 1_000_000
SQUARE = [(0, 0), (20 * MM, 0), (20 * MM, 20 * MM), (0, 20 * MM)]
L_SHAPE = [(0, 0), (20 * MM, 0), (20 * MM, 10 * MM), (10 * MM, 10 * MM), (10 * MM, 20 * MM), (0, 20 * MM)]


def rounded(vertices, radii_nm, segments=8):
    """Rounds as the versions with fixed segments did; None means an error."""
    n = len(vertices)
    out = []
    for i, vertex in enumerate(vertices):
        if not radii_nm[i]:
            out.append(vertex)
            continue
        arc, err = round_corner(vertices[i - 1], vertex, vertices[(i + 1) % n], radii_nm[i], segments=segments)
        assert err is None, err
        out.extend(arc)
    clean = [out[0]]
    for point in out[1:]:
        if point != clean[-1]:
            clean.append(point)
    if clean[-1] == clean[0]:
        clean.pop()
    return clean


def random_polygon(rng):
    n = rng.randint(3, 16)
    while True:
        angles = sorted(rng.uniform(0, 2 * math.pi) for _ in range(n))
        if min((angles[(i + 1) % n] - angles[i]) % (2 * math.pi) for i in range(n)) >= 0.15:
            break
    cx, cy = rng.uniform(-1e8, 1e8), rng.uniform(-1e8, 1e8)
    points = [(int(cx + rng.uniform(5e6, 6e7) * math.cos(a)), int(cy + rng.uniform(5e6, 6e7) * math.sin(a)))
              for a in angles]
    if rng.random() < 0.5:
        points.reverse()
    return points


def random_radii(rng, points):
    n = len(points)
    radii = [0] * n
    for i in range(n):
        if rng.random() >= 0.75:
            continue
        prev_xy, vert, next_xy = points[i - 1], points[i], points[(i + 1) % n]
        unit = tangent_distance(prev_xy, vert, next_xy, 1.0)
        if unit <= 0:
            continue
        angle = abs(interior_angle_deg(prev_xy, vert, next_xy))
        if min(angle, 360 - angle) < 5 or min(angle, 360 - angle) > 175:
            continue
        room = 0.45 * min(math.dist(vert, prev_xy), math.dist(vert, next_xy))
        radius = int(rng.uniform(0.05, 1.0) * room / unit)
        radii[i] = radius if radius >= 50_000 else 0
    return radii


class CollapseFillets(unittest.TestCase):

    def assert_recovers(self, vertices, radii_nm, outline, tolerance_nm=200):
        got, got_radii = collapse_fillets(outline)
        self.assertEqual(len(got), len(vertices))
        start = min(range(len(got)), key=lambda k: math.dist(got[k], vertices[0]))
        for i, vertex in enumerate(vertices):
            k = (start + i) % len(got)
            self.assertLessEqual(math.dist(got[k], vertex), tolerance_nm)
            if radii_nm[i]:
                self.assertIsNotNone(got_radii[k])
                self.assertAlmostEqual(got_radii[k] / radii_nm[i], 1.0, delta=0.002)
            else:
                self.assertIsNone(got_radii[k])

    def test_round_trip_random_polygons_any_segments(self):
        rng = random.Random(1)
        for _ in range(500):
            points = random_polygon(rng)
            radii = random_radii(rng, points)
            segments = rng.choice([2, 3, 4, 6, 8, 12, 16, 32])
            self.assert_recovers(points, radii, rounded(points, radii, segments))

    def test_round_trip_with_error_based_segments(self):
        rng = random.Random(3)
        for _ in range(500):
            points = random_polygon(rng)
            radii = random_radii(rng, points)
            error = rng.choice([1_000, 5_000, 25_000, 100_000, 500_000])
            out = []
            for i, vertex in enumerate(points):
                if not radii[i]:
                    out.append(vertex)
                    continue
                arc, err = round_corner(points[i - 1], vertex, points[(i + 1) % len(points)], radii[i], error)
                self.assertIsNone(err)
                out.extend(arc)
            self.assert_recovers(points, radii, out)

    def test_round_trip_after_arbitrary_rotation(self):
        rng = random.Random(2)
        for _ in range(500):
            points = random_polygon(rng)
            radii = random_radii(rng, points)
            outline = rounded(points, radii, rng.choice([2, 4, 8, 16]))
            angle = rng.uniform(0, 2 * math.pi)
            co, si = math.cos(angle), math.sin(angle)
            turn = lambda p: (int(round(p[0] * co - p[1] * si)), int(round(p[0] * si + p[1] * co)))
            self.assert_recovers([turn(p) for p in points], radii, [turn(p) for p in outline])

    def test_concave_and_mixed_radii(self):
        self.assert_recovers(L_SHAPE, [2 * MM] * 6, rounded(L_SHAPE, [2 * MM] * 6), tolerance_nm=2)
        radii = [3 * MM, 0, MM, MM // 2]
        self.assert_recovers(SQUARE, radii, rounded(SQUARE, radii), tolerance_nm=2)

    def test_fully_consumed_edge(self):
        rect = [(0, 0), (10 * MM, 0), (10 * MM, 30 * MM), (0, 30 * MM)]
        self.assert_recovers(rect, [5 * MM] * 4, rounded(rect, [5 * MM] * 4), tolerance_nm=2)

    def test_fully_consumed_edge_on_rotated_zone(self):
        rect = [(0, 0), (10 * MM, 0), (10 * MM, 30 * MM), (0, 30 * MM)]
        for degrees in (17.3, 30, 45, 61.7):
            co, si = math.cos(math.radians(degrees)), math.sin(math.radians(degrees))
            turned = [(int(round(x * co - y * si)), int(round(x * si + y * co))) for x, y in rect]
            self.assert_recovers(turned, [5 * MM] * 4, rounded(turned, [5 * MM] * 4, 12), tolerance_nm=10)

    def test_repeated_cycles_do_not_change_the_zone(self):
        shape = L_SHAPE
        radii = [2 * MM] * 6
        current = list(shape)
        for _ in range(100):
            current, _ = collapse_fillets(rounded(current, radii))
        self.assertEqual(current, shape)

    def test_arc_edited_by_hand_stays_as_points(self):
        outline = rounded(SQUARE, [3 * MM] * 4)
        outline[4] = (outline[4][0] + MM // 2, outline[4][1] + MM // 3)
        got, radii = collapse_fillets(outline)
        self.assertEqual(sum(r is not None for r in radii), 3)
        self.assertEqual(len(got), 3 + 9)

    def test_ambiguous_full_circle_is_untouched(self):
        outline = rounded(SQUARE, [10 * MM] * 4)
        got, radii = collapse_fillets(outline)
        self.assertEqual(got, outline)
        self.assertTrue(all(r is None for r in radii))


class NoFalsePositives(unittest.TestCase):

    def assert_untouched(self, points):
        got, radii = collapse_fillets(points)
        self.assertEqual(got, points)
        self.assertTrue(all(r is None for r in radii))

    def test_known_shapes(self):
        regular = lambda n: [(int(2e7 * math.cos(2 * math.pi * i / n)), int(2e7 * math.sin(2 * math.pi * i / n)))
                             for i in range(n)]
        self.assert_untouched(SQUARE)
        self.assert_untouched(L_SHAPE)
        self.assert_untouched(regular(8))
        self.assert_untouched(regular(64))
        self.assert_untouched([(2 * MM, 0), (18 * MM, 0), (20 * MM, 2 * MM), (20 * MM, 18 * MM),
                               (18 * MM, 20 * MM), (2 * MM, 20 * MM), (0, 18 * MM), (0, 2 * MM)])

    def test_staircase_regression(self):
        self.assert_untouched([(0, 0), (30 * MM, 0), (30 * MM, 10 * MM), (20 * MM, 10 * MM),
                               (20 * MM, 20 * MM), (10 * MM, 20 * MM), (10 * MM, 30 * MM), (0, 30 * MM)])

    def test_hand_drawn_grid_polygons(self):
        ortho = [(1, 0), (0, 1), (-1, 0), (0, -1)]
        diagonal = [(1, 0), (1, 1), (0, 1), (-1, 1), (-1, 0), (-1, -1), (0, -1), (1, -1)]
        for directions, step in ((ortho, MM), (ortho, MM // 2), (diagonal, MM), (diagonal, MM // 4)):
            rng = random.Random(11)
            for _ in range(3000):
                x = y = 0
                heading = rng.randrange(len(directions))
                points = []
                for _ in range(rng.randint(4, 40)):
                    heading = (heading + rng.choice([-2, -1, 1, 2])) % len(directions)
                    length = rng.randint(1, 6) * step
                    x += directions[heading][0] * length
                    y += directions[heading][1] * length
                    points.append((x, y))
                points = [p for i, p in enumerate(points) if p != points[i - 1]]
                if len(points) >= 4:
                    _, radii = collapse_fillets(points)
                    self.assertTrue(all(r is None for r in radii), points)


class Segments(unittest.TestCase):

    def test_error_stays_within_limit(self):
        for radius_mm in (0.5, 1, 2, 5, 10, 25):
            for error_um in (5, 25, 100):
                radius = radius_mm * MM
                k = segments_for_arc(radius, math.pi / 2, error_um * 1000)
                sagitta = radius * (1 - math.cos(math.pi / 2 / k / 2))
                if k < 64:
                    self.assertLessEqual(sagitta, error_um * 1000 * 1.0001)

    def test_small_radius_is_still_recognizable(self):
        self.assertEqual(segments_for_arc(100_000, math.pi / 2, 25_000), 2)
        self.assertGreaterEqual(segments_for_arc(1_000, math.radians(170), 500_000), 3)


class InteriorAngle(unittest.TestCase):

    def angles(self, points):
        n = len(points)
        orientation = signed_area(points)
        return [round(interior_angle_deg(points[i - 1], points[i], points[(i + 1) % n], orientation), 1)
                for i in range(n)]

    def test_concave_corner_either_direction(self):
        self.assertEqual(self.angles(L_SHAPE), [90.0, 90.0, 90.0, 270.0, 90.0, 90.0])
        self.assertEqual(sorted(self.angles(L_SHAPE[::-1])), [90.0] * 5 + [270.0])


class FlattenArc(unittest.TestCase):

    def _quarter(self, reverse=False):
        offset = 5 * MM * math.sqrt(0.5)
        start, end = (15 * MM, 0), (20 * MM, 5 * MM)
        mid = (int(15 * MM + offset), int(5 * MM - offset))
        return (end, mid, start) if reverse else (start, mid, end)

    def test_keeps_the_exact_end_points(self):
        start, mid, end = self._quarter()
        points = flatten_arc(start, mid, end)
        self.assertEqual((points[0], points[-1]), (start, end))

    def test_points_stay_on_the_circle_in_either_direction(self):
        for reverse in (False, True):
            with self.subTest(reverse=reverse):
                points = flatten_arc(*self._quarter(reverse))
                self.assertGreater(len(points), 2)
                for point in points:
                    self.assertAlmostEqual(math.dist(point, (15 * MM, 5 * MM)), 5 * MM, delta=3)

    def test_arc_over_half_a_turn_goes_through_its_mid_point(self):
        r = 5 * MM
        points = flatten_arc((r, 0), (-r, 0), (0, r))
        self.assertTrue(any(x < -0.99 * r for x, _ in points))

    def test_collinear_points_are_a_straight_line(self):
        self.assertEqual(flatten_arc((0, 0), (MM, MM), (2 * MM, 2 * MM)), [(0, 0), (2 * MM, 2 * MM)])

    def test_flattened_arc_is_recognized_as_a_corner(self):
        points = [(0, 0)] + flatten_arc(*self._quarter()) + [(20 * MM, 20 * MM), (0, 20 * MM)]
        vertices, radii = collapse_fillets(points)
        self.assertEqual(len(vertices), 4)
        self.assertAlmostEqual(radii[1], 5 * MM, delta=20)
        self.assertLessEqual(math.dist(vertices[1], SQUARE[1]), 2)


class FitTangentScales(unittest.TestCase):

    def test_what_fits_is_not_scaled(self):
        self.assertEqual(fit_tangent_scales(SQUARE, {0: 10 * MM, 1: 10 * MM, 2: 10 * MM, 3: 10 * MM}), {})

    def test_neighbours_share_the_edge_in_proportion(self):
        scales = fit_tangent_scales(SQUARE, {0: 10 * MM, 1: 30 * MM})
        self.assertAlmostEqual(scales[0], 0.5)
        self.assertAlmostEqual(scales[1], 0.5)

    def test_edge_with_a_single_arc_limits_it(self):
        self.assertAlmostEqual(fit_tangent_scales(SQUARE, {0: 50 * MM})[0], 0.4)

    def test_a_corner_only_gives_up_what_it_must(self):
        # Edge 1-2 is the most limiting. What corner 1 gives up leaves room
        # for corner 0, which would also shrink with an edge by edge split.
        scales = fit_tangent_scales(SQUARE, {0: 10 * MM, 1: 30 * MM, 2: 30 * MM})
        self.assertNotIn(0, scales)
        self.assertAlmostEqual(scales[1], 1 / 3)
        self.assertAlmostEqual(scales[2], 1 / 3)

    def test_arcs_never_cross_on_random_polygons(self):
        rng = random.Random(7)
        for _ in range(500):
            n = rng.randint(3, 12)
            points = [(rng.randint(0, 50) * MM, rng.randint(0, 50) * MM) for _ in range(n)]
            tangents = {i: rng.uniform(0.1, 80) * MM for i in range(n) if rng.random() < 0.8}
            scales = fit_tangent_scales(points, tangents)
            final = {i: d * scales.get(i, 1.0) for i, d in tangents.items()}
            for i in range(n):
                j = (i + 1) % n
                used = final.get(i, 0) + final.get(j, 0)
                self.assertLessEqual(used, math.dist(points[i], points[j]) + 1.001)
            self.assertTrue(all(0 <= s < 1 for s in scales.values()))


class Messages(unittest.TestCase):

    def test_messages_match_the_shape(self):
        almost_straight = round_corner((-10 * MM, 0), (0, 0), (10 * MM, MM // 20), MM)
        spike = round_corner((10 * MM, 0), (0, 0), (10 * MM, MM // 20), MM)
        self.assertEqual(almost_straight[1], "Nearly straight")
        self.assertEqual(spike[1], "Nearly reverse")


if __name__ == "__main__":
    unittest.main()
