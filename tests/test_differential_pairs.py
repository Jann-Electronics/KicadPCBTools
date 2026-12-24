"""The router and the selection of Differential Pairs, on hand-made boards."""
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import nullcontext
from dataclasses import replace
from threading import Event
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
import shapely
from shapely.geometry import LineString, Point

from host.errors import UserError
from pcb.custom_rules import CustomRules
from pcb.geometry import mm_to_nm
from pcb.snapshot import BoardSnapshot, PadData, TrackData, ViaData
from pcb.types import DesignRules
from tools.differential_pairs.connection import Incomplete, connect, find_connection, find_pairs, pick
from tools.differential_pairs.evening import aligned, evened, shortened, straightened
from tools.differential_pairs.manager import PairManager, PairRules, Values, settings_of
from tools.differential_pairs.router import Router
from tools.differential_pairs.sketch import Leg, Sketch, Trace, with_sketch
from tools.differential_pairs.surroundings import Surroundings
from tools.differential_pairs.tool import DifferentialPairsTool

F, B = 3, 34
WIDTH, GAP, CLEARANCE = 0.2, 0.2, 0.15
PADS = ("n1", "p1", "n2", "p2")


def nm(x, y):
    return mm_to_nm(x), mm_to_nm(y)


def box(x0, y0, x1, y1):
    return shapely.box(*nm(x0, y0), *nm(x1, y1))


def pad(uid, net, x, y, owner, half=0.3, layers=(F,)):
    return PadData(box(x - half, y - half, x + half, y + half), nm(x, y), 0, mm_to_nm(CLEARANCE), net, list(layers), uid, owner)


def track(uid, net, a, b, layer=F):
    return TrackData(nm(*a), nm(*b), mm_to_nm(WIDTH), mm_to_nm(CLEARANCE), net=net, id=uid, layer=layer)


def board(pads=None, **kwargs) -> BoardSnapshot:
    """A pair that starts 5 mm apart in J and ends 1 mm apart in U."""
    if pads is None:
        pads = [pad("n1", "D_N", 0, -2.5, "J"), pad("p1", "D_P", 0, 2.5, "J"),
                pad("n2", "D_N", 20, -0.5, "U"), pad("p2", "D_P", 20, 0.5, "U")]
    nets = sorted({p.net for p in pads})
    return BoardSnapshot(rules=DesignRules(*[0] * 7), net_names=nets, net_clearance=dict.fromkeys(nets, mm_to_nm(CLEARANCE)),
                         pads=pads, copper_layers=[F, B], **kwargs)


class ShortPair(unittest.TestCase):
    def test_goes_together_between_two_parts_that_are_close(self):
        """A transceiver and its protection, 2 mm apart: the pads of the pair itself are not in the way."""
        def item(uid, net, x, y, owner, wide, tall):
            return PadData(box(x - wide / 2, y - tall / 2, x + wide / 2, y + tall / 2), nm(x, y), 0, mm_to_nm(CLEARANCE), net, [F], uid, owner)
        pads = [item("n1", "D_N", -0.635, 0, "U", 0.65, 1.5), item("p1", "D_P", 0.635, 0, "U", 0.65, 1.5),
                item("n2", "D_N", -1.05, 2.05, "D", 1, 0.5), item("p2", "D_P", 0.3, 2.05, "D", 1, 0.5)]
        link = find_connection(board(pads), set(PADS))
        around = Surroundings(board(pads), F, link.nets, 0.134)
        ways = Router(around, 0.251).search(link.first, link.second).ways
        self.assertIn("beside", ways)
        self.assertNotIn("apart", ways)
        self.assertLessEqual(max(len(path) for path in ways["beside"].paths), 4)


