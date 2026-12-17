"""Plain geometry in nm. Nothing here talks to KiCad, so it runs on any Python."""
import math

import shapely
from shapely.geometry import LineString, Point, Polygon
from shapely.geometry.base import BaseGeometry


MM_TO_NM = 1_000_000
# Largest distance between a curve and the chords that replace it.
MAX_CHORD_ERROR_NM = 5_000

XY = tuple[int, int]


def mm_to_nm(mm: float) -> int:
    return int(round(mm * MM_TO_NM))


def nm_to_mm(nm: float) -> float:
    return nm / MM_TO_NM


def dist_point_segment(px: int, py: int, ax: int, ay: int, bx: int, by: int) -> float:
    dx = bx - ax
    dy = by - ay
    len_sq = dx * dx + dy * dy
    t_num = (px - ax) * dx + (py - ay) * dy
    if len_sq == 0 or t_num <= 0:
        return math.hypot(px - ax, py - ay)
    if t_num >= len_sq:
        return math.hypot(px - bx, py - by)
    # Perpendicular distance to the line through a and b.
    return abs((px - ax) * dy - (py - ay) * dx) / math.sqrt(len_sq)


def circle_through(s: XY, m: XY, e: XY) -> tuple[float, float, float] | None:
    """Centre and radius of the circle through three points, or None if collinear."""
    bx, by = m[0] - s[0], m[1] - s[1]
    cx, cy = e[0] - s[0], e[1] - s[1]
    det = 2 * (bx * cy - by * cx)
    if det == 0:
        return None
    b_sq = bx * bx + by * by
    c_sq = cx * cx + cy * cy
    center_x = s[0] + (cy * b_sq - by * c_sq) / det
    center_y = s[1] + (bx * c_sq - cx * b_sq) / det
    return center_x, center_y, math.hypot(s[0] - center_x, s[1] - center_y)


def arc_sweep(cx: float, cy: float, s: XY, m: XY, e: XY) -> tuple[float, float]:
    """Start angle and signed sweep of the arc s -> m -> e around (cx, cy)."""
    a_s = math.atan2(s[1] - cy, s[0] - cx)
    a_m = math.atan2(m[1] - cy, m[0] - cx)
    a_e = math.atan2(e[1] - cy, e[0] - cx)
    tau = 2 * math.pi
    ccw = (a_e - a_s) % tau
    return a_s, (ccw if (a_m - a_s) % tau <= ccw else ccw - tau)


def dist_point_arc(px: int, py: int, sx: int, sy: int, mx: int, my: int, ex: int, ey: int) -> float:
    """Distance from p to the circular arc that goes from s through m to e."""
    circle = circle_through((sx, sy), (mx, my), (ex, ey))
    if circle is None:
        return dist_point_segment(px, py, sx, sy, ex, ey)
    center_x, center_y, radius = circle
    a_s, sweep = arc_sweep(center_x, center_y, (sx, sy), (mx, my), (ex, ey))
    tau = 2 * math.pi
    a_p = math.atan2(py - center_y, px - center_x)
    delta = (a_p - a_s) % tau if sweep >= 0 else (a_s - a_p) % tau
    if delta <= abs(sweep):
        return abs(math.hypot(px - center_x, py - center_y) - radius)
    return min(math.hypot(px - sx, py - sy), math.hypot(px - ex, py - ey))


def _segments_for(radius: float, sweep: float, max_error: float) -> int:
    if radius <= max_error:
        return max(1, math.ceil(sweep / (math.pi / 2)))
    step = 2 * math.acos(1 - max_error / radius)
    return max(1, math.ceil(sweep / step))


def flatten_arc(s: XY, m: XY, e: XY, max_error: float = MAX_CHORD_ERROR_NM) -> list[XY]:
    """Points from s to e along the arc through m, both ends included.

    The chords stay within max_error of the curve.
    """
    circle = circle_through(s, m, e)
    if circle is None:
        return [s, e]
    cx, cy, r = circle
    a_s, sweep = arc_sweep(cx, cy, s, m, e)
    n = _segments_for(r, abs(sweep), max_error)
    points = [s]
    for i in range(1, n):
        a = a_s + sweep * i / n
        points.append((int(round(cx + r * math.cos(a))), int(round(cy + r * math.sin(a)))))
    points.append(e)
    return points


def circle_points(cx: float, cy: float, r: float, max_error: float = MAX_CHORD_ERROR_NM) -> list[XY]:
    n = max(8, _segments_for(r, 2 * math.pi, max_error))
    return [
        (int(round(cx + r * math.cos(2 * math.pi * i / n))), int(round(cy + r * math.sin(2 * math.pi * i / n))))
        for i in range(n)
    ]


def cubic_bezier_points(p0: XY, p1: XY, p2: XY, p3: XY, segments: int = 32) -> list[XY]:
    out = []
    for i in range(segments + 1):
        t = i / segments
        u = 1 - t
        out.append((
            int(round(u ** 3 * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t ** 3 * p3[0])),
            int(round(u ** 3 * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t ** 3 * p3[1])),
        ))
    return out


def make_polygon(outline: list[XY], holes: list[list[XY]] = ()) -> BaseGeometry:
    """A valid area from KiCad rings.

    Polygons can come fractured: holes joined to the outline by zero-width cuts,
    which makes the raw polygon invalid. make_valid rebuilds the real holes.
    """
    rings = [r for r in holes if len(r) >= 3]
    if len(outline) < 3:
        return Polygon()
    poly = Polygon(outline, rings)
    if poly.is_valid:
        return poly
    return areas_only(shapely.make_valid(poly))


def areas_only(geometry: BaseGeometry) -> BaseGeometry:
    """Drops the lines and points that make_valid leaves where a zero-width cut was."""
    if geometry.geom_type in ("Polygon", "MultiPolygon"):
        return geometry
    parts = [g for g in shapely.get_parts(geometry) if g.geom_type in ("Polygon", "MultiPolygon")]
    return shapely.union_all(parts) if parts else Polygon()


def thick_path(points: list[XY], width: int) -> BaseGeometry:
    """Copper of a stroked path: the centre line grown by half the width."""
    if len(points) == 1:
        return Point(points[0]).buffer(max(width / 2, 1))
    line = LineString(points)
    return line.buffer(width / 2) if width > 0 else line


def board_area(edges: list[BaseGeometry]) -> BaseGeometry | None:
    """Area inside Edge.Cuts, cutouts removed; None if the lines are not closed.

    Each closed ring toggles inside and outside (even-odd), as KiCad does with an
    outline and its cutouts. Open lines mean there is no outline to trust, like
    KiCad's GetBoardPolygonOutlines failing; then only the edge clearance applies.
    """
    if not edges:
        return None
    noded = shapely.union_all(edges)
    faces, cuts, dangles, invalid = shapely.polygonize_full([noded])
    if not (cuts.is_empty and dangles.is_empty and invalid.is_empty):
        return None
    area = Polygon()
    for face in shapely.get_parts(faces):
        area = area.symmetric_difference(Polygon(face.exterior))
    area = areas_only(area)
    return None if area.is_empty else area
