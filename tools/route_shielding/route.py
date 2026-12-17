"""Routes as chains of track pieces, and the points that shield them. Pure geometry in nm."""
import math
from typing import Iterator

from pcb.geometry import XY, arc_sweep, circle_through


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
    """Yield via centers every pitch_nm along a whole route.

    gap_nm is the distance from the edge of the track to the via center, so the
    width of each piece is taken into account.
    """
    if pitch_nm <= 0:
        return
    base = 0.0
    next_s = 0.0
    for piece in chain:
        while next_s <= base + piece.length:
            point = piece.offset_point(next_s - base, piece.half_width_nm + gap_nm, left)
            if point is not None:
                yield int(round(point[0])), int(round(point[1]))
            next_s += pitch_nm
        base += piece.length