class Drawing(unittest.TestCase):
    """What is drawn by hand, before it goes to the board."""

    def trace(self, y=0.0, nets=("D_N", "D_P"), layer=F, vias=(), **kwargs):
        paths = [[[3, y - 0.2], [17, y - 0.2]], [[3, y + 0.2], [17, y + 0.2]]]
        return Trace(nets, [Leg(layer, WIDTH, [paths])], [[[x, y - 0.4], [x, y + 0.4]] for x in vias], 0.6, 0.3, **kwargs)

    def measure(self, *traces, **kwargs):
        return Sketch(board(**kwargs), CustomRules()).measure(list(traces))

    def test_what_is_drawn_keeps_away_from_the_rest_of_the_drawing(self):
        other = ("E_N", "E_P")
        self.assertEqual([one.clashes for one in self.measure(self.trace(), self.trace(2, other))], [[], []])
        close = self.measure(self.trace(), self.trace(0.6, other))
        self.assertEqual([[clash.what for clash in one.clashes] for one in close],
                         [["E_N and E_P, also drawn here"], ["D_N and D_P, also drawn here"]])
        self.assertEqual([one.clashes for one in self.measure(self.trace(), self.trace(0.6, other, B))], [[], []])

    def test_vias_are_measured_on_every_layer(self):
        behind = track("t", "GND", (10, -3), (10, 3), B)
        clash, = self.measure(self.trace(vias=[10]), tracks=[behind])[0].clashes
        self.assertEqual((clash.what, sorted(clash.spots)), ("a track of GND", [(10, -0.4), (10, 0.4)]))
        self.assertEqual(self.measure(self.trace(vias=[8]), tracks=[behind])[0].clashes, [])
        # And against the tracks of other pairs on any layer.
        crossed = self.measure(self.trace(vias=[10]), self.trace(0.9, ("E_N", "E_P"), B))
        self.assertTrue(crossed[0].clashes[0].spots and crossed[1].clashes[0].parts)

    def test_a_pad_that_moved_is_noticed(self):
        ends = Trace(("D_N", "D_P"), [Leg(F, WIDTH, [[[[0, -2.5], [20, -0.5]], [[0, 2.5], [20, 0.5]]]])], is_joined=True)
        self.assertTrue(Sketch(board(), CustomRules()).is_attached(ends))
        moved = board()
        moved.pads[3].copper = box(23, 0.2, 24, 0.8)
        self.assertFalse(Sketch(moved, CustomRules()).is_attached(ends))
        ends.is_joined = False
        self.assertTrue(Sketch(moved, CustomRules()).is_attached(ends))

    def follow(self, points, ends=((0.95, 0), (-0.95, 0)), size=(0.6, 1.25)):
        """The middle of the end of the pair at each place of the pointer, going out of two pads, and its paths."""
        wide, tall = size
        pads = [PadData(box(x - wide / 2, y - tall / 2, x + wide / 2, y + tall / 2), nm(x, y), 0, mm_to_nm(CLEARANCE), net, [F], net, "D")
                for net, (x, y) in zip(("D_N", "D_P"), ends)]
        sketch, before, found = Sketch(board(pads), CustomRules()), None, []
        for at in points:
            around = {"first": {"points": [list(end) for end in ends], "heading": None, "is_pad": True}, "second": None, "stops": [list(at)],
                      "gap": 0.251, "style": "", "is_short": True, "before": before}
            before = sketch.measure([Trace(("D_N", "D_P"), [Leg(F, 0.134, [], around)])])[0].ways[0]
            found.append((tuple(np.mean([path[-1] for path in before], 0)), before))
        return found

    def test_the_pair_follows_the_pointer_out_of_the_pads_without_jumps(self):
        points = [(-0.3 + 0.03 * i, -0.65 - 0.02 * (i % 3)) for i in range(20)]
        found = self.follow(points)
        for at, (tip, _) in zip(points, found):
            self.assertLess(np.hypot(*np.subtract(tip, at)), 0.06)
        self.assertEqual(len({tuple(map(len, paths)) for _, paths in found}), 1)

    def test_the_pair_waits_at_the_closest_place_on_the_side_of_the_pointer(self):
        found = self.follow([(0.02, -0.05 - 0.03 * i) for i in range(15)])
        ys = [tip[1] for tip, _ in found]
        self.assertLess(max(ys), 0)
        self.assertLess(max(ys) - min(ys), 0.25)
        # Beside a tall pad there is no place for it.
        beside = [tip for tip, _ in self.follow([(-0.8, -0.3 - 0.01 * (i % 3)) for i in range(9)], ((0.25, 0), (-0.25, 0)), (0.25, 1.2))]
        self.assertLess(max(np.hypot(*np.subtract(tip, beside[0])) for tip in beside), 0.05)

    def test_the_pair_gets_to_the_pointer_beside_the_last_corner(self):
        pads = [pad("n1", "D_N", -0.6, 0, "J", 0.2), pad("p1", "D_P", 0.6, 0, "J", 0.2)]
        first = {"points": [[-0.6, 0], [0.6, 0]], "heading": None, "is_pad": True}
        head = [[[side * 0.6, 0], [side * 0.3925, 0], [side * 0.1925, -0.2], [side * 0.1925, -0.6]] for side in (-1, 1)]
        for far in (0.6, 0.8, 1, 1.5):
            for turn in range(-90, 91, 15):
                at = [far * np.sin(np.radians(turn)), -0.6 - far * np.cos(np.radians(turn))]
                around = {"first": first, "second": None, "stops": [at], "head": head, "rest": [at], "gap": 0.251, "style": "", "is_short": True, "before": None}
                found, = Sketch(board(pads), CustomRules()).measure([Trace(("D_N", "D_P"), [Leg(F, 0.134, [], around)])])
                self.assertLess(np.hypot(*np.subtract(np.mean([path[-1] for path in found.ways[0]], 0), at)), 0.35, (far, turn))
                self.assertEqual([path[:3] for path in found.ways[0]], [path[:3] for path in head])
                self.assertEqual(found.clashes, [])

    def test_the_pair_waits_beside_what_is_under_the_pointer(self):
        """Right after a corner. It went to the other side, and to another place with each move."""
        pads = [pad("n1", "D_N", -0.6, 0, "J", 0.2), pad("p1", "D_P", 0.6, 0, "J", 0.2)]
        pads += [pad(f"g{i}", "GND", *at, "K", half) for i, (*at, half) in enumerate(((0.33, -1.48, 0.25), (0.1, -2.15, 0.4)))]
        first = {"points": [[-0.6, 0], [0.6, 0]], "heading": None, "is_pad": True}
        head = [[[side * 0.6, 0], [side * 0.3925, 0], [side * 0.1925, -0.2], [side * 0.1925, -0.6]] for side in (-1, 1)]
        sketch, before, tips = Sketch(board(pads), CustomRules()), None, []
        for i in range(6):
            at = [1.51 + 0.02 * i, -1.29 + 0.05 * i]
            around = {"first": first, "second": None, "stops": [at], "head": head, "rest": [at], "gap": 0.251, "style": "", "is_short": True, "before": before}
            before = sketch.measure([Trace(("D_N", "D_P"), [Leg(F, 0.134, [], around)])])[0].ways[0]
            tips.append(np.mean([path[-1] for path in before], 0))
            self.assertLessEqual(np.hypot(*np.subtract(tips[-1], at)), np.hypot(at[0], at[1] + 0.6) + 0.1)
        self.assertLess(max(np.hypot(*np.subtract(a, b)) for a, b in zip(tips, tips[1:])), 0.4)

    def test_a_pair_is_drawn_while_another_one_is_deleted(self):
        """With nothing close to it, and where the deleted one was."""
        pads = [pad("n1", "D_N", -1.9, 0, "J", 0.2), pad("p1", "D_P", 1.9, 0, "J", 0.2)]
        first = {"points": [[-1.9, 0], [1.9, 0]], "heading": None, "is_pad": True}
        head = [[[side * 1.9, 0], [side * 0.3925, 0], [side * 0.1925, -0.2], [side * 0.1925, -0.5]] for side in (-1, 1)]
        for y in (-8, -1.5):
            sketch = Sketch(board(pads, tracks=[track("old", "E_N", (-1, y), (1, y))]), CustomRules())
            sketch.remove({"old"})
            for placed, at in ((None, [0, -0.5]), (head, [0.3, -1.5])):
                around = {"first": first, "second": None, "stops": [at], "gap": 0.251, "style": "", "is_short": True, "before": None}
                if placed:
                    around |= {"head": placed, "rest": [at]}
                found, = sketch.measure([Trace(("D_N", "D_P"), [Leg(F, 0.134, [], around)])])
                self.assertLess(np.hypot(*np.subtract(np.mean([path[-1] for path in found.ways[0]], 0), at)), 0.1)
                self.assertEqual(found.clashes, [])

    def test_the_pair_goes_together_to_pads_that_are_close(self):
        for first, second in ((((3.93, 0), (0, 0)), ((3.09, -3.04), (1.16, -3.04))), (((0, 0), (0, 1.9)), ((-3, 0.2), (-3, 1.7)))):
            found = self.draw(first, second)
            self.assertFalse(found.is_apart)
            n, p = map(LineString, found.ways[0])
            self.assertGreater(n.intersection(p.buffer(0.42)).length, 0.8)

    def test_the_pair_comes_out_between_its_pads_with_the_pointer_over_one(self):
        for at in ((0.79, -0.51), (0.5, -0.3), (-0.6, -0.3)):
            n, p = self.goes_on(((-0.675, 0), (0.675, 0)), None, [at])
            self.assertAlmostEqual(LineString(n).length, LineString(p).length, 2)
            self.assertAlmostEqual(n[-1][0], -p[-1][0], 2)

    def test_the_pair_closes_at_the_pointer_between_its_pads(self):
        for at in ((0, -0.12), (0.14, -0.12), (0.3, -0.2)):
            for path in self.goes_on(((-0.675, 0), (0.675, 0)), None, [at]):
                self.assertGreater(path[-1][1], -0.6)

    def test_the_pair_goes_from_a_corner_to_its_pads_without_a_hump(self):
        # To two pads in a row: N goes past the one of P.
        first, second = ((0.97, 0), (-0.97, 0)), ((-5.29, -0.1), (-3.03, -0.1))
        for corner in (-0.49, -0.55, -0.7):
            ways = self.goes_on(first, second, [], self.goes_on(first, None, [(0, corner)]))
            self.assertGreater(min(y for path in ways for _, y in path), corner - 0.7)

    def test_the_pair_goes_from_a_diagonal_to_its_pads_without_a_step(self):
        first, second = ((-1.9, 0), (1.9, 0)), ((-2.155, -3.02), (-0.8, -3.02))
        for corner in ((-0.75, -1.55), (-1, -1.9)):
            head = self.goes_on(first, None, [corner], self.goes_on(first, None, [(0, -0.48)]))
            for path in self.goes_on(first, second, [], head):
                self.assertLessEqual(len(path), 6)

    def test_what_is_placed_stays_when_the_pointer_brings_vias_beside_it(self):
        head = [[[0, y], [3, y]] for y in (-0.2, 0.2)]
        first = {"points": [[0, -0.2], [0, 0.2]], "heading": None, "is_pad": True}
        for x in (3.1, 3.4, 4, 6):
            second = {"points": [[x, -0.45], [x, 0.45]], "heading": None, "is_pad": False}
            around = {"first": first, "second": second, "stops": [[3, 0]], "head": head, "rest": [], "gap": 0.2, "style": "", "is_short": True}
            found, = Sketch(board([]), CustomRules()).measure([Trace(("D_N", "D_P"), [Leg(F, WIDTH, [], around)])])
            for placed, path in zip(head, found.ways[0] or head):
                self.assertLess(max(LineString(path).distance(Point(at)) for at in placed), 1e-3)
        self.assertTrue(found.ways[0])

    def goes_on(self, first, second, stops, head=None):
        """The paths of a pair up to its last corner, or from what is placed to the last pads."""
        pads = [pad(f"{net}{i}", net, *at, owner, 0.25) for i, (owner, ends) in enumerate((("D", first), ("J", second or ()))) for net, at in zip(("D_N", "D_P"), ends)]
        ends = [ends and {"points": [list(at) for at in ends], "heading": None, "is_pad": True} for ends in (first, second)]
        around = {"first": ends[0], "second": ends[1], "stops": [list(at) for at in stops], "gap": 0.251, "style": "", "is_short": True}
        if head:
            around.update(head=[[list(map(float, at)) for at in path] for path in head], rest=around["stops"])
        found, = Sketch(board(pads), CustomRules()).measure([Trace(("D_N", "D_P"), [Leg(F, 0.134, [], around)], is_joined=bool(second))])
        self.assertEqual(found.clashes, [])
        return found.ways[0]

    def draw(self, first, second, stops=(), tracks=()):
        """A pair drawn from two pads to other two."""
        pads = [pad(f"{net}{i}", net, *at, owner, 0.25) for i, (owner, ends) in enumerate((("D", first), ("J", second))) for net, at in zip(("D_N", "D_P"), ends)]
        ends = [{"points": [list(at) for at in ends], "heading": None, "is_pad": True} for ends in (first, second)]
        around = {"first": ends[0], "second": ends[1], "stops": [list(at) for at in stops], "gap": 0.25, "style": "", "is_short": True}
        found, = Sketch(board(pads, tracks=list(tracks)), CustomRules()).measure([Trace(("D_N", "D_P"), [Leg(F, 0.15, [], around)], is_joined=True)])
        self.assertEqual(found.clashes, [])
        return found

    def test_going_together_is_not_worth_a_detour(self):
        """To a connector with its pads far apart, 4 mm away."""
        near, far = ((0, 0), (1.75, 0)), ((0.25, 4), (5.25, 4))
        found = self.draw(near, far)
        self.assertTrue(found.is_apart)
        self.assertEqual([len(path) for path in found.ways[0]], [3, 3])
        # With more way ahead it is worth it, and the corners of the user are for the pair.
        self.assertFalse(self.draw(near, ((0.25, 25), (5.25, 25))).is_apart)
        self.assertFalse(self.draw(near, far, [(2.5, 2.5)]).is_apart)

    def test_it_gets_to_the_last_pads_without_steps_or_turning_around(self):
        """The last piece that was placed ends where the pointer was, and that can be too close to the pads to open."""
        def item(net, x, y, wide, tall):
            return PadData(box(x - wide / 2, y - tall / 2, x + wide / 2, y + tall / 2), nm(x, y), 0, mm_to_nm(CLEARANCE), net, [F], f"{net}{x}", str(y))
        ends = ((0.24, 3.05), (4.05, 3.05)), ((0, 0), (1.35, 0))
        pads = [item(net, *at, *size) for couple, size in zip(ends, ((2.1, 2.1), (1, 0.5))) for net, at in zip(("D_N", "D_P"), couple)]
        first, second = ({"points": [list(at) for at in couple], "heading": None, "is_pad": True} for couple in ends)
        sketch = Sketch(board(pads), CustomRules())
        for corner in ([0.9, 1.35], [1.05, 0.9], [1.2, 0.9], [1.125, 1.2]):
            stops, head = [[2.16, 2.52], corner], None
            for drawn, end in ((1, None), (2, None), (2, second)):
                around = {"first": first, "second": end, "stops": stops[:drawn], "gap": 0.251, "style": "", "is_short": True, "before": None}
                if head:
                    around |= {"head": head, "rest": [] if end else stops[1:]}
                found, = sketch.measure([Trace(("D_N", "D_P"), [Leg(F, 0.134, [], around)], is_joined=bool(end))])
                head = found.ways[0]
            self.assertEqual(found.clashes, [])
            for path, couple in zip(head, zip(*ends)):
                self.assertEqual((tuple(path[0]), tuple(path[-1])), couple)
                self.assertLess(LineString(path).length, 6.5)
                turns = [round(np.degrees(np.arctan2(b[1] - a[1], b[0] - a[0])) / 45) % 8 for a, b in zip(path, path[1:])]
                for i, (before, after) in enumerate(zip(turns, turns[2:])):
                    self.assertFalse(before == after and np.hypot(*np.subtract(path[i + 2], path[i + 1])) < 0.2, (corner, path))
                self.assertLess(LineString(path).distance(shapely.Point(corner)), 0.6)

    def test_a_track_on_its_own_goes_around_what_is_there(self):
        wall = track("w", "GND", (0.2, 2), (0.2, 2.2))
        self.assertTrue(self.draw(((0, 0), (1.75, 0)), ((0.25, 4), (5.25, 4)), tracks=[wall]).ways[0])

    def test_a_free_option_is_used(self):
        trace = self.trace()
        up = [[[x, y - 3] for x, y in path] for path in trace.legs[0].options[0]]
        trace.legs[0].options.append(up)
        wall = track("w", "GND", (10, -1), (10, 1))
        found, = self.measure(trace, tracks=[wall])
        self.assertEqual((found.picks, found.clashes), ([1], []))

    def test_it_tells_which_openings_and_turns_are_free(self):
        wall = track("w", "GND", (10, -1), (10, 1))
        sketch = Sketch(board(tracks=[wall]), CustomRules())
        across, beside = self.trace().legs[0].options[0], self.trace(3).legs[0].options[0]
        nets = ("D_N", "D_P")
        self.assertEqual(sketch.open_ways(nets, F, WIDTH, [across, beside]), [False, True])
        self.assertEqual(sketch.open_ways(nets, B, WIDTH, [across]), [True])
        self.assertEqual(sketch.open_ways(nets, F, WIDTH, []), [])
        self.assertEqual(sketch.open_turns(nets, [[[[9.6, 2], [10.4, 2]], [[9.6, 0], [10.4, 0]]]], 0.6, 0.3), [[True, False]])
        sketch.remove({"w"})
        self.assertEqual(sketch.open_ways(nets, F, WIDTH, [across]), [True])

    def test_the_simplest_one_is_used_if_none_is_free(self):
        trace = self.trace()
        leg = trace.legs[0]
        leg.options.append([[[x, y - 3] for x, y in path] for path in leg.options[0]])
        walls = [track("w", "GND", (10, -1), (10, 1)), track("v", "VCC", (12, -1), (12, 1)), track("x", "GND", (8, -4), (8, -2))]
        found, = self.measure(trace, tracks=walls)
        self.assertEqual((found.picks, sorted(clash.what for clash in found.clashes)), ([0], ["a track of GND", "a track of VCC"]))
        self.assertEqual(self.measure(trace, tracks=walls[:2])[0].picks, [1])

    def test_ground_vias_go_where_they_fit(self):
        free, = self.measure(self.trace(vias=[10], ground="GND"))
        self.assertEqual(sorted(y for _, y in free.grounds), [-1.15, 1.15])
        moved, = self.measure(self.trace(vias=[10], ground="GND"), tracks=[track("t", "X", (10, -4), (10, -1.2), B)])
        self.assertEqual((len(moved.grounds), moved.without_ground, moved.clashes), (2, 0, []))
        walls = [track(str(y), "X", (0, y), (20, y), B) for y in (-1, -1.5, -2, -2.5)]
        none, = self.measure(self.trace(vias=[10], ground="GND"), tracks=walls)
        self.assertEqual((len(none.grounds), none.without_ground), (1, 1))

    def test_a_suggested_route_keeps_away_from_what_is_drawn(self):
        across = Trace(("E_N", "E_P"), [Leg(F, WIDTH, [[[[10, -4], [10, 1]], [[10.4, -4], [10.4, 1]]]])])
        link = find_connection(board(), set(PADS))
        around = Surroundings(with_sketch(board(), [across]), F, link.nets, WIDTH)
        way = Router(around, GAP).search(link.first, link.second).ways["beside"]
        self.assertGreater(max(y for path in way.paths for _, y in path), 1.2)


