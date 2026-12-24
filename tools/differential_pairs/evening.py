"""Leaves both tracks of a pair at the same distance all the way, without the tiny pieces that the search leaves. Pure geometry in mm.

`drag.ts` finds the middle of a pair in the same way, to move a piece of it.
"""
from itertools import combinations, product
from math import dist

import numpy as np
from shapely.geometry import LineString, Point

from .lines import joined_path, parallel_path

Line = list[tuple[float, float]]

# How far from the pitch is still the pitch, and how many times it the tracks can be apart and still go together.
SAME_MM, WIDEST = 0.005, 1.6
# The tracks have to be side by side for at least this much to count, and where they are not for this many pitches, it is another part.
SEEN_MM, BREAK = 0.01, 4
TINY = 1e-6
# How much later the outer track of two in parallel turns, in pitches, and the diagonals of a way out that starts along the pads, in mm.
STAGGER, DIAGONALS = 0.4143, (0.5, 0.25)
BEND = 0.2
GRID = 0.05


def evened(n: Line, p: Line, pitch: float, near: float = 0.5) -> tuple[Line, Line] | None:
    """Both tracks beside a line in the middle with as few corners as possible, where they go together. None if nothing changes.
    'near' is how far from where it was the line can go, in pitches."""
    paths = [[tuple(map(float, at)) for at in path] for path in (n, p)]
    # From the last one: the numbers of the pieces before it do not change.
    is_changed = False
    for run in reversed(_runs(*paths, pitch)):
        middle = _middle(run)
        line = _tidied(middle, pitch * near)
        side = 1 if run[0]["apart"] > 0 else -1
        for one in ([line] if line == middle else [line, middle]):
            tracks = [_beside(one, side * sign * pitch / 2) for sign in (-1, 1)]
            joined = [_joined([*path[:run[0][net] + 1], *track[1:-1], *path[run[-1][net] + 1:]]) for net, (path, track) in enumerate(zip(paths, tracks))]
            if all(_goes_on(track, one) for track in tracks) and all(_is_straight(path) or not _is_straight(old) for path, old in zip(joined, paths)):
                is_changed |= any(len(a) != len(b) or any(dist(x, y) > SAME_MM for x, y in zip(a, b)) for a, b in zip(joined, paths))
                paths = joined
                break
    return tuple(paths) if is_changed else None


def straightened(n: Line, p: Line, pitch: float) -> list[tuple[Line, Line]]:
    """The ways to get to the last pads without a step to the side before them, the best first: each track leaves the lane on its own.
    Only if the pair was already going between them, or almost."""
    runs = _runs(n, p, pitch)
    line = _middle(runs[-1]) if runs else []
    if len(line) < 4:
        return []
    a, b, c, d = line[-4:]
    heading = _heading(a, b)
    pads = (n[-1][0] + p[-1][0]) / 2, (n[-1][1] + p[-1][1]) / 2
    if _dot(heading, _heading(c, d)) < 1 - 1e-4 or abs(_cross(_minus(pads, a), heading)) > max(pitch, dist(n[-1], p[-1]) / 2):
        return []
    ways = []
    for net, path in enumerate((n, p)):
        # Where its lane starts: the last corner before the step, or its start.
        first = max((i for i in range(len(path) - 1) if _dot(_minus(path[i], a), heading) < _dot(_minus(b, a), heading) and _is_along(path[i], path[i + 1], heading, b)), default=None)
        if first is None:
            return []
        pad, lane = path[-1], path[first]
        back = -heading[0], -heading[1]
        aside = _cross(heading, _minus(lane, pad))
        across = (-heading[1], heading[0]) if aside > 0 else (heading[1], -heading[0])
        size = abs(aside)
        outs = []
        for diagonal, out in ((size, 0), (size, pitch * STAGGER), *((some, 0) for some in DIAGONALS if some < size)):
            turn = _along(_along(pad, across, size - diagonal), back, out)
            joins = _along(_along(turn, across, diagonal), back, diagonal)
            if _dot(_minus(joins, lane), heading) > 0:
                outs.append(_joined([*path[:first + 1], joins, turn, pad]))
        ways.append(outs)
    found = [(one, other) for one, other in product(*ways) if LineString(one).distance(LineString(other)) > min(pitch, dist(n[-1], p[-1])) - 10 * TINY]
    return sorted(found, key=lambda pair: abs(_length(pair[0]) - _length(pair[1])) + sum(_length(path) + BEND * len(path) for path in pair) / 2)


