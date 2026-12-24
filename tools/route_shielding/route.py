"""Routes as chains of track pieces, and the points that shield them. Pure geometry in nm."""
import math
from typing import Callable, Iterator

from pcb.geometry import XY, arc_sweep, circle_through

# In radians. Less than this is the rounding between an arc and its tangent.
MIN_TURN = 0.01
# A track that turns back on itself would cut the whole wall.
MAX_CUT = math.radians(170)
ROUNDING_NM = 2


class PathPiece:
    """A straight or arc track piece, walked from start to end.

    Normals follow KiCad's board coordinates, where Y grows downwards: when
    travelling towards +X, "left" is towards -Y (up on the screen).
    """

    def __init__(self, start: XY, end: XY, half_width_nm: int, mid: XY | None = None):
        self.start = start
        self.end = end
        self.mid = mid
        self.half_width_nm = half_width_nm
        circle = circle_through(start, mid, end) if mid is not None else None
        self._center = circle[:2] if circle is not None else None
        if circle is not None:
            self._radius = circle[2]
            self._a0, self._sweep = arc_sweep(circle[0], circle[1], start, mid, end)
            self.length = self._radius * abs(self._sweep)
        else:
            self.length = math.hypot(end[0] - start[0], end[1] - start[1])

    def reversed(self) -> "PathPiece":
        return PathPiece(self.end, self.start, self.half_width_nm, self.mid)

    def offset_point(self, s: float, offset_nm: int, left: bool) -> tuple[float, float] | None:
        """Point at distance s along the piece, offset to one side.

        Returns None when the offset would cross the center of an arc.
        """
        if self._center is not None:
            sign = 1.0 if self._sweep >= 0 else -1.0
            theta = self._a0 + sign * s / self._radius
            cos_t, sin_t = math.cos(theta), math.sin(theta)
            x = self._center[0] + self._radius * cos_t
            y = self._center[1] + self._radius * sin_t
            tx, ty = -sign * sin_t, sign * cos_t
            towards_center = left != (sign > 0)
            if towards_center and offset_nm >= self._radius:
                return None
        else:
            tx = (self.end[0] - self.start[0]) / self.length
            ty = (self.end[1] - self.start[1]) / self.length
            x = self.start[0] + tx * s
            y = self.start[1] + ty * s
        nx, ny = (ty, -tx) if left else (-ty, tx)
        return x + nx * offset_nm, y + ny * offset_nm

    def wall_factor(self, offset_nm: int, left: bool) -> float:
        """Length of a wall at this offset, per unit of length of the piece. 0 if it would cross the center of an arc."""
        if self._center is None:
            return 1.0
        towards_center = left != (self._sweep > 0)
        return max(0.0, 1 + (-offset_nm if towards_center else offset_nm) / self._radius)

    def normal(self, s: float, left: bool) -> tuple[float, float]:
        """Unit vector towards one side at distance s."""
        ax, ay = self.offset_point(s, 0, left)
        bx, by = self.offset_point(s, 1, left)
        return bx - ax, by - ay


def build_chains(pieces: list[PathPiece]) -> list[list[PathPiece]]:
    """Join pieces that share endpoints into consistently oriented routes.

    A route stops at branches (nodes with more than two pieces). Each route is
    oriented so that most of its length keeps the direction stored in the board.
    """
    pieces = [p for p in pieces if p.length > 0]
    nodes: dict[tuple, list[int]] = {}
    for i, piece in enumerate(pieces):
        nodes.setdefault(piece.start, []).append(i)
        nodes.setdefault(piece.end, []).append(i)

    visited: set[int] = set()
    chains: list[list[PathPiece]] = []

    def walk(first: int, from_node: tuple) -> None:
        chain: list[tuple[PathPiece, bool]] = []
        current, node = first, from_node
        while True:
            visited.add(current)
            piece = pieces[current]
            kept = piece.start == node
            chain.append((piece if kept else piece.reversed(), kept))
            node = piece.end if kept else piece.start
            neighbours = nodes[node]
            if len(neighbours) != 2:
                break
            following = neighbours[0] if neighbours[1] == current else neighbours[1]
            if following in visited:
                break
            current = following
        kept_length = sum(p.length for p, kept in chain if kept)
        total_length = sum(p.length for p, _ in chain)
        if kept_length * 2 < total_length:
            chains.append([p.reversed() for p, _ in reversed(chain)])
        else:
            chains.append([p for p, _ in chain])

    for node, members in nodes.items():
        if len(members) == 2:
            continue
        for i in members:
            if i not in visited:
                walk(i, node)
    # Whatever is left forms closed loops.
    for i, piece in enumerate(pieces):
        if i not in visited:
            walk(i, piece.start)
    return chains