class Even(unittest.TestCase):
    def test_the_tracks_keep_their_distance_after_a_corner(self):
        wide = 0.4 * 2 ** 0.5
        n = [(0, 0), (0, 1), (1, 2), (2, 2), (4, 4)]
        p = [(0.4, 0), (0.4, 1 + 0.4 - wide), (1 + wide - wide, 2 - wide), (2, 2 - wide), (4, 4 - wide)]
        even = evened(n, p, 0.4)
        self.assertEqual([tuple(path[at]) for path, old in zip(even, (n, p)) for at in (0, -1)], [n[0], n[-1], p[0], p[-1]])
        lines = [LineString(path) for path in even]
        flat = [next(a[1] for a, b in zip(path, path[1:]) if abs(a[1] - b[1]) < 1e-9) for path in even]
        self.assertAlmostEqual(flat[0] - flat[1], 0.4)
        self.assertGreater(lines[0].distance(lines[1]), 0.4 - 1e-6)
        self.assertIsNone(evened(*even, 0.4))

    def test_the_tiny_pieces_of_the_search_go_away(self):
        n = [(168.94, 122), (169.4575, 122), (169.8575, 121.6), (169.8575, 120.970264), (170.363882, 120.463882), (170.363882, 120.443618), (170.4075, 120.4),
             (170.4075, 120.129736), (169.813882, 119.536118), (169.236118, 119.536118), (168.7, 119)]
        p = [(172.75, 122), (170.6425, 122), (170.2425, 121.6), (170.2425, 121.129736), (170.7925, 120.579736), (170.7925, 119.970264), (170.086118, 119.263882),
             (170.086118, 119.036118), (170.05, 119)]
        even = evened(n, p, 0.385)
        self.assertEqual([len(path) for path in even], [9, 9])
        self.assertEqual([(path[0], path[-1]) for path in even], [(n[0], n[-1]), (p[0], p[-1])])
        self.assertGreater(LineString(even[0]).distance(LineString(even[1])), 0.385 - 1e-4)

    def test_no_step_to_the_side_before_the_last_pads(self):
        # Up from a corner, to the right and up again, to open to both pads.
        n = [(0.1925, 3), (0.1925, 2.2), (0.5, 1.8925), (0.5, 0.45), (0.95, 0)]
        p = [(-0.1925, 3), (-0.1925, 2.0405), (0.115, 1.733), (0.115, 0.5), (-0.385, 0), (-0.95, 0)]
        for ways in (straightened(n, p, 0.385), [pair[::-1] for pair in straightened(p, n, 0.385)]):
            best = ways[0]
            self.assertEqual({(path[0], path[-1]) for path in best}, {(n[0], n[-1]), (p[0], p[-1])})
            self.assertLessEqual(max(map(len, best)), 4)
            self.assertGreater(LineString(best[0]).distance(LineString(best[1])), 0.385 - 5e-3)
        # From a side of the pads it has to go there.
        n, p = ([(x - 2, y) for x, y in path[:2]] + path[2:] for path in (n, p))
        self.assertEqual(straightened(n, p, 0.385), [])

    def test_nothing_is_straightened_if_a_track_has_no_lane_before_the_step(self):
        n = [(-0.675, 0.0), (-0.675, -0.3972), (-0.7361, -0.4584), (-0.7361, -0.4639), (-1.1925, -0.9203), (-1.1925, -2.2), (-1.6075, -2.615), (-1.6075, -2.8224)]
        p = [(0.675, 0.0), (0.2311, -0.4439), (0.2311, -0.3972), (-0.125, -0.3972), (-0.8075, -1.0797), (-0.8075, -2.2), (-0.1851, -2.8224), (0.3925, -2.8224)]
        self.assertEqual(straightened(n, p, 0.385), [])

    def test_the_last_lane_moves_a_bit_to_go_into_a_pad(self):
        n = [(0, 5), (3, 5), (4, 4), (4, 1), (3, 0)]
        p = [(0, 5.4), (3.1657, 5.4), (4.4, 4.1657), (4.4, 1), (4.5, 0.9), (4.5, 0)]
        for ways in (aligned(n, p, 0.4), [pair[::-1] for pair in aligned(p, n, 0.4)]):
            (one, other), = ways
            self.assertEqual([len(one), len(other)], [5, 4])
            self.assertAlmostEqual(other[-2][0], 4.5)
            self.assertGreater(LineString(one).distance(LineString(other)), 0.4 - 1e-3)
        self.assertEqual(aligned(n, [*p[:-2], (5, 0.4), (5, 0)], 0.4), [])

    def test_the_end_of_what_is_placed_can_be_shorter(self):
        n, p = [(0, 0), (3, 0), (5, 2)], [(0, 0.4), (2.8343, 0.4), (4.7172, 2.2828)]
        for a, b in shortened(n, p, 0.4):
            self.assertLess(LineString(a).length, LineString(n).length)
            self.assertAlmostEqual(LineString(a).distance(LineString(b)), 0.4, 2)
            self.assertAlmostEqual(np.dot(np.subtract(a[-1], b[-1]), np.subtract(a[-1], a[-2])), 0, 3)
        self.assertEqual(shortened([(0, 0), (1, 0)], [(0, 3), (0, 4)], 0.4), [])

    def test_pieces_that_meet_at_the_same_point_are_joined(self):
        n = [(-5.832843, -3.2), (-6.032843, -3.4), (-6.267157, -3.4), (-6.95, -2.717157), (-6.95, 9)]
        p = [(-5.55, -3.482843), (-5.558578643762692, -3.4914213562373093), (-5.867157287525382, -3.8), (-6.432843, -3.8), (-7.35, -2.882843), (-7.35, 9)]
        for path in evened(n, p, 0.4, 1.1) or (n, p):
            self.assertTrue(LineString(path).is_simple)

    def test_tracks_that_cross_or_go_on_their_own_stay(self):
        self.assertIsNone(evened([(0, 0), (5, 0)], [(0, 3), (5, 3)], 0.4))
        self.assertIsNone(evened([(0, 0), (5, 0), (5, 4)], [(0, 0.4), (4.6, 0.4), (4.6, 4)], 0.4))