def aligned(n: Line, p: Line, pitch: float) -> list[tuple[Line, Line]]:
    """The pair with its last lane a bit to a side, for one of the tracks to go into its pad without a small step. The smallest move first."""
    runs = _runs(n, p, pitch)
    if not runs:
        return []
    last = runs[-1][-1]
    heading = last["heading"]
    normal = heading[1], -heading[0]
    ways = []
    for net, path in enumerate((n, p)):
        lane, pad = last[net], path[-1]
        aside = _dot(_minus(pad, path[lane]), normal)
        if lane == len(path) - 2 or lane == 0 or abs(aside) > pitch / 2 or _dot(_minus(pad, path[lane]), heading) <= 0:
            continue
        slid = [_slid(track, last[at], _along((0, 0), normal, aside)) for at, track in enumerate((n, p))]
        slid[net] = slid[net] and [*slid[net][:lane + 1], pad]
        if all(slid):
            ways.append((abs(aside), tuple(map(_joined, slid))))
    return [way for _, way in sorted(ways)]


def _slid(path: Line, piece: int, by) -> Line | None:
    """With that piece moved to a side, and those beside it longer or shorter. None if one of them has no room."""
    if not 0 < piece < len(path) - 2:
        return None
    on, heading = (path[piece][0] + by[0], path[piece][1] + by[1]), _heading(path[piece], path[piece + 1])
    ends = []
    for at in (piece - 1, piece + 1):
        beside = _heading(path[at], path[at + 1])
        turn = _cross(beside, heading)
        if abs(turn) < 1e-3:
            return None
        ends.append(_along(path[at], beside, _cross(_minus(on, path[at]), heading) / turn))
    moved = [*path[:piece], *ends, *path[piece + 2:]]
    is_ahead = all(_dot(_minus(b, a), _heading(c, d)) > -TINY for a, b, c, d in zip(moved, moved[1:], path, path[1:]))
    return moved if is_ahead else None


def shortened(n: Line, p: Line, pitch: float) -> list[tuple[Line, Line]]:
    """The same tracks with only the start of their last piece, or of the one before it, for the pair to go on from there."""
    found = []
    for ends in ((n, p), (n[:-1], p[:-1])):
        if min(map(len, ends)) < 2:
            break
        heading, other = (_heading(*path[-2:]) for path in ends)
        if _dot(heading, other) < 1 - 1e-4:
            break
        # Where both have started it, in steps that keep what follows on the grid of the search.
        step = GRID / max(map(abs, heading))
        end = ends[0][-1] if ends[0] is n else min((path[-1] for path in ends), key=lambda at: _dot(at, heading))
        start = max(_dot(path[-2], heading) for path in ends) + pitch / 2
        back = int((_dot(end, heading) - start) / step) * step
        if back > 0 or ends[0] is not n:
            at = _dot(end, heading) - max(back, 0)
            found.append(tuple([*path[:-1], _along(path[-2], heading, at - _dot(path[-2], heading))] for path in ends))
    return found


def _is_along(a, b, heading, last) -> bool:
    """Whether a piece goes that way, until about there."""
    return dist(a, b) > TINY and _dot(_heading(a, b), heading) > 1 - 1e-4 and abs(_dot(_minus(b, last), heading)) < dist(a, b) + 1


def _length(path: Line) -> float:
    return sum(dist(a, b) for a, b in zip(path, path[1:]))


def _runs(n: Line, p: Line, pitch: float) -> list[list[dict]]:
    """The parts where they go together, from one piece at the right distance to another. The keys 0 and 1 are the numbers of the pieces of N and P."""
    runs: list[list[dict]] = []
    for i, j in product(range(len(n) - 1), range(len(p) - 1)):
        a, b, c, d = n[i], n[i + 1], p[j], p[j + 1]
        u, v = _heading(a, b), _heading(c, d)
        if _dot(u, v) <= 0 or abs(_cross(u, v)) > 0.01:
            continue
        # To the left of N.
        apart = _dot(_minus(((c[0] + d[0]) / 2, (c[1] + d[1]) / 2), a), (u[1], -u[0]))
        low, high = max(0, _dot(_minus(c, a), u)), min(dist(a, b), _dot(_minus(d, a), u))
        is_right = abs(abs(apart) - pitch) < SAME_MM
        if high - low < SEEN_MM or not (is_right or pitch < abs(apart) < WIDEST * pitch):
            continue
        start, end = ((a[0] + u[0] * at + u[1] * apart / 2, a[1] + u[1] * at - u[0] * apart / 2) for at in (low, high))
        piece = {0: i, 1: j, "apart": apart, "heading": u, "from": start, "to": end, "is_right": is_right}
        last = runs[-1][-1] if runs else None
        if last and j < last[1]:
            continue
        if last and last["apart"] * apart > 0 and dist(last["to"], start) < BREAK * pitch:
            runs[-1].append(piece)
        else:
            runs.append([piece])
    trimmed = []
    for run in runs:
        right = [at for at, piece in enumerate(run) if piece["is_right"]]
        if right:
            trimmed.append(run[right[0]:right[-1] + 1])
    return trimmed


