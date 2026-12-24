"""The pairs that are already routed, on hand-made boards."""
import unittest
from dataclasses import replace
from random import Random

from pcb.custom_rules import CustomRules
from pcb.geometry import mm_to_nm
from pcb.snapshot import TrackData, ViaData
from tools.differential_pairs.connection import find_pairs
from tools.differential_pairs.sections import BRANCHES, MEETING, NOT_TOGETHER, OTHER_ENDS, OTHER_LAYERS, couples_of, find_sections, without
from tools.differential_pairs.sketch import Leg, Sketch, Trace

from .test_differential_pairs import B, CLEARANCE, F, WIDTH, board, nm, pad, track


def via(uid, net, x, y):
    return ViaData(uid, nm(x, y), mm_to_nm(0.6), mm_to_nm(0.3), net, mm_to_nm(CLEARANCE))


def line(name, net, *points, layer=F):
    return [track(f"{name}{i}", net, a, b, layer) for i, (a, b) in enumerate(zip(points, points[1:]))]


# From J to U, together with 0.4 mm between centers and a corner at (10, 0) and (15, 5).
N = line("n", "D_N", (0, -2.5), (2, -0.2), (10, -0.2), (15, 4.8), (18, 4.8), (20, -0.5))
P = line("p", "D_P", (0, 2.5), (2, 0.2), (9.8343, 0.2), (14.8343, 5.2), (18.4, 5.2), (20, 0.5))


def sections(tracks, vias=(), pads=None):
    return find_sections(board(pads, tracks=list(tracks), vias=list(vias)))


