"""The way of a pair around what is in the middle, fast enough to follow the pointer. Pure geometry in mm.

It is the search of the router, but only for the first way, with a cost for what looks bad at the pads. It keeps what does not change: the grid is always the
same one, so the free cells and the ways out of the pads are worked out once.
"""
import heapq
import math
from itertools import product
from typing import Sequence

import numpy as np
import shapely
from shapely.geometry import LineString

from .evening import aligned, evened, straightened
from .lines import angles_to, joined_path, parallel_path
from .router import APART, DIAGONAL, HEADINGS, STEPS, STRAIGHT, UNEVEN, End, Router, Way, cost_of
from .surroundings import OFF_THE_EDGE_MM, TOLERANCE_MM, Surroundings

# How far from its ends and corners the pair can go: the second, if there is no way with the first.
MARGINS = (2.0, 6.0)
GRIDS = (0.05, 0.1, 0.2)
MAX_CELLS = 60_000
CHUNK = 32  # Cells of the side of each piece of grid that is kept.
OUT_MM = 3.0  # From the pads to the end of any way out of them.
MANY = 60  # Kept ways out.
# Costs of what looks bad at a pad, in mm of track: not leaving it straight, or by its long side, and turning back beside another track (up to 90 degrees, and more).
NOT_STRAIGHT, LONG_SIDE, BESIDE, BACK = 0.6, 0.5, 1.5, 4.0
# A piece shorter than this one looks like a kink.
KINK, SHORT = 0.8, 0.3
# Leaving to a side, for the pair to turn there.
SIDEWAYS = 0.5
# Each mm of diagonal after the first ones: far pads would come together in a wide triangle.
WIDE, SHORT_DIAGONAL = 1.0, 0.6
SINGLE_BEND = 0.3
# Each mm that it stays away from the pointer: a longer detour than what it gets closer is not worth it. And among how many cells it looks for where to stay.
AWAY, MANY_CELLS, EVERY = 2.0, 3000, 8
# The longest a way can be: so many times the direct one, or so many mm more if that is longer.
LONG, LONG_MM = 1.5, 2.0
MANY_BENDS = 8
# Each mm from a corner of the user to the pair.
CORNER = 8.0
# Right out of the pads: between how many places the pair can close or end, in mm, and how far past a pointer that is too close to them.
AIM_MM, BESIDE_MM, PAST_MM = 0.05, 0.1, 2.5
# This close to the pads, a pair that does not fit at the pointer waits at the closest place.
NEAR_MM = 1.5
# How much better another form has to be to take the place of the one on screen, half of it if it goes the same way.
STAY = 0.8
MAX_AIMED = 40
# The same for those that go from a corner to the pads.
MANY_LED, ENOUGH = 80, 8
# Each mm away from the pointer: more than any look, for the pair to be where it points. There the form on screen counts more, not to jump between two places that are as far.
OFF, KEPT_OFF = 20.0, 8
# With the pointer this close to one of the pads, or half of what is between them, the pair cannot be there without going around the other one: then its look counts more.
OVER_MM, OFF_OVER, UNEVEN_OVER = 0.8, 0.5, 2.0
# Each piece shorter than that, in mm.
TINY_COST, TINY_MM = 0.3, 0.15
# How much better N and P have to be on their own to leave the pair, in mm of track. Beside each other for this much, in pitches, they never do.
WORTH, TOGETHER = 0.3, 2
# Each mm that a track goes only to come back: it looks like a hump.
HUMP = 1.0
# From a corner: the shortest piece of the inner track, and how long the diagonal before a last piece can be, in mm.
PIECE_MM, SLANTS = 0.15, (0, 0.3, 0.6, 1, 2)
# If that is not free, it waits at the closest of these places: so many mm ahead, and then to a side.
WAITS = tuple(0.15 * step for step in range(15))