def _middle(run: list[dict]) -> Line:
    line = [run[0]["from"]]
    for one, other in zip(run, run[1:]):
        turn = _cross(one["heading"], other["heading"])
        if abs(turn) > 1e-3:
            at = _along(one["from"], one["heading"], _cross(_minus(other["from"], one["from"]), other["heading"]) / turn)
            if _dot(_minus(at, one["from"]), one["heading"]) > 0 and _dot(_minus(other["to"], at), other["heading"]) > 0:
                line.append(at)
                continue
        ways = [_joined([one["from"], *leg, other["to"]]) for leg in _legs(one["to"], other["from"])]
        # Without any, one starts right where the other ends.
        line += max(ways, key=_sharpest)[1:-1] if ways else [one["to"]]
    return _joined([*line, run[-1]["to"]])


def _tidied(line: Line, near: float) -> Line:
    """With fewer corners, if it goes almost where it went. Its ends keep their headings: what goes on from them stays."""
    is_better = True
    while is_better:
        is_better = False
        for i, j in sorted(combinations(range(len(line)), 2), key=lambda ends: ends[0] - ends[1]):
            if j - i < 2:
                break
            old = LineString(line[i:j + 1])
            for leg in _legs(line[i], line[j]):
                whole = _joined([*line[:i], *leg, *line[j + 1:]])
                if (len(whole) < len(line) and old.hausdorff_distance(LineString(leg)) <= near and _sharpest(whole) > min(0.7, _sharpest(line)) - TINY
                        and _dot(_heading(*whole[:2]), _heading(*line[:2])) > 1 - TINY and _dot(_heading(*whole[-2:]), _heading(*line[-2:])) > 1 - TINY
                        and all(LineString(leg).distance(Point(at)) <= near for at in line[i:j + 1])):
                    line, is_better = whole, True
                    break
            if is_better:
                break
    return line


def _legs(a, b) -> list[Line]:
    """From one point to another with a straight and a diagonal piece, in both orders."""
    if dist(a, b) < TINY:
        return []
    dx, dy = _minus(b, a)
    short = min(abs(dx), abs(dy))
    diagonal = (short if dx > 0 else -short), (short if dy > 0 else -short)
    return [_joined([a, (b[0] - diagonal[0], b[1] - diagonal[1]), b]), _joined([a, (a[0] + diagonal[0], a[1] + diagonal[1]), b])]


def _beside(line: Line, away: float) -> Line:
    return _points(parallel_path(np.array(line), away))


def _joined(points: Line) -> Line:
    return _points(joined_path(points, 1e-5))


def _points(line: np.ndarray) -> Line:
    return list(map(tuple, line.tolist()))


def _goes_on(track: Line, line: Line) -> bool:
    """A piece that is too short for its turns goes backwards in the inner track."""
    return all(_dot(_minus(b, a), _heading(c, d)) > -TINY for a, b, c, d in zip(track, track[1:], line, line[1:]))


def _is_straight(path: Line) -> bool:
    """Whether every piece goes in steps of 45 degrees, and none turns back."""
    steps = [_minus(b, a) for a, b in zip(path, path[1:])]
    return all(min(abs(x), abs(y), abs(abs(x) - abs(y))) < 1e-4 for x, y in steps) and _sharpest(path) > -0.01


def _sharpest(line: Line) -> float:
    """The cosine of its sharpest turn."""
    headings = [_heading(a, b) for a, b in zip(line, line[1:])]
    return min((_dot(u, v) for u, v in zip(headings, headings[1:])), default=1)


def _heading(a, b) -> tuple[float, float]:
    size = dist(a, b)
    return ((b[0] - a[0]) / size, (b[1] - a[1]) / size) if size else (0.0, 0.0)


def _along(a, heading, far: float) -> tuple[float, float]:
    return a[0] + heading[0] * far, a[1] + heading[1] * far


def _minus(a, b) -> tuple[float, float]:
    return a[0] - b[0], a[1] - b[1]


def _dot(a, b) -> float:
    return a[0] * b[0] + a[1] * b[1]


def _cross(a, b) -> float:
    return a[0] * b[1] - a[1] * b[0]