class Selection(unittest.TestCase):
    def assert_asks(self, text, snapshot, selected=PADS):
        with self.assertRaisesRegex(UserError, text):
            find_connection(snapshot, set(selected))

    def test_the_pads_are_paired_by_net_and_by_side(self):
        found = find_connection(board(), set(PADS))
        self.assertEqual(found.nets, ("D_N", "D_P"))
        self.assertEqual({tuple(e.point for e in side) for side in (found.first, found.second)},
                         {((0, -2.5), (0, 2.5)), ((20, -0.5), (20, 0.5))})
        self.assertEqual(found.layers, [F])

    def test_it_says_what_is_missing(self):
        for selected in (["n1", "n2"], ["n1", "p1"], ["n1", "p1", "n2"]):
            with self.assertRaises(Incomplete):
                find_connection(board(), set(selected))
        self.assert_asks("not part of a differential pair", board([pad("a", "GND", 0, 0, "J")]), ["a"])
        two = [pad(f"{net}{x}", net, x, y, str(x)) for x in (0, 20) for y, net in enumerate(("A+", "A-", "B+", "B-"))]
        self.assert_asks("several pairs", board(two), [p.id for p in two])

    def test_ends_on_different_layers_ask_for_vias(self):
        pads = board().pads
        pads[2].layers = pads[3].layers = [B]
        self.assert_asks("different layers", board(pads))

    def test_through_hole_pads_only_offer_the_layers_of_the_board(self):
        pads = board().pads
        for item in pads:
            item.layers = [F, 4, 5, B]
        self.assertEqual(find_connection(board(pads), set(PADS)).layers, [F, B])

    def test_a_pair_already_routed_is_not_routed_twice(self):
        tracks = [track("a", "D_N", (0, -2.5), (10, -2.5)), track("b", "D_N", (10, -2.5), (20, -0.5))]
        self.assert_asks("D_N is already routed", board(tracks=tracks))
        tracks[1].layer = B
        find_connection(board(tracks=tracks), set(PADS))
        via = ViaData("v", nm(10, -2.5), mm_to_nm(0.6), mm_to_nm(0.3), "D_N", 0)
        tracks.append(track("c", "D_N", (20, -0.5), (20, -0.6)))
        find_connection(board(tracks=tracks, vias=[via]), set(PADS))
        tracks[-1] = track("c", "D_N", (10, -2.5), (20, -0.5))
        self.assert_asks("D_N is already routed", board(tracks=tracks, vias=[via]))

    def test_the_loose_tips_of_tracks_count_as_ends(self):
        tracks = [track("a", "D_N", (0, -2.5), (5, -2.5)), track("b", "D_P", (5, 2.5), (0, 2.5))]
        found = find_connection(board(tracks=tracks), {"a", "b", "n2", "p2"})
        tips = [e for e in (*found.first, *found.second) if e.heading]
        self.assertEqual([(e.point, e.heading) for e in tips], [((5, -2.5), (1, 0)), ((5, 2.5), (1, 0))])
        self.assertNotEqual(tips[0].point, (0, -2.5))
        with self.assertRaises(Incomplete):
            find_connection(board(tracks=[*tracks, track("c", "D_N", (5, -2.5), (9, -2.5))]), {"a", "b", "n2", "p2"})


