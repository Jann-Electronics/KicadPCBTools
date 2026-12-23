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

from .router import DIAGONAL, HEADINGS, STEPS, End, Router, Way, _angles, _joined
from .surroundings import TOLERANCE_MM, Surroundings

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


class Walker(Router):
    max_failed, max_found, max_more = 60, 1, 0
    reach, bend_cost, least_run, fan_grid, uneven_cost = 1.6, 0.3, 0.4, 0.1, 0.5

    def __init__(self, around: Surroundings, width: float, gap: float):
        super().__init__(around, gap)
        self.width, self.pitch = width, width + gap
        self._chunks: dict[tuple, tuple] = {}
        self._outs: dict[tuple, dict] = {}

    def find(self, first: tuple[End, End], second: tuple[End, End] | None, stops: Sequence[tuple[float, float]], others: list, own: tuple[list, list],
             style: str = "", is_short: bool = False) -> Way | None:
        """Through the stops, to 'second' or as close as it gets to the last one. 'others' and 'own' are shapes that are not on the board yet:
        the copper of other pairs, and that of each net of this one. With 'is_short', without detours."""
        self._new_others, self._new_own, self._style = others, own, style
        self._stops = [np.array(point, float) for point in (stops if second else stops[:-1])]
        ends = np.array([end.point for end in (*first, *(second or ()))] + [list(stop) for stop in stops])
        longest = _longest([_middle(first), *stops, *([_middle(second)] if second else [])]) + sum(map(_spread, (first, *([second] if second else []))))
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
                if ways and (not is_short or sum(ways[0].lengths) / 2 <= longest):
                    return ways[0]
                if ways and second:
                    return None
            if not second:
                # That cell may need a turn that does not fit, or a detour.
                goals = self._closest(distances, np.array(stops[-1], float), True)
                ways = self._walk(starts, goals, [])[0] if goals else []
                return ways[0] if ways and (not is_short or sum(ways[0].lengths) / 2 <= longest) else None
        return None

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
        cost = self.bend_cost / 2 * ((has_a & has_b) + (_angles(last, leave) > 1).astype(float))
        # At the lane of a track that is almost there, a tiny piece cannot be avoided.
        cost = cost + KINK * (has_a & has_b & (np.minimum(long_a, long_b) < SHORT) & (_angles(a, leave) > 1))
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
            cost = cost + SIDEWAYS * (_angles(first, leave) > 46)
        if self._style == "straight":
            cost = cost + BACK * (_angles(first, leave) > 1)
        for other in end.joined:
            turn = _angles(first, -np.array(other))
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
        free = ~(shapely.dwithin(blocked, points, needed) | shapely.dwithin(forbidden, points, self.width / 2 + TOLERANCE_MM))
        free[[0, -1]], free[:, [0, -1]] = False, False
        a, b = (tuple(np.round((at - origin) / grid).astype(int).tolist()) for at in (start, goal))
        if not free[a[1], a[0]] or not free[b[1], b[0]]:
            return None
        cells = free.tolist()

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
                return _joined(np.array(path[::-1]))
            for bend in (0, 1, -1):
                heading = (turn + bend) % 8
                dx, dy = STEPS[heading]
                count = run if bend else 1
                if not all(0 < x + dx * i < columns and 0 < y + dy * i < rows and cells[y + dy * i][x + dx * i] for i in range(1, count + 1)):
                    continue
                following = x + dx * count, y + dy * count, heading
                cost = costs[key] + count * grid * (DIAGONAL if dx and dy else 1) + (SINGLE_BEND if bend else 0)
                if cost < costs.get(following, math.inf) - 1e-9:
                    costs[following], before[following] = cost, key
                    heapq.heappush(heap, (cost + left(*following[:2]), following))
        return None

    def is_valid(self, way: Way) -> bool:
        lines = [LineString(path) for path in way.paths]
        needed = self.width / 2 + self.around.clearance - TOLERANCE_MM
        return (all(line.is_simple for line in lines) and lines[0].distance(lines[1]) >= self.pitch - TOLERANCE_MM
                and self.around.are_free([way.paths], self.width)[0]
                and not any(shape.dwithin(line, needed) for net, line in enumerate(lines) for shape in (*self._new_others, *self._new_own[1 - net])))


def _middle(couple: tuple[End, End]) -> tuple[float, float]:
    return tuple(np.mean([end.point for end in couple], 0))


def _spread(couple: tuple[End, End]) -> float:
    return math.dist(couple[0].point, couple[1].point) / 2


def _longest(points: list) -> float:
    direct = sum(max(dx, dy) + (DIAGONAL - 1) * min(dx, dy) for dx, dy in (np.abs(np.subtract(b, a)) for a, b in zip(points, points[1:])))
    return max(LONG * direct, direct + LONG_MM)
