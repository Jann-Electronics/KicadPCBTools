"""Geometry of differential pairs, in nm: which segments go together and how to change their gap."""
import math
from collections import defaultdict
from dataclasses import dataclass, field

from pcb.geometry import XY, arc_sweep, circle_through

# Sine of the angle below which two segments are taken as parallel.
PARALLEL = 1e-3
# KiCad rounds the ends to 1 nm: the centre of an arc shifts, more the shorter it is.
CENTRES_NM = 10_000
SAME_DISTANCE_NM = 2_000
SAME_POINT_NM = 2_000
# Part of a segment that has to run next to its partner.
COVERED = 0.5
STILL_NM = 500
# A bend that shifts more than this, in times the offset, is almost straight.
FAR = 4

COMPLEMENTS = {"P": "N", "N": "P", "+": "-", "-": "+"}


def complement(net: str) -> str | None:
    """The other net of the pair, with the same rule as KiCad: USB_P and USB_N, or D+1 and D-1."""
    for at in range(len(net) - 1, 0, -1):
        if net[at] in COMPLEMENTS:
            return net[:at] + COMPLEMENTS[net[at]] + net[at + 1:]
        if not (net[at].isdecimal() or net[at] == "_"):
            return None
    return None


@dataclass
class Path:
    """A routed segment; with 'mid' it is an arc."""
    net: str
    start: XY
    end: XY
    width: int
    mid: XY | None = None
    circle: tuple[float, float, float] | None = field(init=False)

    def __post_init__(self):
        self.circle = circle_through(self.start, self.mid, self.end) if self.mid else None

    @property
    def length(self) -> float:
        if self.circle:
            cx, cy, radius = self.circle
            return radius * abs(arc_sweep(cx, cy, self.start, self.mid, self.end)[1])
        return math.dist(self.start, self.end)

    @property
    def direction(self) -> tuple[float, float]:
        length = math.dist(self.start, self.end)
        return (self.end[0] - self.start[0]) / length, (self.end[1] - self.start[1]) / length


@dataclass
class Coupling:
    """'distance' is centre to centre. 'side' says where the partner is: 1 to the left, or outside the arc."""
    distance: float
    side: int
    partners: list[int]


def couple(paths: list[Path], max_gap, alone=frozenset()) -> dict[int, Coupling]:
    """Segments of a layer that run next to those of the other net of the pair, without those in 'alone'. 'max_gap' takes the width."""
    nets = defaultdict(list)
    for index, path in enumerate(paths):
        if path.start != path.end and index not in alone:
            nets[path.net].append(index)
    edges = defaultdict(dict)
    for net, own in nets.items():
        for a in own:
            for b in nets.get(complement(net), []):
                found = _beside(paths[a], paths[b])
                if found and abs(found[0]) - (paths[a].width + paths[b].width) / 2 <= max_gap(min(paths[a].width, paths[b].width)):
                    edges[a][b] = found
    while True:
        best = {a: _nearest(found) for a, found in edges.items() if found}
        dropped = []
        for a, group in best.items():
            covered = _union([edges[a][b][1] for b in group])
            if covered < COVERED:
                dropped += [(a, b) for b in group]
            else:
                # Each one has to be the closest partner of the other.
                dropped += [(a, b) for b in group if a not in best.get(b, ())]
        if not dropped:
            break
        for a, b in dropped:
            edges[a].pop(b, None)
            edges[b].pop(a, None)
    couplings = {}
    for a, group in best.items():
        offset = edges[a][group[0]][0]
        couplings[a] = Coupling(abs(offset), 1 if offset > 0 else -1, group)
    return couplings