def iter_shielding_points(chain: list[PathPiece], pitch_nm: int, gap_nm: int, left: bool) -> Iterator[XY]:
    """Yield via centers along the wall of a whole route, pitch_nm apart in a straight line.

    gap_nm is the distance from the edge of the track to the via center, so the
    width of each piece is taken into account. The wall turns around the outside of
    the corners, and on the inside it is cut where both sides of it cross.
    """
    if pitch_nm <= 0:
        return
    last = None
    missing = 0.0  # Length left to walk when the previous stretch ended.
    for length, at in _wall(chain, gap_nm, left):
        s = missing
        while s <= length:
            point = at(s)
            short = pitch_nm - math.dist(point, last) if last is not None else 0.0
            if short > ROUNDING_NM:
                s += max(short, pitch_nm / 1000)
                continue
            last = (int(round(point[0])), int(round(point[1])))
            yield last
            s += pitch_nm
        missing = s - length


def _wall(chain: list[PathPiece], gap_nm: int, left: bool) -> list[tuple[float, Callable[[float], tuple[float, float]]]]:
    """The stretches of the wall: the length of each one and its point at a distance."""
    closed = len(chain) > 1 and chain[-1].end == chain[0].start
    turns = [_turn(a, b, left) for a, b in zip(chain, chain[1:])]
    after = turns + [_turn(chain[-1], chain[0], left) if closed else 0.0]
    before = after[-1:] + turns
    wall = []
    for i, piece in enumerate(chain):
        offset = piece.half_width_nm + gap_nm
        factor = piece.wall_factor(offset, left)
        # An inner turn is negative: both walls cross before the corner.
        start, end = (offset * math.tan(min(-turn, MAX_CUT) / 2) if turn < 0 else 0.0 for turn in (before[i], after[i]))
        length = piece.length * factor - start - end
        if factor and length >= 0:
            wall.append((length, lambda s, piece=piece, offset=offset, factor=factor, start=start:
                         piece.offset_point(min((start + s) / factor, piece.length), offset, left)))
        if after[i] > 0:
            following = chain[(i + 1) % len(chain)]
            wall.append(_round_corner(piece, max(offset, following.half_width_nm + gap_nm), after[i], left))
    return wall


def _round_corner(piece: PathPiece, offset: float, turn: float, left: bool):
    nx, ny = piece.normal(piece.length, left)
    # With Y down, a positive angle turns right, which is the way the left wall goes around.
    sign = 1 if left else -1

    def at(s: float) -> tuple[float, float]:
        cos_a, sin_a = math.cos(s / offset), sign * math.sin(s / offset)
        return piece.end[0] + offset * (nx * cos_a - ny * sin_a), piece.end[1] + offset * (nx * sin_a + ny * cos_a)

    return turn * offset, at


def _turn(piece: PathPiece, following: PathPiece, left: bool) -> float:
    """Angle between two pieces: positive if this side is the outer one, negative if it is the inner one."""
    ax, ay = piece.normal(piece.length, left)
    bx, by = following.normal(0, left)
    turn = math.atan2(ax * by - ay * bx, ax * bx + ay * by)
    if abs(turn) < MIN_TURN:
        return 0.0
    return turn if left else -turn
