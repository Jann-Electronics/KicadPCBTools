"""Finds the way of a differential pair on one layer. Pure geometry in mm; it never talks to KiCad.

The pair is searched as one wide track (A* over a grid, with its direction and which side N is on), and at each end a
fan opens it towards both pads. Every result is measured again before it is given.
"""
import heapq
import math
from dataclasses import dataclass, field
from typing import Callable, Sequence

import numpy as np
import shapely
from shapely.geometry import LineString

from .surroundings import OFF_THE_EDGE_MM, TOLERANCE_MM, Surroundings

# The eight directions of a track. Y grows downwards, so the left of a heading (x, y) is (y, -x).
STEPS = ((1, 0), (1, 1), (0, 1), (-1, 1), (-1, 0), (-1, -1), (0, -1), (1, -1))
HEADINGS = np.array([np.array(step) / math.hypot(*step) for step in STEPS])
DIAGONAL = math.sqrt(2)
SLACK = TOLERANCE_MM / 2
# How far from the pads the pair can start.
REACH = 2.5
# The pair goes straight this much before its first bend, so that the fan does not get close to it.
STRAIGHT = 0.3
# How long a piece between two bends has to be, in track widths.
SQUARE = 1.5
# Costs, in mm of track: what is not beside the other one, the difference of length and a bend.
APART, UNEVEN, BEND = 1.6, 0.8, 0.12
MARGINS = (4.0, 15.0)
GRIDS = (0.05, 0.1, 0.2)
FAN_GRID = 0.1
MAX_CELLS = 160_000
MAX_STATES = 1_500_000
PROGRESS_EVERY = 4096
# Ways measured in each search before giving up, and once there is one, to look for a more even one.
MAX_FAILED, MAX_FOUND = 400, 120
# And the places looked at after the first one.
MAX_MORE = 20_000
SAME = 0.1
# To compare the finished ways: a bend counts more than in the search, because fewer of them look better.
SEEN_BEND = 0.2
# Where the lane of a straight pair is tried, between both ends.
LANES = 21
# How much longer than separate tracks the pair can be; the second, if it hardly goes together.
DETOUR, SHORT_DETOUR = 2, 1.2


@dataclass
class End:
    """Where a track of the pair starts or ends. 'heading' is set for the tip of a track that goes on."""
    point: tuple[float, float]
    heading: tuple[float, float] | None = None
    half: tuple[float, float] | None = None  # Of the size of its pad.
    # Where other tracks go from there: a new one does not turn back beside them.
    joined: tuple[tuple[float, float], ...] = ()


@dataclass
class Way:
    paths: tuple[np.ndarray, np.ndarray]  # Of N and of P, from the first end to the second.
    coupled: float  # Length that both tracks go side by side.

    @property
    def lengths(self) -> tuple[float, float]:
        return tuple(LineString(path).length for path in self.paths)

    @property
    def difference(self) -> float:
        n, p = self.lengths
        return abs(n - p)


@dataclass
class Search:
    ways: dict[str, Way] = field(default_factory=dict)  # By what each one is best at: 'beside', 'even' or 'apart'.
    # Without a way for the pair: 'first' or 'second' if it cannot leave those ends, or 'between'. And where it stopped.
    stuck: str = ""
    at: tuple[float, float] | None = None
    cancelled: bool = False
    # The points the pair goes through, moved to where it fits.
    through: list[tuple[float, float]] = field(default_factory=list)


class Cancelled(Exception):
    pass