class Pairs(unittest.TestCase):
    """A connector J, a chip U and diodes D1 and D2 between them, one in each net."""

    def setUp(self):
        self.board = board(references={"J": "J5", "U": "U13", "D1": "D7", "D2": "D8"})
        self.board.pads += [pad("n3", "D_N", 15, -0.6, "D1"), pad("p3", "D_P", 15, 0.6, "D2")]

    def missing(self):
        pair, = find_pairs(self.board)
        return [{pair.places[i].label for i in link} for link in pair.missing]

    def test_what_is_missing_goes_from_each_place_to_the_closest(self):
        self.assertEqual(self.missing(), [{"D7/D8", "U13"}, {"D7/D8", "J5"}])
        self.board.tracks += [track("a", "D_N", (15, -0.6), (20, -0.5)), track("b", "D_P", (15, 0.6), (20, 0.5))]
        self.assertEqual(self.missing(), [{"D7/D8", "J5"}])

    def test_a_pair_left_half_way_goes_on_from_its_tips(self):
        self.board.tracks += [track("a", "D_N", (0, -2.5), (5, -1)), track("b", "D_P", (0, 2.5), (5, 1))]
        self.assertIn({"loose tracks", "D7/D8"}, self.missing())

    def test_one_missing_track_is_not_a_pair_to_route(self):
        self.board.pads = self.board.pads[:4]
        self.board.tracks.append(track("a", "D_N", (0, -2.5), (20, -0.5)))
        pair, = find_pairs(self.board)
        self.assertEqual((pair.missing, pair.alone), ([], ["D_P"]))

    def test_the_same_name_twice_shows_the_pads(self):
        self.board.pads[2].owner = self.board.pads[3].owner = "J"
        for number, item in enumerate(self.board.pads):
            item.number = str(number)
        self.assertEqual({p.label for p in find_pairs(self.board)[0].places}, {"J5 pads 0 and 1", "J5 pads 2 and 3", "D7/D8"})

    def test_one_pad_is_enough_to_choose_what_is_missing_there(self):
        pairs = find_pairs(self.board)
        self.assertEqual(set(pick(self.board, pairs, {"n1"}).keys), {"n1", "p1", "n3", "p3"})
        self.assertEqual(set(pick(self.board, pairs, {"n1", "p1", "n2", "p2"}).keys), {"n1", "p1", "n2", "p2"})
        with self.assertRaisesRegex(UserError, "not part of"):
            pick(self.board, pairs, {"other"})

    def test_any_two_places_can_be_joined(self):
        found = connect(find_pairs(self.board), ["n1", "p1", "n2", "p2"])
        self.assertEqual((found.first[0].point, found.second[1].point), ((0, -2.5), (20, 0.5)))
        with self.assertRaisesRegex(UserError, "no longer"):
            connect(find_pairs(self.board), ["n1", "p1", "n2", "gone"])


