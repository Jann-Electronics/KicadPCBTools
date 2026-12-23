"""The router and the selection of Differential Pairs, on hand-made boards."""
import unittest

import numpy as np
import shapely
from shapely.geometry import LineString, Point

from host.errors import UserError
from pcb.custom_rules import CustomRules
from pcb.geometry import mm_to_nm
from pcb.snapshot import BoardSnapshot, PadData, TrackData, ViaData
from pcb.types import DesignRules
from tools.differential_pairs.connection import Incomplete, connect, find_connection, find_pairs, pick
from tools.differential_pairs.router import Router
from tools.differential_pairs.sketch import Leg, Sketch, Trace, with_sketch
from tools.differential_pairs.surroundings import Surroundings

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


if __name__ == "__main__":
    unittest.main()