def _beside(a: Path, b: Path) -> tuple[float, tuple[float, float]] | None:
    """Signed distance to b, and which part of a (from 0 to 1) has b next to it."""
    if bool(a.circle) != bool(b.circle):
        return None
    if a.circle:
        (ax, ay, a_radius), (bx, by, b_radius) = a.circle, b.circle
        if math.dist((ax, ay), (bx, by)) > CENTRES_NM or a_radius == b_radius:
            return None
        start, sweep = arc_sweep(ax, ay, a.start, a.mid, a.end)
        other, other_sweep = arc_sweep(bx, by, b.start, b.mid, b.end)
        middle = (other + other_sweep / 2 - start - sweep / 2 + math.pi) % math.tau - math.pi
        at = 0.5 + middle / sweep
        half = abs(other_sweep / sweep) / 2
        offset = b_radius - a_radius
    else:
        (ux, uy), (vx, vy) = a.direction, b.direction
        if abs(ux * vy - uy * vx) > PARALLEL:
            return None
        ends = [((x - a.start[0]) * ux + (y - a.start[1]) * uy) / a.length for x, y in (b.start, b.end)]
        at, half = sum(ends) / 2, abs(ends[1] - ends[0]) / 2
        mx, my = (b.start[0] + b.end[0]) / 2 - a.start[0], (b.start[1] + b.end[1]) / 2 - a.start[1]
        offset = ux * my - uy * mx
    covered = max(0.0, at - half), min(1.0, at + half)
    return (offset, covered) if covered[0] < covered[1] and offset else None


def _nearest(found: dict) -> list[int]:
    """Those of the closest partner. There are several if the other track is split into segments."""
    closest = min(found.values(), key=lambda f: abs(f[0]))[0]
    return [b for b, (offset, _covered) in found.items() if abs(offset - closest) <= SAME_DISTANCE_NM]


def _union(spans: list[tuple[float, float]]) -> float:
    total, reached = 0.0, 0.0
    for start, end in sorted(spans):
        total += max(0.0, end - max(start, reached))
        reached = max(reached, end)
    return total


@dataclass
class Moves:
    """New points of each segment that changes, short segments that join the shifted ones, and those that did not fit."""
    points: dict[int, tuple[XY, XY | None, XY]]
    joints: list[tuple[int, XY, XY]]
    stuck: set[int]


def spread(paths: list[Path], couplings: dict[int, Coupling], centres: dict[int, float], fixed: set[tuple[str, XY]],
           widths: dict[int, int]) -> Moves:
    """Brings each pair to the centre distance in 'centres', moving both tracks the same.

    'fixed' are the points of a net that do not move, such as pads and vias. 'widths' are the new ones.
    """
    shifts, stuck = {}, set()
    for a, centre in centres.items():
        coupling = couplings[a]
        if not all(b in centres for b in coupling.partners):
            stuck.add(a)
        elif abs(centre - coupling.distance) / 2 >= STILL_NM:
            shifts[a] = -coupling.side * (centre - coupling.distance) / 2
    anchors = defaultdict(set)
    for net, point in fixed:
        anchors[net].add(point)
    for path in paths:
        anchors[path.net].update((path.start, path.end))
    failed = {a for a, shift in shifts.items()
              if _drops_any(paths[a], shift, widths.get(a, paths[a].width), anchors[paths[a].net])}
    while True:
        # If one does not fit, its partner does not move either.
        while failed:
            a = failed.pop()
            if shifts.pop(a, None) is not None:
                stuck.add(a)
                failed.update(couplings[a].partners)
        points, joints, failed = _join(paths, shifts, fixed)
        if not failed:
            return Moves(points, joints, stuck)


def _drops_any(path: Path, shift: float, width: int, anchors: set[XY]) -> bool:
    """Whether a via or a branch that touches the middle of the segment would be left off it. The ends get a joint."""
    for point in anchors:
        if min(math.dist(point, path.start), math.dist(point, path.end)) <= path.width:
            continue
        beside = _beside_point(path, point)
        if beside is not None and abs(beside) <= path.width / 2 and abs(beside - shift) > width / 2:
            return True
    return False


def _beside_point(path: Path, point: XY) -> float | None:
    """How far a point is from the segment, with the sign of the shifts, or None if it is past its ends."""
    if path.circle:
        cx, cy, radius = path.circle
        start, sweep = arc_sweep(cx, cy, path.start, path.mid, path.end)
        turned = math.atan2(point[1] - cy, point[0] - cx) - start
        if (turned if sweep > 0 else -turned) % math.tau > abs(sweep):
            return None
        return math.dist(point, (cx, cy)) - radius
    ux, uy = path.direction
    dx, dy = point[0] - path.start[0], point[1] - path.start[1]
    return ux * dy - uy * dx if 0 <= ux * dx + uy * dy <= path.length else None