class Routing(unittest.TestCase):
    def route(self, snapshot, selected=PADS, go_on=lambda: True, through=()):
        connection = find_connection(snapshot, set(selected))
        self.router = Router(Surroundings(snapshot, F, connection.nets, WIDTH), GAP, go_on)
        return self.router.search(connection.first, connection.second, through)

    def assert_good(self, way, *obstacles, away=CLEARANCE):
        """Measured here again, without the code of the router."""
        n, p = (LineString(path) for path in way.paths)
        self.assertGreaterEqual(n.distance(p), WIDTH + GAP - 5e-4)
        for line in (n, p):
            self.assertTrue(line.is_simple)
            for obstacle in obstacles:
                self.assertGreaterEqual(line.distance(obstacle), WIDTH / 2 + away - 5e-4)
        ends = {tuple(np.round(path[i], 6)) for path in way.paths for i in (0, -1)}
        self.assertEqual(ends, {(0, -2.5), (0, 2.5), (20, -0.5), (20, 0.5)})

    def test_it_goes_around_the_copper_of_others(self):
        found = self.route(board(tracks=[track("x", "GND", (10, -3), (10, 1))]))
        wall = LineString([(10, -3), (10, 1)]).buffer(WIDTH / 2)
        self.assertTrue(found.ways)
        for way in found.ways.values():
            self.assert_good(way, wall)

    def test_it_does_not_cut_the_corners_of_an_area_without_tracks(self):
        found = self.route(board(track_keepouts=[(box(8, -1, 12, 1), [F])]))
        for way in found.ways.values():
            self.assert_good(way, shapely.box(8, -1, 12, 1), away=0)
        self.assertTrue(found.ways)

    def test_it_goes_through_the_points_in_order(self):
        points = [(6, -4), (13, 4)]
        found = self.route(board(), through=points if find_connection(board(), set(PADS)).first[0].point[0] == 0 else points[::-1])
        self.assertNotIn("apart", found.ways)
        for way in found.ways.values():
            self.assert_good(way)
            for point in points:
                for path in way.paths:
                    self.assertLess(LineString(path).distance(Point(point)), WIDTH + GAP)
        self.assertTrue(found.ways)

    def test_a_point_over_copper_moves_to_where_the_pair_fits(self):
        block = shapely.box(9, -5, 11, -1)
        found = self.route(board(copper_graphics=[box(9, -5, 11, -1)], graphic_layers=[F]), through=[(10, -1.5)])
        self.assertLess(Point(found.through[0]).distance(Point(10, -1.5)), 1.5)
        for way in found.ways.values():
            self.assert_good(way, block)
        self.assertTrue(found.ways)

    def test_what_is_on_another_layer_does_not_matter(self):
        plain = self.route(board()).ways["beside"].lengths
        found = self.route(board(tracks=[track("x", "GND", (10, -9), (10, 9), B)], track_keepouts=[(box(8, -9, 12, 9), [B])]))
        self.assertEqual(found.ways["beside"].lengths, plain)

    def test_without_a_way_it_says_where_it_stops(self):
        ring = shapely.box(*nm(-6, -8), *nm(6, 8)).exterior.buffer(mm_to_nm(0.1))
        found = self.route(board(copper_graphics=[ring], graphic_layers=[F]))
        self.assertEqual((found.ways, found.stuck), ({}, "between"))
        self.assertLess(Point(found.at).distance(shapely.box(-6, -8, 6, 8).exterior), 2)

    def test_pads_without_room_around_are_marked(self):
        wall = [track(str(x), "GND", (x, -2.1), (x, 2.1)) for x in np.arange(-3, 3.2, 0.2)]
        for item in wall:
            item.clearance = mm_to_nm(3)
        found = self.route(board(tracks=wall))
        self.assertEqual((found.ways, found.at), ({}, (0, 0)))
        self.assertIn(found.stuck, ("first", "second"))

    def test_the_pair_closes_near_the_pads_and_goes_together(self):
        way = self.route(board()).ways["beside"]
        self.assert_good(way)
        self.assertGreater(way.coupled, 15)
        self.assertLess(way.difference, 0.01)

    def test_ends_that_are_very_close_are_not_joined_with_a_detour(self):
        pads = [pad("n1", "D_N", 0, -0.6, "U", 0.2), pad("p1", "D_P", 0, 0.6, "U", 0.2),
                pad("n2", "D_N", 2, -0.6, "D1", 0.2), pad("p2", "D_P", 2, 0.6, "D2", 0.2)]
        block = [track("x", "GND", (0.7, 0), (1.3, 0))]
        self.assertEqual(set(self.route(board(pads, tracks=block)).ways), {"apart"})

    def test_a_drawing_says_what_it_is_too_close_to(self):
        wall = track("x", "GND", (10, -3), (10, -0.3))
        around = Surroundings(board(tracks=[wall], track_keepouts=[(box(4, 1, 6, 2), [F])]), F, ("D_N", "D_P"), WIDTH)
        n, p = [[0, -2.5], [2.3, -0.2], [19.7, -0.2], [20, -0.5]], [[0, 2.5], [2.3, 0.2], [19.7, 0.2], [20, 0.5]]
        clash, = around.clashes([n, p])
        self.assertEqual(clash["what"], "a track of GND")
        self.assertTrue(all(9 < x < 11 for part in clash["parts"] for x, _ in part))
        low = [[x, y + 1.5 if 0 < x < 19 else y] for x, y in p]
        self.assertIn("an area without tracks", [c["what"] for c in around.clashes([n, low])])
        crossed = around.clashes([n, [[0, 2.5], [2.3, -0.3], [19.7, -0.3], [20, 0.5]]])
        self.assertIn("the other track of the pair", [c["what"] for c in crossed])

    def test_it_can_be_cancelled(self):
        found = self.route(board(), go_on=lambda: False)
        self.assertTrue(found.cancelled)
        self.assertEqual(found.ways, {})