class Walker(Router):
    max_failed, max_found, max_more = 60, 1, 0
    reach, bend_cost, least_run, fan_grid, uneven_cost = 1.6, 0.3, 0.4, 0.1, 0.5

    def __init__(self, around: Surroundings, width: float, gap: float):
        super().__init__(around, gap)
        self.width, self.pitch = width, width + gap
        self._chunks: dict[tuple, tuple] = {}
        self._outs: dict[tuple, dict] = {}

    def find(self, first: tuple[End, End], second: tuple[End, End] | None, stops: Sequence[tuple[float, float]], others: list, own: tuple[list, list],
             style: str = "", is_short: bool = False, before: list | None = None) -> Way | None:
        """Through the stops, to 'second' or as close as it gets to the last one. 'others' and 'own' are shapes that are not on the board yet:
        the copper of other pairs, and that of each net of this one. With 'is_short', without detours. 'before' has the paths on screen, to keep their form."""
        self._new_others, self._new_own, self._style = others, own, style
        self._stops = [np.array(point, float) for point in (stops if second else stops[:-1])]
        ends = np.array([end.point for end in (*first, *(second or ()))] + [list(stop) for stop in stops])
        longest = _longest([_middle(first), *stops, *([_middle(second)] if second else [])]) + sum(map(_spread, (first, *([second] if second else []))))
        # It goes right to the pointer: from cell to cell it would jump while that hardly moves.
        aimed, is_tip = None, first[0].heading is not None
        if not second and not self._stops:
            aimed = (self._led if is_tip else self._aimed)(first, np.array(stops[-1], float), before)
        for margin in MARGINS:
            low, high = ends.min(0) - margin, ends.max(0) + margin
            self.grid = next((g for g in GRIDS if np.prod(high - low) / g / g <= MAX_CELLS), GRIDS[-1])
            starts = self._out_of(first, 1)
            goals = self._out_of(second, -1) if second else None
            self._look_at(low, high)
            starts = self._inside(starts)
            distances = self._distances(starts) if not second else {}
            goals = self._inside(goals) if second else self._closest(distances, np.array(stops[-1], float))
            if starts and goals:
                self.max_cost = sum(min(cost for cost, *_ in outs.values()) for outs in (starts, goals)) + longest + MANY_BENDS * self.bend_cost if is_short else math.inf
                ways, _ = self._walk(starts, goals, [])
                if is_tip and second and not self._stops:
                    ways = sorted([*ways, *self._led_to(first, goals)], key=lambda way: self.looks(way.paths, ()))
                if ways and (not is_short or sum(ways[0].lengths) / 2 <= longest):
                    if aimed:
                        off = math.dist(np.mean([path[-1] for path in ways[0].paths], 0), stops[-1])
                        # A cell is never right at the pointer.
                        kept = _kept(ways[0], before, is_tip)
                        cost = ways[0].cost + (OFF * off - kept * KEPT_OFF if off > self.grid else -kept)
                    return aimed if aimed and aimed.cost <= cost + STAY else ways[0]
                if ways and second:
                    return None
            if aimed:
                return aimed
            if not second:
                # That cell may need a turn that does not fit, or a detour.
                goals = self._closest(distances, np.array(stops[-1], float), True)
                ways = self._walk(starts, goals, [])[0] if goals else []
                return ways[0] if ways and (not is_short or sum(ways[0].lengths) / 2 <= longest) else None
        return None

    def _led(self, first: tuple[End, End], at: np.ndarray, before: list | None) -> Way | None:
        """The best way from the tips of a pair to a point, or as close as it can turn."""
        middle, heading, left, sign = _tip_of(first)
        aim = np.round(at / GRIDS[0]) * GRIDS[0] - middle
        turn = int((HEADINGS @ heading).argmax())
        ahead, wide = float(aim @ heading), float(aim @ left)
        # What a bend of 45 degrees takes from the inner track.
        bend = self.pitch / 2 * math.tan(math.pi / 8)
        out, slant, last = bend, PIECE_MM + 2 * bend, PIECE_MM + bend
        # Turns grow to the right.
        to_side, size = (-1 if wide > 0 else 1), abs(wide)
        lines = [((turn, max(out, ahead)),)]
        across = max(slant, size * DIAGONAL if ahead >= size + out else (ahead - out + size) / DIAGONAL)
        lines.append(((turn, max(out, ahead - across / DIAGONAL)), (turn + to_side, across)))
        for length in {max(slant, some) for some in SLANTS}:
            rest = length / DIAGONAL
            lines.append(((turn, max(out, ahead - rest)), (turn + to_side, length), (turn + 2 * to_side, max(last, size - rest))))
        if size > 1e-6:
            lines.append(((turn, out), (turn + to_side, max(slant, size * DIAGONAL)), (turn, max(last, ahead - out - size))))
        way = self._first_of(lines, middle, sign, aim, before)
        if way or np.linalg.norm(aim) > WAITS[-1]:
            return way
        waits = [((turn, out + far),) for far in WAITS]
        waits += [(*straight, (turn + side, slant + far)) for straight in waits for side in (1, -1) for far in WAITS]
        return self._first_of(waits, middle, sign, aim, before)

    def _led_to(self, first: tuple[End, End], goals: dict) -> list[Way]:
        """Some of the best ways from the tips of a pair to one of those places. The search goes from cell to cell, with longer pieces."""
        middle, heading, left, sign = _tip_of(first)
        turn, bend = int((HEADINGS @ heading).argmax()), self.pitch / 2 * math.tan(math.pi / 8)
        found = []
        for (_, _, way, side), (cost, n, p, cell) in goals.items():
            bends = (way - turn + 4) % 8 - 4
            if abs(bends) > 2 or (side == 0) != (sign > 0):
                continue
            to = self._at(*cell) - middle
            for line in _lines_to(float(to @ heading), -float(to @ left), bends, bend):
                found.append((cost + sum(length for _, length in line) + self.bend_cost * (len(line) - 1), [(turn + by, length) for by, length in line], n, p))
        found = sorted(found, key=lambda one: one[0])[:MANY_LED]
        ways = []
        for cost, line, n, p in found:
            points = np.vstack([middle, middle + np.cumsum([HEADINGS[way % 8] * length for way, length in line], 0)])
            paths = (joined_path([*parallel_path(points, self.pitch / 2 * side), *path[::-1]], 1e-4) for side, path in ((sign, n), (-sign, p)))
            ways.append(Way(tuple(paths), sum(length for _, length in line), cost))
        free = self.around.are_free([way.paths for way in ways], self.width)
        return [way for way in (way for way, is_free in zip(ways, free) if is_free) if self.is_valid(way)][:ENOUGH]

    def _first_of(self, lines: list, middle: np.ndarray, sign: int, aim: np.ndarray, before: list | None) -> Way | None:
        """The best of those lines where the pair fits. Each one has the heading and length of its pieces."""
        found = []
        for line in lines:
            points = np.vstack([middle, middle + np.cumsum([HEADINGS[way % 8] * length for way, length in line], 0)])
            paths = tuple(joined_path(parallel_path(points, self.pitch / 2 * side)) for side in (sign, -sign))
            way = Way(paths, sum(length for _, length in line))
            off = math.dist(points[-1], middle + aim)
            way.cost = way.coupled + self.bend_cost * (len(line) - 1) + OFF * off - _kept(way, before, True) * (KEPT_OFF if off > 0.01 else 1)
            found.append(way)
        free = self.around.are_free([way.paths for way in found], self.width)
        found = sorted((way for way, is_free in zip(found, free) if is_free), key=lambda way: way.cost)
        return next((way for way in found if self.is_valid(way)), None)

    def _aimed(self, first: tuple[End, End], at: np.ndarray, before: list | None) -> Way | None:
        """The best way to open from the pads and go straight to a point. If the pair does not fit there, to the closest place where it does."""
        middle = np.mean([end.point for end in first], 0)
        # On the grid, for what is drawn after it to go on in the same lane.
        aim = np.round(at / GRIDS[0]) * GRIDS[0] - middle
        is_near = np.linalg.norm(aim) < _spread(first) + NEAR_MM
        spread = _spread(first)
        # In a lane between the pads it opens at the pointer as anywhere else.
        is_between = abs(aim @ np.subtract(first[1].point, first[0].point)) / (2 * spread) < spread - self.pitch / 2
        is_over = not is_between and min(math.dist(middle + aim, end.point) for end in first) < min(spread, OVER_MM)
        self._off, self._uneven = (OFF_OVER, UNEVEN_OVER) if is_over else (OFF, self.uneven_cost)
        reach = np.linalg.norm(aim) + _spread(first) + PAST_MM + 2
        self._forbidden, others, *own = self._around((*(middle - reach), *(middle + reach)))
        away = [shapely.union_all([others, own[1 - net], *self._new_others]) for net in (0, 1)]
        for copper in away:
            shapely.prepare(copper)
        found = self._aims(first, middle, aim, 0, away, before, False)
        way = next((way for way in found[:MAX_AIMED] if self.is_valid(way)), None)
        if way or not is_near:
            return way
        found = self._aims(first, middle, aim, PAST_MM, away, before, True)
        return next((way for way in found[:MAX_AIMED] if self.is_valid(way)), None)

    def _aims(self, first: tuple[End, End], middle: np.ndarray, aim: np.ndarray, past: float, away: list, before: list | None, is_beside: bool) -> list[Way]:
        """The ways to open and go straight to there, the best first, or up to so far past it. With 'is_beside', also in lanes closer to the pads."""
        points = [np.array(end.point) for end in first]
        found = []
        for (turn, heading), side in product(enumerate(HEADINGS), (0, 1)):
            ahead = float(aim @ heading)
            if ahead < -1e-6:
                continue
            left = np.array([heading[1], -heading[0]])
            shift = left * self.pitch / 2 * (1 if side == 0 else -1)
            wide = float(aim @ left)
            # Places that do not depend on the pointer, for the end not to shake with it.
            asides, unit = np.array([wide]), GRIDS[0] * (1 if turn % 2 == 0 else 1 / DIAGONAL)
            if is_beside:
                base = float(middle @ left)
                lanes = np.arange(round(min(0, wide) / BESIDE_MM), round(max(0, wide) / BESIDE_MM) + 1) * BESIDE_MM
                asides = np.append(asides, np.round((lanes + base) / unit) * unit - base)
            last = ahead + past
            steps = np.arange(0, last, BESIDE_MM if is_beside else AIM_MM)
            centers, closes, lanes = [], [], []
            for aside in asides:
                lane = middle + left * aside
                # Where each track gets to its lane in one piece, and the same for the outer one of both.
                exact = [abs((lane + shift * sign - point) @ left) + (point - middle) @ heading for point, sign in zip(points, (1, -1))]
                some = np.unique(np.round([*steps, *(one + more for one in exact for more in (0, self.pitch * math.tan(math.pi / 8)))], 9))
                some = some[(some >= 0) & (some <= last - STRAIGHT + 1e-9)]
                centers.append(lane + some[:, None] * heading)
                closes.append(some)
                lanes.append(np.full(len(some), aside))
            centers, closes, lanes = map(np.concatenate, (centers, closes, lanes))
            if not len(closes):
                continue
            tips = [centers + shift, centers - shift]
            fans = [self._openings(away[net], first[net], tips[net], heading) for net in (0, 1)]
            for (n_lengths, _, n_paths, n_looks), (p_lengths, _, p_paths, p_looks) in product(*fans):
                fits = np.nonzero(np.isfinite(n_lengths) & np.isfinite(p_lengths))[0]
                axis = int(abs(heading[0]) < 0.5)
                ends = np.maximum(closes[fits] + STRAIGHT, ahead)
                places = (middle[axis] + left[axis] * lanes[fits] + heading[axis] * ends) * np.sign(heading[axis])
                ends = ends + (np.ceil(places / GRIDS[0] - 1e-6) * GRIDS[0] - places) / abs(heading[axis])
                off = np.hypot(ends - ahead, lanes[fits] - wide)
                costs = (APART * (n_lengths[fits] + p_lengths[fits]) / 2 + n_looks[fits] + p_looks[fits] + self._uneven * abs(n_lengths[fits] - p_lengths[fits])
                         + ends - closes[fits] + self._off * off)
                for i, end, cost, far in zip(fits, ends, costs, off):
                    tip = middle + left * lanes[i] + heading * end
                    paths = tuple(joined_path([*path[i], tip + shift * sign]) for path, sign in ((n_paths, 1), (p_paths, -1)))
                    way = Way(paths, float(end - closes[i]))
                    tiny = sum(int((np.linalg.norm(np.diff(path, axis=0), axis=1) < TINY_MM).sum()) for path in paths)
                    way.cost = float(cost) + TINY_COST * tiny - _kept(way, before) * (KEPT_OFF * self._off / OFF if far > 0.01 else 1)
                    found.append(way)
        return sorted(found, key=lambda way: way.cost)

    def _look_at(self, low, high) -> None:
        a, b = (np.floor(np.array(corner) / self.grid / CHUNK).astype(int) for corner in (low, high))
        rows = [[self._chunk(x, y) for x in range(a[0], b[0] + 1)] for y in range(a[1], b[1] + 1)]
        self._offset = a * CHUNK
        self.origin = self._offset * self.grid
        self.free = np.block([[free for free, _ in row] for row in rows])
        self.fits = np.concatenate([np.concatenate([fits for _, fits in row], 3) for row in rows], 2)
        self._add_new()

    def _chunk(self, x: int, y: int) -> tuple:
        key = self.grid, x, y
        if key not in self._chunks:
            self.origin = np.array([x, y]) * CHUNK * self.grid
            high = self.origin + (CHUNK - 0.5) * self.grid
            self._forbidden, self._others, *self._own = self.around.around((*(self.origin - 1), *(high + 1)))
            self._chunks[key] = self._free_cells(high)
        return self._chunks[key]

    def _add_new(self) -> None:
        """Takes away the cells that are too close to what is not on the board yet."""
        reach = self.pitch / 2 + self.width / 2 + self.around.clearance - TOLERANCE_MM
        rows, columns = np.nonzero(self.free)
        points = shapely.points(self._at(columns, rows))
        if self._new_others:
            near = shapely.dwithin(shapely.union_all(self._new_others), points, reach)
            self.free = self.free.copy()
            self.free[rows[near], columns[near]] = False
            self.fits[:, :, rows[near], columns[near]] = False
        if any(self._new_own):
            near = shapely.dwithin(shapely.union_all([*self._new_own[0], *self._new_own[1]]), points, reach)
            rows, columns = rows[near], columns[near]
            centers = self._at(columns, rows)
            for (turn, heading), side in product(enumerate(HEADINGS), (0, 1)):
                shift = np.array([heading[1], -heading[0]]) * self.pitch / 2 * (1 if side == 0 else -1)
                for net, sign in ((1, 1), (0, -1)):
                    if self._new_own[net]:
                        close = shapely.dwithin(shapely.union_all(self._new_own[net]), shapely.points(centers + shift * sign),
                                                self.width / 2 + self.around.clearance - TOLERANCE_MM)
                        self.fits[turn, side, rows[close], columns[close]] = False

    def _out_of(self, couple: tuple[End, End], way: int) -> dict:
        """The ways out of a place, by their cells in the whole grid."""
        vias = [at for net in self._new_own for at in net if any(at.distance(shapely.Point(end.point)) < 1e-6 for end in couple)]
        key = self.grid, way, tuple((*end.point, end.heading, end.half, end.joined) for end in couple), self._style, tuple(shape.wkb for shape in vias)
        if key not in self._outs:
            points = np.array([end.point for end in couple])
            reach = np.linalg.norm(points[0] - points[1]) / 2 + OUT_MM
            low, high = points.mean(0) - reach, points.mean(0) + reach
            # They are kept, so what is only there now does not count: the final way is measured with it.
            new = self._new_others, self._new_own
            self._new_others, self._new_own = [], tuple([shape for shape in shapes if shape in vias] for shapes in self._new_own)
            self._look_at(low, high)
            self._forbidden = self.around.around((*low, *high))[0]
            outs = self._ahead(self._fans(couple, way), way)
            self._new_others, self._new_own = new
            x, y = self._offset.tolist()
            if len(self._outs) >= MANY:
                self._outs.clear()
            self._outs[key] = {(a + x, b + y, *rest): (cost, n, p, (c[0] + x, c[1] + y)) for (a, b, *rest), (cost, n, p, c) in outs.items()}
        return self._outs[key]

    def _inside(self, outs: dict) -> dict:
        """Those in the part of the grid that is looked at, by their cells in it."""
        (x, y), (rows, columns) = self._offset.tolist(), self.free.shape
        return {(a - x, b - y, turn, side): (cost, n, p, (c[0] - x, c[1] - y)) for (a, b, turn, side), (cost, n, p, c) in outs.items()
                if 0 <= a - x < columns and 0 <= b - y < rows and self.fits[turn, side, b - y, a - x]}

    def _closest(self, distances: dict, at: np.ndarray, is_any: bool = False) -> dict:
        """The free cell closest to that point that can be reached, in any heading. With 'is_any', many of them, and the farther the more they cost."""
        columns = self.free.shape[1]
        fits = self.fits.any((0, 1)).ravel()
        reached = np.array([cell for cell in distances if fits[cell]], int)
        if not len(reached):
            return {}
        cells = np.stack([reached % columns, reached // columns], 1)
        far = np.linalg.norm(self._at(*cells.T) - at, axis=1)
        costs = AWAY * far + np.array([distances[cell] for cell in reached.tolist()])
        chosen = np.argsort(costs)[:MANY_CELLS:EVERY] if is_any else [costs.argmin()]
        if is_any:
            self.max_cost = float(costs.min()) + 2 * MANY_BENDS * self.bend_cost
        goals = {}
        for ((x, y), away), ((turn, heading), side) in product(zip(cells[chosen].tolist(), far[chosen].tolist()), product(enumerate(HEADINGS), (0, 1))):
            if self.fits[turn, side, y, x]:
                shift = np.array([heading[1], -heading[0]]) * self.pitch / 2 * (1 if side == 0 else -1)
                center = self._at(x, y)
                goals[x, y, turn, side] = (AWAY * away if is_any else 0.0), np.array([center + shift]), np.array([center - shift]), (x, y)
        return goals

    def _around(self, box) -> tuple:
        forbidden, others, *own = super()._around(box)
        return forbidden, others, *(shapely.union_all([copper, *new]) if new else copper for copper, new in zip(own, self._new_own))

    def _looks(self, end: End, a: np.ndarray, b: np.ndarray, leave: np.ndarray) -> np.ndarray:
        long_a, long_b = np.linalg.norm(a, axis=1), np.linalg.norm(b, axis=1)
        has_a, has_b = long_a > 1e-6, long_b > 1e-6
        first, last = np.where(has_a[:, None], a, b), np.where(has_b[:, None], b, a)
        is_diagonal = [abs(abs(piece[:, 0]) - abs(piece[:, 1])) < 1e-6 for piece in (a, b)]
        cost = self.bend_cost / 2 * ((has_a & has_b) + (angles_to(last, leave) > 1).astype(float))
        # At the lane of a track that is almost there, a tiny piece cannot be avoided.
        cost = cost + KINK * (has_a & has_b & (np.minimum(long_a, long_b) < SHORT) & (angles_to(a, leave) > 1))
        if self._style != "diagonal":
            diagonal = np.where(has_a & is_diagonal[0], long_a, 0) + np.where(has_b & is_diagonal[1], long_b, 0)
            cost = cost + WIDE * np.maximum(0, diagonal - SHORT_DIAGONAL)
        if end.half:
            x, y = end.half
            goes_x = abs(first[:, 1]) < 1e-6
            leaves_diagonal = np.where(has_a, is_diagonal[0], has_b & is_diagonal[1])
            is_short = has_a & has_b & (long_a < np.where(goes_x, x, y))
            cost = cost + NOT_STRAIGHT * (~leaves_diagonal if self._style == "diagonal" else leaves_diagonal | is_short)
            cost = cost + LONG_SIDE * (goes_x & (y > 1.3 * x) | (abs(first[:, 0]) < 1e-6) & (x > 1.3 * y))
            cost = cost + SIDEWAYS * (angles_to(first, leave) > 46)
        if self._style == "straight":
            cost = cost + BACK * (angles_to(first, leave) > 1)
        for other in end.joined:
            turn = angles_to(first, -np.array(other))
            cost = cost + np.where(turn > 91, BACK, np.where(turn > 46, BESIDE, 0))
        return cost

    def apart(self, first: tuple[End, End], second: tuple[End, End], others: list, own: tuple[list, list], is_short: bool = False) -> tuple | None:
        """Each net on its own track, one after the other, for ends where N and P are mixed."""
        best = None
        for order in ((0, 1), (1, 0)):
            paths, new = [None, None], (list(own[0]), list(own[1]))
            for net in order:
                paths[net] = self._single(net, first[net].point, second[net].point, [*others, *new[1 - net]],
                                          np.array([end.point for end in (*first, *second)]))
                if paths[net] is None or (is_short and LineString(paths[net]).length > _longest([first[net].point, second[net].point])):
                    break
                new[net].append(LineString(paths[net]).buffer(self.width / 2))
            else:
                length = sum(LineString(path).length for path in paths)
                if best is None or length < best[0] - 1e-6:
                    best = length, tuple(paths)
        return best and best[1]

    def separate(self, first: tuple[End, End], second: tuple[End, End], others: list, own: tuple[list, list], paths: list, style: str = "") -> tuple | None:
        """Each net straight to its end, if in 'paths' they hardly go side by side and it is a detour."""
        if self._beside(paths) >= TOGETHER * self.pitch:
            return None
        most = self.worth(paths) - WORTH
        n, p = (_octile(a.point, b.point) for a, b in zip(first, second))
        if APART * (n + p) / 2 + self.uneven_cost * abs(n - p) >= most:
            return None
        self._new_others, self._new_own = others, own
        ways = self._on_their_own(first, second)
        if ways:
            return min(ways, key=lambda way: (_leaves(way, style), _between(way))).paths if min(map(self._worth, ways)) < most else None
        around = self.apart(first, second, others, own, True)
        return around if around and self._worth(Way(around, 0.0)) < most else None

    def worth(self, paths: list) -> float:
        """What a pair costs, in mm of track: the less, the better."""
        return self._worth(Way(tuple(paths), self._beside(paths)))

    def _beside(self, paths: list) -> float:
        n, p = map(LineString, paths)
        return n.intersection(p.buffer(self.pitch * 1.05)).length

    def looks(self, paths: list, corners: Sequence[tuple[float, float]]) -> float:
        """The same, with what its tiny pieces, its humps and leaving the corners of the user cost."""
        lines = [LineString(path) for path in paths]
        lengths = np.concatenate([np.linalg.norm(np.diff(path, axis=0), axis=1) for path in paths])
        off = sum(max(line.distance(shapely.Point(at)) for line in lines) - self.pitch / 2 for at in corners)
        humps = sum(float((abs(np.diff(path, axis=0)).sum(0) - abs(path[-1] - path[0])).sum()) for path in map(np.array, paths))
        return self.worth(paths) + KINK * float(np.maximum(0, 1 - lengths / SHORT).sum()) + HUMP * humps + CORNER * off

    def _worth(self, way: Way) -> float:
        # In a short way, going together counts more than the same length.
        return cost_of(way) - (UNEVEN - self.uneven_cost) * way.difference

    def _single(self, net: int, start, goal, new: list, ends: np.ndarray) -> np.ndarray | None:
        grid, needed = GRIDS[0], self.width / 2 + self.around.clearance - TOLERANCE_MM
        low, high = ends.min(0) - MARGINS[0], ends.max(0) + MARGINS[0]
        if np.prod(high - low) / grid / grid > MAX_CELLS:
            return None
        start, goal = np.array(start), np.array(goal)
        origin = start - np.ceil((start - low) / grid) * grid
        columns, rows = (np.ceil((high - origin) / grid)).astype(int) + 1
        x, y = np.meshgrid(origin[0] + np.arange(columns) * grid, origin[1] + np.arange(rows) * grid)
        forbidden, copper, *own = self.around.around((*(low - 1), *(high + 1)))
        blocked = shapely.union_all([copper, own[1 - net], *new])
        shapely.prepare(blocked)
        points = shapely.points(x, y)
        away = (blocked, needed), (forbidden, self.width / 2 + OFF_THE_EDGE_MM)
        free = ~np.logical_or.reduce([shapely.dwithin(shape, points, reach) for shape, reach in away])
        free[[0, -1]], free[:, [0, -1]] = False, False
        a, b = (tuple(np.round((at - origin) / grid).astype(int).tolist()) for at in (start, goal))
        if not free[a[1], a[0]] or not free[b[1], b[0]]:
            return None
        cells, cut = free.tolist(), _cut_steps(away, points, free, grid)

        def left(x: int, y: int) -> float:
            dx, dy = abs(x - b[0]), abs(y - b[1])
            return grid * (max(dx, dy) + (DIAGONAL - 1) * min(dx, dy))

        costs = {(*a, turn): 0.0 for turn in range(8)}
        before = dict.fromkeys(costs)
        heap = [(left(*a), key) for key in costs]
        done = set()
        run = math.ceil(self.width / grid)
        while heap:
            _, key = heapq.heappop(heap)
            if key in done:
                continue
            done.add(key)
            x, y, turn = key
            if (x, y) == b:
                path = []
                while key is not None:
                    path.append(origin + np.array(key[:2]) * grid)
                    key = before[key]
                return joined_path(np.array(path[::-1]))
            for bend in (0, 1, -1):
                heading = (turn + bend) % 8
                dx, dy = STEPS[heading]
                count = run if bend else 1
                if not all(0 < x + dx * i < columns and 0 < y + dy * i < rows and cells[y + dy * i][x + dx * i]
                           and (x + dx * (i - 1), y + dy * (i - 1), heading) not in cut for i in range(1, count + 1)):
                    continue
                following = x + dx * count, y + dy * count, heading
                cost = costs[key] + count * grid * (DIAGONAL if dx and dy else 1) + (SINGLE_BEND if bend else 0)
                if cost < costs.get(following, math.inf) - 1e-9:
                    costs[following], before[following] = cost, key
                    heapq.heappush(heap, (cost + left(*following[:2]), following))
        return None

    def even(self, paths: list, near: float = 0.5) -> list:
        """The same tracks at the same distance all the way and without tiny pieces, if that fits."""
        found = evened(*paths, self.pitch, near)
        return [np.array(path) for path in found] if found and self.is_valid(Way(found, 0.0)) else paths

    def arrived(self, paths: list) -> list:
        """The same tracks without a step to the side before the last pads, if that fits."""
        for ways in (straightened, aligned):
            for found in ways(*([tuple(map(float, at)) for at in path] for path in paths), self.pitch):
                if self.is_valid(Way(found, 0.0)):
                    paths = [np.array(path) for path in found]
                    break
        return paths

    def is_valid(self, way: Way) -> bool:
        lines = [LineString(path) for path in way.paths]
        needed = self.width / 2 + self.around.clearance - TOLERANCE_MM
        return (all(line.is_simple for line in lines) and lines[0].distance(lines[1]) >= self.pitch - TOLERANCE_MM
                and self.around.are_free([way.paths], self.width)[0]
                and not any(shape.dwithin(line, needed) for net, line in enumerate(lines) for shape in (*self._new_others, *self._new_own[1 - net])))


def _cut_steps(away: tuple, points: np.ndarray, free: np.ndarray, grid: float) -> set[tuple[int, int, int]]:
    """The steps between two free cells, with their heading, that get too close to something halfway."""
    # From two cells farther than this, no step does.
    near = np.logical_or.reduce([shapely.dwithin(shape, points, math.hypot(reach, grid * DIAGONAL / 2) + 1e-9) for shape, reach in away])
    cut = set()
    for turn, (dx, dy) in enumerate(STEPS[:4]):
        next_free, next_near = (np.roll(cells, (-dy, -dx), (0, 1)) for cells in (free, near))
        rows, columns = np.nonzero(free & next_free & (near | next_near))
        ends = np.stack([points[rows, columns], points[rows + dy, columns + dx]], 1)
        steps = shapely.linestrings(shapely.get_coordinates(ends).reshape(-1, 2, 2))
        is_cut = np.logical_or.reduce([shapely.dwithin(shape, steps, reach) for shape, reach in away])
        for x, y in zip(columns[is_cut].tolist(), rows[is_cut].tolist()):
            cut |= {(x, y, turn), (x + dx, y + dy, turn + 4)}
    return cut


def _kept(way: Way, before: list | None, is_tip: bool = False) -> float:
    """What it is worth not to change what is on screen. With 'is_tip', the way is only the end of it."""
    if not before:
        return 0.0
    old, new = ([_turns(path) for path in paths] for paths in (before, way.paths))
    if is_tip:
        old = [one[-len(other):] for one, other in zip(old, new)]
    return STAY if old == new else STAY / 2 if old[0][-1:] == new[0][-1:] else 0.0


def _turns(path) -> list[int]:
    return [round(math.degrees(math.atan2(y, x)) / 45) % 8 for x, y in np.diff(np.array(path, float), axis=0)]


def _tip_of(couple: tuple[End, End]) -> tuple[np.ndarray, np.ndarray, np.ndarray, int]:
    """Of a pair that goes on: its middle, its heading, what is to its left, and 1 if N is there or -1."""
    middle, heading = np.mean([end.point for end in couple], 0), np.array(couple[0].heading)
    left = np.array([heading[1], -heading[0]])
    return middle, heading, left, 1 if (np.array(couple[0].point) - middle) @ left > 0 else -1


def _lines_to(ahead: float, right: float, bends: int, bend: float) -> list[list[tuple[int, float]]]:
    """The ways to a point in up to three pieces, turning so many times 45 degrees to the right in all: the turn and length of each one.
    'bend' is what each turn takes from the inner track."""
    out, slant, last = bend, PIECE_MM + 2 * bend, PIECE_MM + bend
    side = 1 if (bends or right) > 0 else -1
    aside = right * side
    if not bends:
        if aside < 1e-6:
            return [[(0, ahead)]] if ahead >= last else []
        room = ahead - aside
        lines = [[(0, first), (side, aside * DIAGONAL), (0, room - first)] for first in (out, room - last)]
    elif abs(bends) == 1:
        lines = [[(0, ahead - aside), (side, aside * DIAGONAL)]]
        slant = last
    else:
        lines = [[(0, ahead - some), (side, some * DIAGONAL), (2 * side, aside - some)]
                 for some in (slant / DIAGONAL, *(length / DIAGONAL for length in SLANTS if length > slant), min(ahead - out, aside - last))]
    return [line for line in lines if line[0][1] >= out - 1e-9 and line[1][1] >= slant - 1e-9 and line[-1][1] >= last - 1e-9]


def _middle(couple: tuple[End, End]) -> tuple[float, float]:
    return tuple(np.mean([end.point for end in couple], 0))


def _spread(couple: tuple[End, End]) -> float:
    return math.dist(couple[0].point, couple[1].point) / 2


def _leaves(way: Way, style: str) -> int:
    """How many tracks do not leave their pad as it was asked."""
    return sum((_turns(path)[0] % 2 == 1) != (style == "diagonal") for path in way.paths) if style else 0


def _between(way: Way) -> float:
    """How far N and P are from each other along the way."""
    n, p = map(LineString, way.paths)
    return sum(n.interpolate(part, normalized=True).distance(p.interpolate(part, normalized=True)) for part in np.linspace(0, 1, 9))


def _octile(a, b) -> float:
    dx, dy = np.abs(np.subtract(b, a))
    return float(max(dx, dy) + (DIAGONAL - 1) * min(dx, dy))


def _longest(points: list) -> float:
    direct = sum(_octile(a, b) for a, b in zip(points, points[1:]))
    return max(LONG * direct, direct + LONG_MM)