def _join(paths: list[Path], shifts: dict[int, float], fixed) -> tuple[dict, list, set[int]]:
    nodes = defaultdict(list)
    for index, path in enumerate(paths):
        nodes[path.net, path.start].append((index, 0))
        nodes[path.net, path.end].append((index, 1))
    ends, joints, failed = {}, [], set()

    def leave(index: int, end: int, point: XY) -> None:
        """The end stays where it is and the segment leaves it at 45 degrees."""
        path, shift = paths[index], shifts[index]
        if path.circle:
            failed.add(index)
            return
        ux, uy = path.direction
        inward = -abs(shift) if end else abs(shift)
        ends[index, end] = _rounded(point[0] - uy * shift + ux * inward, point[1] + ux * shift + uy * inward)
        joints.append((index, point, ends[index, end]))

    for (net, point), here in nodes.items():
        moving = [(index, end) for index, end in here if index in shifts]
        if not moving:
            continue
        if len(here) != 2 or (net, point) in fixed or here[0][0] == here[1][0]:
            for index, end in moving:
                leave(index, end, point)
            continue
        (a, a_end), (b, b_end) = here
        corner = _corner(paths[a], shifts.get(a, 0), paths[b], shifts.get(b, 0), point)
        if corner:
            ends[a, a_end] = ends[b, b_end] = corner
        elif len(moving) == 1:
            leave(*moving[0], point)
        else:
            failed.update((a, b))

    points = {}
    for index in {index for index, _end in ends}:
        path = paths[index]
        start, end = ends.get((index, 0), path.start), ends.get((index, 1), path.end)
        mid = path.mid
        if path.circle and index in shifts:
            cx, cy, radius = path.circle
            if radius + shifts[index] <= path.width / 2:
                failed.add(index)
                continue
            mid = _radial(path, path.mid, shifts[index])
        elif not path.circle:
            ux, uy = path.direction
            if (end[0] - start[0]) * ux + (end[1] - start[1]) * uy < SAME_POINT_NM:
                failed.update(i for at in (path.start, path.end) for i, _end in nodes[path.net, at] if i in shifts)
                continue
        points[index] = start, mid, end
    return points, joints, failed


def _corner(a: Path, a_shift: float, b: Path, b_shift: float, point: XY) -> XY | None:
    """Where two shifted segments meet again, or None if they must be joined with another one."""
    if a.circle or b.circle:
        if not (a_shift and b_shift):
            return None
        moved = [_radial(p, point, s) if p.circle else _aside(p, point, s) for p, s in ((a, a_shift), (b, b_shift))]
        return moved[0 if a.circle else 1] if math.dist(*moved) <= SAME_POINT_NM else None
    (ux, uy), (vx, vy) = a.direction, b.direction
    p, q = _aside(a, point, a_shift), _aside(b, point, b_shift)
    cross = ux * vy - uy * vx
    if math.dist(p, q) <= SAME_POINT_NM and abs(cross) <= PARALLEL:
        return _rounded(*p)
    if abs(cross) <= PARALLEL:
        return None
    along = ((q[0] - p[0]) * vy - (q[1] - p[1]) * vx) / cross
    corner = p[0] + ux * along, p[1] + uy * along
    return _rounded(*corner) if math.dist(corner, point) <= FAR * max(abs(a_shift), abs(b_shift)) else None


def _aside(path: Path, point: XY, shift: float) -> tuple[float, float]:
    ux, uy = path.direction
    return point[0] - uy * shift, point[1] + ux * shift


def _radial(path: Path, point: XY, shift: float) -> XY:
    cx, cy, radius = path.circle
    scale = (radius + shift) / radius
    return _rounded(cx + (point[0] - cx) * scale, cy + (point[1] - cy) * scale)


def _rounded(x: float, y: float) -> XY:
    return round(x), round(y)