class GapOfTheClass(unittest.TestCase):
    """KiCad lets N and P be as close as the gap of their net class, also below its clearance."""

    def tight(self, gap=0.1, least=0.0, **kwargs):
        rules = replace(DesignRules(*[0] * 7), min_clearance=mm_to_nm(least))
        found = board(**kwargs)
        found.rules, found.pair_gap = rules, {"D_N": mm_to_nm(gap), "D_P": mm_to_nm(gap)}
        return found

    def clashes(self, snapshot, apart=0.1, nets=("D_N", "D_P"), vias=()):
        far = (WIDTH + apart) / 2
        paths = [[[3, -far], [17, -far]], [[3, far], [17, far]]]
        return [clash.what for clash in Sketch(snapshot, CustomRules()).measure([Trace(nets, [Leg(F, WIDTH, [paths])], list(vias), 0.6, 0.3)])[0].clashes]

    def test_the_tracks_can_be_that_close(self):
        self.assertEqual(self.clashes(self.tight()), [])
        self.assertEqual(self.clashes(self.tight(), 0.08), ["the other track of the pair"])
        self.assertEqual(self.clashes(self.tight(gap=0.3)), ["the other track of the pair"])
        self.assertEqual(self.clashes(self.tight(gap=0)), ["the other track of the pair"])

    def test_never_below_the_minimum_of_the_board(self):
        self.assertEqual(self.clashes(self.tight(least=0.12)), ["the other track of the pair"])

    def test_what_is_not_of_the_pair_keeps_its_clearance(self):
        beside = lambda net, apart: track("x", net, (5, 0.15 + WIDTH + apart), (15, 0.15 + WIDTH + apart))
        self.assertEqual(self.clashes(self.tight(tracks=[beside("GND", 0.12)])), ["a track of GND"])
        self.assertEqual(self.clashes(self.tight(tracks=[beside("GND", 0.151)])), [])
        self.assertEqual(self.clashes(self.tight(tracks=[beside("D_N", 0.12)])), [])
        edge = LineString([nm(5, 0.15 + WIDTH / 2 + 0.12), nm(15, 0.15 + WIDTH / 2 + 0.12)])
        self.assertEqual(self.clashes(self.tight(edges=[edge])), ["the edge of the board"])

    def test_a_pad_with_its_own_clearance_keeps_it(self):
        for own, expected in ((CLEARANCE, []), (0.2, ["pad  of a component"])):
            pads = [*board().pads, pad("x", "D_N", 10, 0.15 + WIDTH / 2 + 0.3 + 0.12, "K")]
            pads[-1].clearance = mm_to_nm(own)
            self.assertEqual(self.clashes(self.tight(pads=pads)), expected)

    def test_other_pairs_keep_their_clearance(self):
        def pair(y, nets):
            return Trace(nets, [Leg(F, WIDTH, [[[[3, y - 0.15], [17, y - 0.15]], [[3, y + 0.15], [17, y + 0.15]]]])])
        found = Sketch(self.tight(), CustomRules()).measure([pair(0, ("D_N", "D_P")), pair(0.3 + WIDTH + 0.12, ("E_N", "E_P"))])
        self.assertIn("E_N and E_P, also drawn here", [clash.what for clash in found[0].clashes])

    def test_a_route_is_suggested_and_drawn_with_it(self):
        snapshot = self.tight()
        link = find_connection(snapshot, set(PADS))
        way = Router(Surroundings(snapshot, F, link.nets, WIDTH), 0.1).search(link.first, link.second).ways["beside"]
        self.assertGreater(way.coupled, 10)
        self.assertEqual([c["what"] for c in Surroundings(snapshot, F, link.nets, WIDTH).clashes(way.paths)], [])
        rules = PairRules(["D"], WIDTH, 0.1, *[0] * 4, 0.1, 0, 0.1, 0, 0, 0)
        settings = lambda values: settings_of(rules, link.nets, [F], values)
        self.assertEqual(settings(Values()).problem, "")
        self.assertIn("at least 0.1 mm", settings(Values(gap=0.08)).problem)