class Sections(unittest.TestCase):
    def test_a_routed_pair_is_one_section_with_its_corners(self):
        one, = sections([*N, *P])
        self.assertEqual((one.ends, one.tip, one.reason, len(one.items)), (["n1,p1", "n2,p2"], "", "", 10))
        leg, = one.route.legs
        self.assertEqual((leg.layer, leg.width, leg.gap, leg.first), (F, WIDTH, 0.2, [2, 0]))
        self.assertEqual([[round(c, 1) for c in at] for at in leg.corners], [[9.9, 0], [14.9, 5]])
        self.assertFalse(one.route.is_curved or one.route.is_uneven)
        self.assertGreater(one.lengths[0], 20)

    def test_the_direction_of_each_track_does_not_matter(self):
        turned = [replace(t, start=t.end, end=t.start) if i % 2 else t for i, t in enumerate([*N, *P][::-1])]
        corners = sections(turned)[0].route.legs[0].corners
        self.assertEqual([[round(c, 1) for c in at] for at in sorted(corners)], [[9.9, 0], [14.9, 5]])

    def test_short_tracks_inside_a_pad_go_with_the_rest(self):
        inside = [track("i", "D_N", (0, -2.5), (0.1, -2.4))]
        one, = sections([*inside, *line("n", "D_N", (0.1, -2.4), (2, -0.2), (18, -0.2), (20, -0.5)), *line("p", "D_P", (0, 2.5), (2, 0.2), (18, 0.2), (20, 0.5))])
        self.assertEqual((one.reason, len(one.items)), ("", 7))
        self.assertEqual(one.route.legs[0].paths[0][0], [0, -2.5])

    def test_vias_split_it_in_legs(self):
        tracks = [*line("a", "D_N", (0, -2.5), (2, -0.2), (6, -0.2), (6, -0.4)), *line("b", "D_P", (0, 2.5), (2, 0.2), (6, 0.2), (6, 0.4)),
                  *line("c", "D_N", (6, -0.4), (12, -0.4), layer=B), *line("d", "D_P", (6, 0.4), (12, 0.4), layer=B),
                  *line("e", "D_N", (12, -0.4), (20, -0.5)), *line("f", "D_P", (12, 0.4), (20, 0.5))]
        vias = [via(f"{net}{x}", net, x, y) for x in (6, 12) for net, y in (("D_N", -0.4), ("D_P", 0.4))]
        one, = sections(tracks, vias)
        self.assertEqual([(leg.layer, leg.gap) for leg in one.route.legs][:2], [(F, 0.2), (B, 0.6)])
        self.assertEqual((one.route.vias, one.route.via, one.route.drill), ([[[6, -0.4], [6, 0.4]], [[12, -0.4], [12, 0.4]]], 0.6, 0.3))
        self.assertEqual(len(one.items), len(tracks) + 4)
        self.assertEqual(sections([t for t in tracks if t.id not in ("d0", "f0")], [v for v in vias if v.id != "D_P12"])[0].route, None)

    def test_grazing_a_via_on_the_way_to_it_is_not_a_branch(self):
        tracks = [*line("a", "D_N", (0, -2.5), (2, -0.2), (5.9, -0.2), (6.4, -0.7), (6.4, -1)), *line("b", "D_P", (0, 2.5), (2, 0.2), (5.6, 0.2))]
        vias = [via("vn", "D_N", 6.05, -0.75), via("vp", "D_P", 5.6, 0.2)]
        tracks += line("c", "D_N", (6.4, -1), (6.05, -0.75))
        self.assertEqual([one.reason for one in sections(tracks, vias)], [""])

    def test_a_pad_can_have_another_partner_in_each_section(self):
        # Like USB-C: N and P are twice on the connector, joined there, and only one of each goes on.
        rows = [("n1", "D_N", -0.75), ("p1", "D_P", -0.25), ("n2", "D_N", 0.25), ("p2", "D_P", 0.75)]
        pads = [pad(uid, net, 0, y, "J", 0.1) for uid, net, y in rows] + [pad("n3", "D_N", 10, -1, "D", 0.1), pad("p3", "D_P", 10, 1, "D", 0.1)]
        tracks = [*line("a", "D_N", (0, 0.25), (-1, 0.25), (-1, -0.75), (0, -0.75)), *line("b", "D_P", (0, -0.25), (1, -0.25), (1, 0.75), (0, 0.75)),
                  *line("c", "D_N", (0, -0.75), (0, -2), (10, -2), (10, -1)), *line("d", "D_P", (0, 0.75), (0, 2), (10, 2), (10, 1))]
        copper = board(pads, tracks=tracks)
        found = find_sections(copper)
        ends = {end for one in found for end in one.ends}
        self.assertLess(len({key for end in ends for key in end.split(",")}), 2 * len(ends))
        pair, = find_pairs(copper, couples_of(found))
        self.assertLessEqual(ends, {f"{place.n.key},{place.p.key}" for place in pair.places})
        self.assertEqual(pair.missing, [])

    def test_what_goes_through_a_pad_is_two_sections(self):
        middle = [pad("n3", "D_N", 10, -0.2, "D", 0.15), pad("p3", "D_P", 10, 0.2, "D", 0.15)]
        tracks = [*line("a", "D_N", (0, -2.5), (2, -0.2), (10, -0.2), (18, -0.2), (20, -0.5)), *line("b", "D_P", (0, 2.5), (2, 0.2), (10, 0.2), (18, 0.2), (20, 0.5))]
        found = sections(tracks, pads=[*board().pads, *middle])
        self.assertEqual({frozenset(one.ends) for one in found}, {frozenset({"n1,p1", "n3,p3"}), frozenset({"n3,p3", "n2,p2"})})

    def test_two_sections_can_share_what_is_inside_a_pad(self):
        middle = [pad("n3", "D_N", 10, -1, "D", 0.3), pad("p3", "D_P", 10, 1, "D", 0.3)]
        tracks = [*line("a", "D_N", (0, -2.5), (2, -1.2), (10, -1.2), (10, -1), (10.1, -1), (18, -1), (20, -0.5)), *line("b", "D_P", (0, 2.5), (2, 1), (10, 1), (18, 1), (20, 0.5))]
        found = sections(tracks, pads=[*board().pads, *middle])
        self.assertEqual([one.reason for one in found], ["", ""])
        self.assertEqual(sorted(item for one in found for item in one.items), sorted(t.id for t in tracks))

    def test_tracks_of_almost_no_length_do_not_count_as_branches(self):
        speck = TrackData(nm(2, -0.2), (nm(2, -0.2)[0] + 3, nm(2, -0.2)[1]), N[0].width, N[0].clearance, "D_N", id="speck", layer=F)
        one, = sections([*N, *P, speck])
        self.assertEqual((one.reason, len(one.items)), ("", 11))

    def test_a_pair_left_half_way_has_a_loose_end(self):
        one, = sections([*N[:2], *P[:2]])
        self.assertEqual((one.ends, one.tip, one.reason), (["n1,p1", ""], "n1@1,p1@1", ""))
        on_vias, = sections([*N[:2], *P[:2]], [via("vn", "D_N", 10, -0.2), via("vp", "D_P", 9.8343, 0.2)])
        self.assertEqual((on_vias.ends, on_vias.tip, len(on_vias.items)), (["n1,p1", ""], "vn,vp", 6))

    def test_what_cannot_be_drawn_again_says_why(self):
        branch = track("t", "D_N", (5, -0.2), (5, -2))
        self.assertEqual([(one.reason, one.route, len(one.items)) for one in sections([*N, *P, branch])], [(BRANCHES, None, 11)])
        self.assertEqual([(one.reason, len(one.items)) for one in sections(N)], [(OTHER_ENDS, 5)])
        far = line("q", "D_P", (0, 2.5), (1, 8), (19, 9), (20, 0.5))
        self.assertEqual([one.reason for one in sections([*N, *far])], [NOT_TOGETHER])
        layers = line("r", "D_P", (0, 2.5), (2, 0.2), (6, 0.2)) + line("s", "D_P", (6, 0.2), (18, 0.2), layer=B) + line("u", "D_P", (18, 0.2), (20, 0.5))
        self.assertEqual([one.reason for one in sections([*N, *layers], [via("v1", "D_P", 6, 0.2), via("v2", "D_P", 18, 0.2)])], [OTHER_LAYERS])

    def test_vias_where_several_tracks_meet_are_an_end(self):
        def side(net, y):
            return [*line(f"{net}a", net, (0, 6.25 * y), (2, y), (8, y)), *line(f"{net}b", net, (8, y), (18, y), (20, 1.25 * y)),
                    *line(f"{net}c", net, (8, y), (14, y), layer=B)]
        found = sections([*side("D_N", -0.4), *side("D_P", 0.4)], [via("vn", "D_N", 8, -0.4), via("vp", "D_P", 8, 0.4)])
        self.assertIn(({"vn", "vp"}, MEETING), [(set(one.items), one.reason) for one in found])
        self.assertEqual(sum("vn,vp" in one.ends and one.route is not None for one in found), 3)

    def test_arcs_are_told_apart(self):
        curved = [*N[:2], TrackData(nm(10, -0.2), nm(15, 4.8), N[2].width, N[2].clearance, "D_N", nm(13.5355, 1.2645), "arc", layer=F), *N[3:]]
        self.assertTrue(sections([*curved, *P])[0].route.is_curved)

    def test_its_id_changes_with_anything_in_it(self):
        one, = sections([*N, *P])
        self.assertEqual(one.id, sections([*P, *N])[0].id)
        moved = [replace(N[0], width=N[0].width + 1), *N[1:], *P]
        self.assertNotEqual(one.id, sections(moved)[0].id)

    def test_its_id_is_the_same_in_any_order(self):
        middle = [pad("n3", "D_N", 10, -1, "D", 0.3), pad("p3", "D_P", 10, 1, "D", 0.3)]
        shared = [*line("a", "D_N", (0, -2.5), (2, -1.2), (10, -1.2), (10, -1), (10.1, -1), (18, -1), (20, -0.5)), *line("b", "D_P", (0, 2.5), (2, 1), (10, 1), (18, 1), (20, 0.5))]
        with_vias = [*line("a", "D_N", (0, -2.5), (2, -0.2), (6, -0.4)), *line("b", "D_P", (0, 2.5), (2, 0.2), (6, 0.4)),
                     *line("c", "D_N", (6, -0.4), (12, -0.4), (20, -0.5), layer=B), *line("d", "D_P", (6, 0.4), (12, 0.4), (20, 0.5), layer=B)]
        vias = [via(f"{net}{x}", net, x, y) for x in (6, 20) for net, y in (("D_N", -0.4), ("D_P", 0.4))]
        for name, tracks, vias, pads in (("simple", [*N, *P], [], None), ("half way", [*N[:3], *P[:3]], [], None),
                                         ("shared", shared, [], [*board().pads, *middle]), ("vias", with_vias, vias, None)):
            with self.subTest(name):
                first = {(one.id, *one.ends) for one in sections(tracks, vias, pads)}
                for seed in range(20):
                    order = Random(seed)
                    found = sections(order.sample(tracks, len(tracks)), order.sample(vias, len(vias)), pads)
                    self.assertEqual({(one.id, *one.ends) for one in found}, first)

    def test_without_it_the_pads_can_be_joined_again(self):
        whole = board(tracks=[*N, *P])
        found = find_sections(whole)
        self.assertEqual(find_pairs(whole, couples_of(found))[0].missing, [])
        pair, = find_pairs(without(whole, set(found[0].items)), couples_of(found))
        self.assertEqual(pair.missing, [(0, 1)])
        self.assertEqual({(place.n.key, place.p.key) for place in pair.places}, {("n1", "p1"), ("n2", "p2")})

    def test_what_is_going_to_be_deleted_does_not_get_in_the_way(self):
        other = [track(f"e{y}", net, (3, y), (17, y)) for net, y in (("E_N", 0), ("E_P", 0.4))]
        sketch = Sketch(board(tracks=other, vias=[via("ev", "E_N", 5, 0)]), CustomRules())
        trace = Trace(("D_N", "D_P"), [Leg(F, WIDTH, [[[[3, -0.2], [17, -0.2]], [[3, 0.2], [17, 0.2]]]])], [[[5, -0.4], [5, 0.4]]], 0.6, 0.3)
        self.assertTrue(sketch.measure([trace])[0].clashes)
        sketch.remove({"e0", "e0.4", "ev"})
        self.assertEqual(sketch.measure([trace])[0].clashes, [])
        sketch.remove(set())
        self.assertTrue(sketch.measure([trace])[0].clashes)


if __name__ == "__main__":
    unittest.main()