class Router:
    max_failed, max_found, max_more = MAX_FAILED, MAX_FOUND, MAX_MORE
    max_cost = float("inf")
    reach, bend_cost, least_run, fan_grid, uneven_cost = REACH, BEND, 0.0, FAN_GRID, UNEVEN

    def __init__(self, around: Surroundings, gap: float, go_on: Callable[[], bool] = lambda: True):
        self.around, self.gap, self.width = around, gap, around.width
        self.pitch = self.width + gap
        self._go_on = go_on

    def search(self, first: tuple[End, End], second: tuple[End, End], through: Sequence[tuple[float, float]] = ()) -> Search:
        """Each end is a couple: the one of N and the one of P. 'through' has points for the middle of the pair, in order."""
        found = Search()
        self._stops = [np.array(point, float) for point in through]
        try:
            for margin in MARGINS:
                tried = self._search(first, second, margin)
                found.ways = {**tried.ways, **found.ways}
                found.stuck, found.at, found.through = tried.stuck, tried.at, tried.through
                if tried.stuck != "between" or tried.ways:
                    break
        except Cancelled:
            return Search(cancelled=True)
        if len(found.ways) > 1:
            found.ways.pop("apart", None)  # Only for when the pair cannot go together.
        return found

    def _check(self) -> None:
        if not self._go_on():
            raise Cancelled

    def _search(self, first, second, margin: float) -> Search:
        ends = np.array([end.point for end in (*first, *second)])
        area = np.array([*ends, *self._stops])
        low, high = area.min(0) - margin, area.max(0) + margin
        self._forbidden, self._others, *self._own = self.around.around((*(low - 1), *(high + 1)))
        found = Search()
        direct = None if self._stops else self._direct(first, second)
        if direct:
            found.ways["apart"] = direct
        straight = None if self._stops else self._straight(first, second)
        if straight:
            found.ways["beside"] = straight
            if straight.difference <= SAME:
                return found
        size = high - low
        self.grid = next((g for g in GRIDS if size[0] * size[1] / g / g <= MAX_CELLS), GRIDS[-1])
        # The middle of the first pads is on the grid, so the pair can leave them evenly.
        middle = (np.array(first[0].point) + first[1].point) / 2
        self.origin = middle - np.ceil((middle - low) / self.grid) * self.grid
        self.free, self.fits = self._free_cells(high)
        fans = []
        for name, couple, way in (("first", first, 1), ("second", second, -1)):
            self._check()
            fan = self._ahead(self._fans(couple, way), way)
            if not fan:
                found.stuck, found.at = name, tuple((np.array(couple[0].point) + couple[1].point) / 2)
                return found
            fans.append(fan)
        ways, at = self._walk(*fans, found.through)
        if not ways:
            found.stuck, found.at = "between", at
            return found
        ways = [way for way in (straight, *ways) if way]
        beside = min(ways[:2] if straight else ways[:1], key=_cost)
        even = min(ways, key=lambda way: way.difference + 0.1 * sum(way.lengths))
        if direct and not straight and sum(beside.lengths) > (DETOUR if beside.coupled >= 1 else SHORT_DETOUR) * sum(direct.lengths):
            return found  # The ends are so close that going together is only a detour.
        found.ways["beside"] = beside
        if beside.difference - even.difference > SAME:
            found.ways["even"] = even
        return found

    def _free_cells(self, high) -> tuple[np.ndarray, np.ndarray]:
        """The points where the middle of the pair fits, and the same by heading and side of N.

        A track can be on the pads of its own net, so those only count for the other track.
        """
        columns, rows = (np.floor((high - self.origin) / self.grid).astype(int) + 1)
        x, y = np.meshgrid(self.origin[0] + np.arange(columns) * self.grid, self.origin[1] + np.arange(rows) * self.grid)
        own = shapely.union_all(self._own)
        for copper in (self._others, own, *self._own):
            shapely.prepare(copper)
        reach = self.pitch / 2 + self.width / 2 + self.around.clearance - SLACK
        free, near = np.empty(x.shape, bool), np.empty(x.shape, bool)
        for row in range(0, len(x), 64):
            self._check()
            points = shapely.points(x[row:row + 64], y[row:row + 64])
            free[row:row + 64] = ~(shapely.dwithin(self._others, points, reach)
                                   | shapely.dwithin(self._forbidden, points, self.pitch / 2 + self.width / 2 + OFF_THE_EDGE_MM))
            near[row:row + 64] = shapely.dwithin(own, points, reach)
        fits = np.broadcast_to(free, (len(STEPS), 2, *free.shape)).copy()
        rows, columns = np.nonzero(free & near)
        centers = self._at(columns, rows)
        for turn, heading in enumerate(HEADINGS):
            self._check()
            for side in (0, 1):
                shift = np.array([heading[1], -heading[0]]) * self.pitch / 2 * (1 if side == 0 else -1)
                fits[turn, side, rows, columns] = ~(
                    shapely.dwithin(self._own[1], shapely.points(centers + shift), self.width / 2 + self.around.clearance - SLACK)
                    | shapely.dwithin(self._own[0], shapely.points(centers - shift), self.width / 2 + self.around.clearance - SLACK))
        return free, fits

    def _around(self, box) -> tuple:
        return self.around.around(box)

    def _at(self, x, y) -> np.ndarray:
        return self.origin + np.stack([np.asarray(x), np.asarray(y)], -1) * self.grid

    def _fans(self, couple: tuple[End, End], way: int) -> dict[tuple, tuple]:
        """The best way to open from the pads to each place where the pair can start: (cost, path of N, path of P, cell).

        The key is the column, the row, the heading and the side of N (0: left), as they are when walking from the first
        end to the second. 'way' is -1 at the second end, where the pair arrives.
        """
        points = [np.array(end.point) for end in couple]
        rows, columns = np.nonzero(self.free)
        middle, reach = (points[0] + points[1]) / 2, np.linalg.norm(points[0] - points[1]) / 2 + self.reach
        near = np.linalg.norm(self._at(columns, rows) - middle, axis=1) <= reach
        every = max(1, round(self.fan_grid / self.grid))
        offset = np.round((middle - self.origin) / self.grid).astype(int)
        near &= ((columns - offset[0]) % every == 0) & ((rows - offset[1]) % every == 0)
        rows, columns = rows[near], columns[near]
        centers = self._at(columns, rows)
        found: dict[tuple, tuple] = {}
        if not len(centers):
            return found
        # Only what is around: measuring against the whole board takes ten times longer.
        _, others, *own = self._around((*(centers.min(0) - 2), *(centers.max(0) + 2)))
        away = [shapely.union_all([others, own[1 - net]]) for net in (0, 1)]
        for copper in away:
            shapely.prepare(copper)
        for turn, heading in enumerate(HEADINGS):
            self._check()
            left, leave = np.array([heading[1], -heading[0]]), heading * way
            for side in (0, 1):
                here = np.nonzero(self.fits[turn, side, rows, columns])[0]
                if not len(here):
                    continue
                shift = left * self.pitch / 2 * (1 if side == 0 else -1)
                tips = [centers[here] + shift, centers[here] - shift]
                fans = [self._openings(away[0], couple[0], tips[0], leave)]
                fans.append(self._openings(away[1], couple[1], tips[1], leave, np.any([np.isfinite(lengths) for lengths, *_ in fans[0]], 0)))
                for n_lengths, n_lines, n_paths, n_looks in fans[0]:
                    for p_lengths, p_lines, p_paths, p_looks in fans[1]:
                        at = np.nonzero(np.isfinite(n_lengths) & np.isfinite(p_lengths))[0]
                        at = at[self._are_apart(n_lines[at], p_lines[at])]
                        ahead = [shapely.linestrings(np.stack([tip[at], tip[at] + leave * STRAIGHT], 1)) for tip in tips]
                        at = at[self._are_apart(n_lines[at], ahead[1]) & self._are_apart(p_lines[at], ahead[0])]
                        costs = (APART * (n_lengths[at] + p_lengths[at]) / 2 + n_looks[at] + p_looks[at]
                                 + self.uneven_cost * abs(n_lengths[at] - p_lengths[at]))
                        for i, cost in zip(at, costs):
                            cell = int(columns[here[i]]), int(rows[here[i]])
                            key = (*cell, turn, side)
                            if key not in found or cost < found[key][0]:
                                found[key] = float(cost), n_paths[i], p_paths[i], cell
        return found

    def _are_apart(self, one, other) -> np.ndarray:
        return shapely.distance(one, other) >= self.pitch - SLACK

    def _openings(self, away, end: End, tips: np.ndarray, leave: np.ndarray, wanted: np.ndarray | bool = True) -> list[tuple]:
        """The paths of one track from its end to each tip, in both shapes: length (infinite if not valid), line, path and what is added for its looks."""
        start = np.broadcast_to(np.array(end.point), tips.shape)
        options = []
        for paths in _bent_paths(start, tips):
            a, b = paths[:, 1] - paths[:, 0], paths[:, 2] - paths[:, 1]
            has_a, has_b = (np.linalg.norm(part, axis=1) > 1e-6 for part in (a, b))
            last = np.where(has_b[:, None], b, a)
            valid = (_angles(last, leave) <= 46) & wanted
            # A tiny piece between two bends is a square corner.
            valid &= ~(has_a & has_b & (np.linalg.norm(b, axis=1) < SQUARE * self.width) & (_angles(a, leave) > 46))
            if end.heading is not None:
                valid &= _angles(np.where(has_a[:, None], a, b), np.array(end.heading)) <= 91
                # Without a piece of its own, it is the pair that must not turn back over the track.
                valid &= has_a | has_b | (_angles(leave[None], np.array(end.heading))[0] <= 46)
            at = np.nonzero(valid)[0]
            lines = shapely.linestrings(paths[at])
            fits = ~(shapely.dwithin(away, lines, self.width / 2 + self.around.clearance - SLACK)
                     | shapely.dwithin(self._forbidden, lines, self.width / 2 + OFF_THE_EDGE_MM))
            at, lines = at[fits], lines[fits]
            lengths, all_lines = np.full(len(tips), np.inf), np.full(len(tips), None, object)
            lengths[at], all_lines[at] = shapely.length(lines), lines
            options.append((lengths, all_lines, paths, self._looks(end, a, b, leave)))
        return options

    def _looks(self, end: End, a: np.ndarray, b: np.ndarray, leave: np.ndarray) -> np.ndarray:
        """What is added to the cost of each path, made of the pieces a and b."""
        return np.zeros(len(a))

    def _ahead(self, fans: dict, way: int) -> dict:
        """The same fans, after the straight piece that follows them."""
        moved = {}
        rows, columns = self.free.shape
        for (x, y, turn, side), (cost, *rest) in fans.items():
            dx, dy = STEPS[turn][0] * way, STEPS[turn][1] * way
            step = self.grid * (DIAGONAL if dx and dy else 1)
            count = math.ceil(STRAIGHT / step)
            if 0 <= x + dx * count < columns and 0 <= y + dy * count < rows:
                if all(self.fits[turn, side, y + dy * i, x + dx * i] for i in range(1, count + 1)):
                    moved[x + dx * count, y + dy * count, turn, side] = cost + count * step, *rest
        return moved

    def _walk(self, starts: dict, goals: dict, through: list) -> tuple[list[Way], tuple[float, float]]:
        """The ways from the cheapest on, and the closest point to the goals it got to."""
        rows, columns = self.free.shape
        fits, grid = [[cells.tobytes() for cells in sides] for sides in self.fits], self.grid
        # What is left from each cell, by how many stops are behind; and the cells of each stop.
        rests, stops = [self._distances(goals)], []
        for point in reversed(self._stops):
            cells = np.array([(i % columns, i // columns) for i in rests[0]])
            nearest = cells[np.linalg.norm(self._at(*cells.T) - point, axis=1).argmin()]
            here = {(int(x), int(y)): (rests[0][int(y * columns + x)],) for x, y in cells[abs(cells - nearest).max(1) <= 1]}
            stops.insert(0, here)
            through.insert(0, tuple(self._at(*nearest).tolist()))
            rests.insert(0, self._distances(here))
        rest = rests[0]
        costs = {(*key, 0): start[0] for key, start in starts.items() if key[1] * columns + key[0] in rest}
        if not costs:
            reached = self._distances(starts)
            cells = np.array([(i % columns, i // columns) for i in reached])
            middle = np.array([key[:2] for key in goals]).mean(0)
            return [], tuple(self._at(*cells[np.linalg.norm(cells - middle, axis=1).argmin()]).tolist())
        before: dict[tuple, tuple | None] = dict.fromkeys(costs)
        heap = [(cost + rest[key[1] * columns + key[0]], key) for key, cost in costs.items()]
        heapq.heapify(heap)
        # The straight cells after a bend, so that the inner track keeps a piece between two bends.
        after_bend = max(2, math.ceil(self.pitch * 0.45 / grid), math.ceil(self.least_run / grid))
        done: set[tuple] = set()
        ways: list[Way] = []
        states, failed, limit, closest = MAX_STATES, 0, self.max_cost, (math.inf, (0, 0))
        while heap and len(done) < states and failed < self.max_failed and len(ways) < self.max_found:
            total, key = heapq.heappop(heap)
            if total > limit:
                break
            if len(key) == 6:
                way = self._build(key[:5], before, starts, goals)
                if self.is_valid(way):
                    ways.append(way)
                    limit, states = min(limit, total * 1.15), min(states, len(done) + self.max_more)
                else:
                    failed += 1
                continue
            if key in done:
                continue
            done.add(key)
            if len(done) % PROGRESS_EVERY == 0:
                self._check()
            x, y, turn, side, stage = key
            cost, left_to_go = costs[key], rests[stage][y * columns + x]
            if left_to_go < closest[0]:
                closest = left_to_go, (x, y)
            if stage == len(stops) and key[:4] in goals:
                heapq.heappush(heap, (cost + goals[key[:4]][0], (*key, 1)))
            for bend in (0, 1, -1):
                heading = (turn + bend) % 8
                dx, dy = STEPS[heading]
                count = after_bend if bend else 1
                if not (0 <= x + dx * count < columns and 0 <= y + dy * count < rows):
                    continue
                cells = [(x + dx * i, y + dy * i) for i in range(1, count + 1)]
                free = fits[heading][side]
                if not all(free[row * columns + column] for column, row in cells):
                    continue
                reached = stage + (stage < len(stops) and any(cell in stops[stage] for cell in cells))
                following = *cells[-1], heading, side, reached
                new = cost + count * grid * (DIAGONAL if dx and dy else 1) + (self.bend_cost if bend else 0)
                if new < costs.get(following, math.inf) - 1e-12:
                    costs[following], before[following] = new, key
                    heapq.heappush(heap, (new + rests[reached][following[1] * columns + following[0]], following))
        return ways, tuple(self._at(*closest[1]).tolist())

    def _distances(self, ends: dict) -> dict[int, float]:
        """From each cell that can be reached to the ends, with their costs, as if bends were free. By row * columns + column."""
        columns = self.free.shape[1]
        # With a closed cell all around, no step can leave the grid.
        free = np.pad(self.free, 1).ravel().tolist()
        wide = columns + 2
        steps = [(dy * wide + dx, self.grid * (DIAGONAL if dx and dy else 1)) for dx, dy in STEPS]
        costs: dict[int, float] = {}
        for (x, y, *_), (cost, *_) in ends.items():
            at = (y + 1) * wide + x + 1
            costs[at] = min(cost, costs.get(at, math.inf))
        heap = [(cost, at) for at, cost in costs.items()]
        heapq.heapify(heap)
        count = 0
        while heap:
            cost, at = heapq.heappop(heap)
            if cost > costs[at]:
                continue
            count += 1
            if count % PROGRESS_EVERY == 0:
                self._check()
            for move, length in steps:
                following = at + move
                if free[following] and cost + length < costs.get(following, math.inf):
                    costs[following] = cost + length
                    heapq.heappush(heap, (cost + length, following))
        return {(at // wide - 1) * columns + at % wide - 1: cost for at, cost in costs.items()}

    def _build(self, last: tuple, before: dict, starts: dict, goals: dict) -> Way:
        keys = [last]
        while before[keys[-1]] is not None:
            keys.append(before[keys[-1]])
        keys.reverse()
        start, goal = starts[keys[0][:4]], goals[last[:4]]
        middle = _joined([self._at(*start[3]), *(self._at(*key[:2]) for key in keys), self._at(*goal[3])])
        shift = self.pitch / 2 * (1 if last[3] == 0 else -1)
        paths = tuple(_joined([*start[1 + net], *_beside(middle, shift * sign), *goal[1 + net][::-1]])
                      for net, sign in ((0, 1), (1, -1)))
        return Way(paths, LineString(middle).length)

    def _direct(self, first, second) -> Way | None:
        """Each track on its own, with one straight and one diagonal piece."""
        options = [[_joined(path[0]) for path in _bent_paths(np.array([a.point]), np.array([b.point]))
                    if _follows(a, path[0]) and _follows(b, path[0][::-1])] for a, b in zip(first, second)]
        ways = [Way((n, p), 0.0) for n in options[0] for p in options[1] if len(n) > 1 and len(p) > 1]
        return min(filter(self.is_valid, ways), key=lambda way: sum(way.lengths), default=None)

    def _straight(self, first, second) -> Way | None:
        """The pair in one lane, which opens at 45 degrees at both ends: the simplest one, when it fits."""
        starts, ends = (np.array([end.point for end in couple], float) for couple in (first, second))
        found = []
        for heading in HEADINGS:
            self._check()
            left = np.array([heading[1], -heading[0]])
            lanes = np.linspace(starts.mean(0) @ left, ends.mean(0) @ left, LANES)
            for lane in lanes:
                for side in (1, -1):
                    paths, closed = [], []
                    for net, sign in ((0, side), (1, -side)):
                        a, b = starts[net], ends[net]
                        goes = lane + sign * self.pitch / 2
                        out, back = goes - a @ left, goes - b @ left
                        leaves, arrives = a + left * out + heading * abs(out), b + left * back - heading * abs(back)
                        paths.append([a, leaves, arrives, b])
                        closed.append((leaves @ heading, arrives @ heading))
                    beside = min(end for _, end in closed) - max(start for start, _ in closed)
                    if beside < STRAIGHT:
                        continue
                    way = Way(tuple(_joined(path) for path in paths), float(beside))
                    if all(_follows(couple[net], path) for net, path in enumerate(way.paths)
                           for couple, path in ((first, path), (second, path[::-1]))):
                        found.append(way)
        found.sort(key=_cost)
        return next((way for way in found if self.is_valid(way)), None)

    def is_valid(self, way: Way) -> bool:
        """Measured on the final tracks, whatever the search took for granted."""
        lines = [LineString(path) for path in way.paths]
        if not all(line.is_simple for line in lines) or lines[0].distance(lines[1]) < self.pitch - 2 * SLACK:
            return False
        if any(self._forbidden.dwithin(line, self.width / 2 + OFF_THE_EDGE_MM - SLACK) for line in lines):
            return False
        needed = self.width / 2 + self.around.clearance - 2 * SLACK
        return not any(copper.dwithin(line, needed) for net, line in enumerate(lines) for copper in (self._others, self._own[1 - net]))


def _cost(way: Way) -> float:
    n, p = way.lengths
    bends = sum(len(path) - 2 for path in way.paths) / 2
    return APART * ((n + p) / 2 - way.coupled) + way.coupled + UNEVEN * abs(n - p) + SEEN_BEND * bends


def _follows(end: End, path: np.ndarray) -> bool:
    if end.heading is None:
        return True
    steps = np.diff(path, axis=0)
    step = next((s for s in steps if np.linalg.norm(s) > 1e-6), None)
    return step is not None and _angles(step[None], np.array(end.heading))[0] <= 91


def _bent_paths(start: np.ndarray, end: np.ndarray) -> list[np.ndarray]:
    """Both ways to go from one to the other with a straight and a diagonal piece."""
    way = end - start
    short = abs(way).min(-1, keepdims=True)
    diagonal = np.sign(way) * short
    return [np.stack([start, start + diagonal, end], -2), np.stack([start, end - diagonal, end], -2)]


def _angles(vectors: np.ndarray, other: np.ndarray) -> np.ndarray:
    """In degrees; 0 for a vector without length."""
    sizes = np.linalg.norm(vectors, axis=-1) * np.linalg.norm(other)
    cosines = np.divide(vectors @ other, sizes, out=np.ones(len(vectors)), where=sizes > 1e-9)
    return np.degrees(np.arccos(np.clip(cosines, -1, 1)))


def _beside(points: np.ndarray, distance: float) -> np.ndarray:
    """The parallel path, on the left if the distance is positive, with sharp corners."""
    steps = np.diff(points, axis=0)
    steps /= np.linalg.norm(steps, axis=1, keepdims=True)
    normals = np.stack([steps[:, 1], -steps[:, 0]], -1)
    corners = normals[:-1] + normals[1:]
    corners *= 2 / (corners ** 2).sum(-1, keepdims=True)
    return points + distance * np.vstack([normals[:1], corners, normals[-1:]])


def _joined(points) -> np.ndarray:
    """Without repeated points, or those in the middle of a straight piece."""
    kept = [np.asarray(points[0], float)]
    for point in points[1:]:
        point = np.asarray(point, float)
        if np.linalg.norm(point - kept[-1]) < 1e-6:
            continue
        if len(kept) > 1:
            a, b = kept[-1] - kept[-2], point - kept[-1]
            if abs(a[0] * b[1] - a[1] * b[0]) <= 1e-6 * np.linalg.norm(a) and a @ b > 0:
                kept[-1] = point
                continue
        kept.append(point)
    return np.array(kept)