class SeparateTracks(unittest.TestCase):
    def test_no_step_between_two_points_that_fit_gets_too_close(self):
        cases = (([(0, 0), (0.5, 0)], [(-4.1, -0.5), (-1.56, -0.5)], [(-0.75, -2.45, 0.5), (2.1, 0.25, 0.2)]),
                 ([(0, 0), (-1.27, 0)], [(9.8, -1.35), (9.8, -0.7)], [(7.45, -5.2, 0.5), (10.65, -1.65, 0.5), (7.35, -4.85, 0.2), (10.3, 0.45, 0.2)]))
        for first, second, others in cases:
            pads = [pad(f"{net}{owner}", net, *at, owner, 0.15) for owner, ends in (("J", first), ("U", second)) for net, at in zip(("D_N", "D_P"), ends)]
            pads += [pad(f"g{i}", "GND", x, y, "K", half) for i, (x, y, half) in enumerate(others)]
            ends = [{"points": [list(at) for at in ends], "heading": None, "is_pad": True} for ends in (first, second)]
            around = {"first": ends[0], "second": ends[1], "stops": [], "gap": GAP, "style": "", "is_short": False}
            found, = Sketch(board(pads), CustomRules()).measure([Trace(("D_N", "D_P"), [Leg(F, WIDTH, [], around)], is_joined=True)])
            self.assertTrue(found.ways[0])
            self.assertEqual(found.clashes, [])


class Reading(unittest.TestCase):
    def test_what_is_drawn_is_checked_against_the_board_from_before(self):
        reading, go_on = Event(), Event()

        def read(_):
            reading.set()
            go_on.wait(5)
            if fails:
                raise UserError("KiCad is busy")
            return board(tracks=[track("x", "GND", (6, -1), (6, 1))])

        kicad = SimpleNamespace(get_nets=lambda: [], get_netclass_for_nets=lambda _: {})
        trace = Trace(("D_N", "D_P"), [Leg(F, WIDTH, [[[[3, -0.2], [17, -0.2]], [[3, 0.2], [17, 0.2]]]])])
        names = {"BoardReader": lambda _: SimpleNamespace(read=read), "read_board_rules": lambda _: None, "read_selected": lambda _: set(),
                 "read_custom_rules": lambda *_: CustomRules()}
        for fails in (False, True):
            manager = PairManager(lambda: kicad)
            manager._snapshot = board()
            count = lambda: len(manager.check([trace], [])[0].clashes)
            with patch.multiple("tools.differential_pairs.manager", **names), patch.object(PairManager, "_read_rules", lambda *_: [None]), ThreadPoolExecutor() as pool:
                reading.clear(), go_on.clear()
                answer = pool.submit(manager.read, True)
                try:
                    self.assertTrue(reading.wait(5))
                    self.assertEqual(count(), 0)
                finally:
                    go_on.set()
                if fails:
                    self.assertRaises(UserError, answer.result)
                    self.assertRaises(UserError, count)
                else:
                    answer.result()
                    self.assertEqual(count(), 1)


class Placing(unittest.TestCase):
    """The board is read again to place, and it can have something new."""

    def place(self, seen, now, accepted):
        paths = [[[0, -2.5], [2.3, -0.2], [19.7, -0.2], [20, -0.5]], [[0, 2.5], [2.3, 0.2], [19.7, 0.2], [20, 0.5]]]
        trace = Trace(("D_N", "D_P"), [Leg(F, WIDTH, [paths])], is_joined=True)
        manager, made = PairManager(lambda: None), []
        manager._snapshot = seen and board(tracks=seen)
        names = {"BoardReader": lambda _: SimpleNamespace(read=lambda _: board(tracks=now)), "read_board_rules": lambda _: None,
                 "read_custom_rules": lambda *_: CustomRules(), "commit": lambda *_: nullcontext(), "create_items": lambda _, items: made.extend(items)}
        with patch.multiple("tools.differential_pairs.manager", **names), patch.object(PairManager, "_items", lambda *_: [SimpleNamespace(proto=None)]):
            try:
                manager.draw([trace], [], accepted, "none", lambda *_, **__: True)
            except UserError as error:
                self.assertIn("The board changed", str(error))
        return bool(made)

    def test_only_what_was_seen_in_red_is_accepted(self):
        old, new = (track(uid, "GND", (x, -1), (x, 1)) for uid, x in (("old", 6), ("new", 12)))
        self.assertTrue(self.place([], [], False))
        self.assertTrue(self.place([old], [old], True))
        self.assertTrue(self.place([old, new], [old], True))
        self.assertFalse(self.place([old], [old], False))
        self.assertFalse(self.place([old], [old, new], True))
        self.assertFalse(self.place(None, [old], True))


if __name__ == "__main__":
    unittest.main()
