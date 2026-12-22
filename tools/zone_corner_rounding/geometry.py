import math
from typing import Callable, Tuple

from shapely import STRtree
from shapely.geometry import LineString, Polygon

from pcb.geometry import MM_TO_NM

# An arc that just fits must not be rejected because of floating point rounding.
EDGE_FIT_TOLERANCE_NM = 1.0

DEFAULT_MAX_ERROR_NM = 1_000
# Outside this range the corner does not take an arc: a spike or almost a straight line.
MIN_CORNER_ANGLE = math.radians(1.0)
MAX_CORNER_ANGLE = math.radians(179.0)
MIN_SEGMENTS = 2
MAX_SEGMENTS = 64
# Keeps every generated arc below MAX_FILLET_TURN, so that
# collapse_fillets() can always recognize it.
MAX_SEGMENT_TURN = math.radians(60.0)

# Tolerances of collapse_fillets(): each coordinate comes rounded to 1 nm.
CHORD_LENGTH_TOLERANCE_NM = 4.0
COINCIDENT_POINT_NM = 3.0
MIN_TURN_TOLERANCE = math.radians(0.02)
TURN_NOISE_NM = 6.0
MIN_FILLET_TURN = 1e-4
# k >= 2 chords and a sweep < 179 degrees imply a turn < 89.5 degrees. Excluding
# exactly 90 degrees avoids mistaking orthogonal/45 grid geometry for an arc.
MAX_FILLET_TURN = math.radians(89.0)
MAX_FILLET_SWEEP = math.radians(179.0)


def tangent_distance(prev_xy: Tuple[float, float],
                     vert_xy: Tuple[float, float],
                     next_xy: Tuple[float, float],
                     radius_nm: float) -> float:
    """Distance from the vertex to the tangent points of the arc.

    d = R / tan(θ/2). Returns 0 for the corners that round_corner() rejects
    for their angle: since they will have no arc, they take nothing from their edges.
    """
    vx, vy = vert_xy
    dpx, dpy = prev_xy[0] - vx, prev_xy[1] - vy
    dnx, dny = next_xy[0] - vx, next_xy[1] - vy
    lp = math.hypot(dpx, dpy)
    ln = math.hypot(dnx, dny)
    if lp == 0 or ln == 0:
        return 0.0
    u1x, u1y = dpx / lp, dpy / lp
    u2x, u2y = dnx / ln, dny / ln
    cos_theta = max(-1.0, min(1.0, u1x * u2x + u1y * u2y))
    theta = math.acos(cos_theta)
    if theta < MIN_CORNER_ANGLE or theta > MAX_CORNER_ANGLE:
        return 0.0
    return radius_nm / math.tan(theta / 2.0)


def fit_tangent_scales(points: list, tangents: dict) -> dict:
    """Factor to scale each arc that does not fit on its edges.

    tangents is {corner index: tangent distance}. Corners that already
    fit do not appear in the result. It solves the most restrictive edge first
    and fixes those corners: so what one gives up stays free for its other neighbour and
    none is reduced more than needed.
    """
    n = len(points)
    edges = [(i, (i + 1) % n, math.dist(points[i], points[(i + 1) % n])) for i in range(n)]
    scales: dict = {}
    while True:
        tightest = None
        for i, j, length in edges:
            corners = [c for c in (i, j) if c in tangents]
            free = [c for c in corners if c not in scales]
            used = sum(tangents[c] * scales[c] for c in corners if c in scales)
            wanted = sum(tangents[c] for c in free)
            if not free or used + wanted <= length + EDGE_FIT_TOLERANCE_NM:
                continue
            ratio = max(0.0, (length - used) / wanted)
            if tightest is None or ratio < tightest[0]:
                tightest = (ratio, free)
        if tightest is None:
            return scales
        for corner in tightest[1]:
            scales[corner] = tightest[0]


class Surroundings:
    """The sides of an outline and its holes, to know if an arc would cut through them."""

    # An arc that ends where another side starts only touches it.
    _TOUCH_NM = 10

    def __init__(self, outline: list, holes: list):
        self._count = len(outline)
        self._points = outline
        self._tree = STRtree([LineString([ring[i - 1], ring[i]]) for ring in (outline, *holes) for i in range(len(ring))])

    def blocks(self, corner: int, arc: list) -> bool:
        """Whether something is between the corner and its arc."""
        cut = Polygon([self._points[corner], *arc]).buffer(-self._TOUCH_NM)
        if cut.is_empty:
            return False
        # Side i goes from point i - 1 to point i.
        own = {corner, (corner + 1) % self._count}
        return any(int(side) not in own for side in self._tree.query(cut, predicate="intersects"))


def largest_that_fits(limit: float, fits: Callable[[float], bool]) -> float:
    """The largest value up to limit that fits, knowing that limit does not and that smaller ones fit better."""
    low, high = 0.0, limit
    for _ in range(24):
        middle = (low + high) / 2
        low, high = (middle, high) if fits(middle) else (low, middle)
    return low


def signed_area(points: list) -> float:
    """Signed area of the closed polygon; the sign gives its orientation."""
    n = len(points)
    total = 0.0
    for i in range(n):
        x0, y0 = points[i]
        x1, y1 = points[(i + 1) % n]
        total += x0 * y1 - x1 * y0
    return total / 2.0


def _turn_angle(prev_xy, vert_xy, next_xy) -> float:
    """Signed turn when passing through vert_xy, in radians within (-pi, pi]."""
    ux, uy = vert_xy[0] - prev_xy[0], vert_xy[1] - prev_xy[1]
    vx, vy = next_xy[0] - vert_xy[0], next_xy[1] - vert_xy[1]
    return math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)


def interior_angle_deg(prev_xy: Tuple[float, float],
                       vert_xy: Tuple[float, float],
                       next_xy: Tuple[float, float],
                       orientation: float = 1.0) -> float:
    """Interior angle at the vertex, in degrees within (0, 360).

    orientation is the sign of signed_area() of the polygon: it is needed to
    tell a concave corner (more than 180 degrees) from a convex one.
    """
    if prev_xy == vert_xy or next_xy == vert_xy:
        return 180.0
    turn = _turn_angle(prev_xy, vert_xy, next_xy)
    if orientation < 0:
        turn = -turn
    return 180.0 - math.degrees(turn)


def segments_for_arc(radius_nm: float, sweep_rad: float, max_error_nm: float) -> int:
    """Smallest number of chords that approximates the arc within max_error_nm.

    The error of a chord that spans a turn phi is R * (1 - cos(phi / 2)).
    """
    if radius_nm <= 0 or sweep_rad <= 0:
        return MIN_SEGMENTS
    ratio = max_error_nm / radius_nm
    max_turn = MAX_SEGMENT_TURN
    if ratio < 1.0:
        max_turn = min(max_turn, 2.0 * math.acos(1.0 - ratio))
    return max(MIN_SEGMENTS, min(MAX_SEGMENTS, math.ceil(sweep_rad / max_turn)))


def round_corner(prev_xy: Tuple[float, float],
                 vert_xy: Tuple[float, float],
                 next_xy: Tuple[float, float],
                 radius_nm: float,
                 max_error_nm: float = DEFAULT_MAX_ERROR_NM,
                 segments: int | None = None) -> Tuple[list, str | None]:
    """Replaces a vertex with a polyline that approximates an arc.

    Returns (list_of_xy_points, error_msg_or_None).
    The points do NOT include prev or next, only the points of the arc.
    If it cannot be rounded (radius too large), returns ([], "reason").
    segments sets the number of chords; by default it comes from max_error_nm.

    Algorithm:
      1. u1 = unit vector from vert to prev, u2 = unit vector from vert to next.
      2. angle at the vertex: theta = angle between u1 and u2.
      3. distance from vert to the tangent points: d = R / tan(theta/2).
      4. If d > min(|vert to prev|, |vert to next|), the arc does not fit.
      5. T1 = vert + u1 * d, T2 = vert + u2 * d.
      6. The inner bisector points from vert toward the arc centre.
         Distance from vert to centre: c = R / sin(theta/2).
      7. Discretize the arc from T1 to T2 into N segments.
    """
    vx, vy = vert_xy
    px, py = prev_xy
    nx, ny = next_xy

    dpx, dpy = px - vx, py - vy
    dnx, dny = nx - vx, ny - vy

    lp = math.hypot(dpx, dpy)
    ln = math.hypot(dnx, dny)
    if lp == 0 or ln == 0:
        return [], "Zero-length edge"

    u1x, u1y = dpx / lp, dpy / lp
    u2x, u2y = dnx / ln, dny / ln

    cos_theta = max(-1.0, min(1.0, u1x * u2x + u1y * u2y))
    theta = math.acos(cos_theta)
    # theta is measured between the two edges seen from the vertex:
    # near 0 it is a spike, near 180 degrees it is almost a straight line.
    if theta < MIN_CORNER_ANGLE:
        return [], "Nearly reverse"
    if theta > MAX_CORNER_ANGLE:
        return [], "Nearly straight"

    half = theta / 2.0
    tan_half = math.tan(half)
    if tan_half == 0:
        return [], "Degenerate angle"
    d = radius_nm / tan_half
    if d > min(lp, ln) + EDGE_FIT_TOLERANCE_NM:
        max_radius_mm = (min(lp, ln) * tan_half) / MM_TO_NM
        return [], f"Too large (max ≈ {max_radius_mm:.2f} mm)"

    t1x = vx + u1x * d
    t1y = vy + u1y * d
    t2x = vx + u2x * d
    t2y = vy + u2y * d

    # Arc centre: inner bisector from vert.
    bx = u1x + u2x
    by = u1y + u2y
    bl = math.hypot(bx, by)
    if bl == 0:
        return [], "Cannot compute bisector"
    bx /= bl
    by /= bl
    c_dist = radius_nm / math.sin(half)
    cx = vx + bx * c_dist
    cy = vy + by * c_dist

    # Angles from the centre to T1 and T2.
    a1 = math.atan2(t1y - cy, t1x - cx)
    a2 = math.atan2(t2y - cy, t2x - cx)
    # Sweep: the "short" arc between a1 and a2.
    da = a2 - a1
    while da > math.pi:
        da -= 2 * math.pi
    while da < -math.pi:
        da += 2 * math.pi

    if segments is None:
        segments = segments_for_arc(radius_nm, abs(da), max_error_nm)
    segments = max(MIN_SEGMENTS, segments)
    pts = []
    for i in range(segments + 1):
        t = i / segments
        a = a1 + da * t
        x = cx + radius_nm * math.cos(a)
        y = cy + radius_nm * math.sin(a)
        pts.append((int(round(x)), int(round(y))))
    return pts, None


def flatten_arc(start: Tuple[int, int],
                mid: Tuple[int, int],
                end: Tuple[int, int],
                max_error_nm: float = DEFAULT_MAX_ERROR_NM) -> list:
    """Converts an arc defined by three points into equal chords, from start to end."""
    ax, ay = start
    bx, by = mid
    cx, cy = end
    den = 2.0 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by))
    if den == 0:
        return [start, end]
    a2, b2, c2 = ax * ax + ay * ay, bx * bx + by * by, cx * cx + cy * cy
    ox = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / den
    oy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / den
    radius = math.dist(start, (ox, oy))

    a_start = math.atan2(ay - oy, ax - ox)
    # The direction comes from the midpoint: the sweep to end must pass through it.
    to_mid = (math.atan2(by - oy, bx - ox) - a_start) % (2 * math.pi)
    sweep = (math.atan2(cy - oy, cx - ox) - a_start) % (2 * math.pi)
    if to_mid > sweep:
        sweep -= 2 * math.pi

    segments = segments_for_arc(radius, abs(sweep), max_error_nm)
    points = [start]
    for i in range(1, segments):
        angle = a_start + sweep * i / segments
        points.append((int(round(ox + radius * math.cos(angle))), int(round(oy + radius * math.sin(angle)))))
    points.append(end)
    return points


def _turn_tolerance(chord_nm: float) -> float:
    return max(MIN_TURN_TOLERANCE, TURN_NOISE_NM / max(chord_nm, 1.0))


def _intersect_lines(p, d, q, e):
    den = d[0] * e[1] - d[1] * e[0]
    if abs(den) < 1e-12:
        return None
    t = ((q[0] - p[0]) * e[1] - (q[1] - p[1]) * e[0]) / den
    return p[0] + d[0] * t, p[1] + d[1] * t


def _rotated(vec, angle):
    co, si = math.cos(angle), math.sin(angle)
    return vec[0] * co - vec[1] * si, vec[0] * si + vec[1] * co


def _fit_circle_center(points: list):
    """Circle centre by least squares (Kåsa), or None if the points are collinear."""
    mx = sum(p[0] for p in points) / len(points)
    my = sum(p[1] for p in points) / len(points)
    suu = suv = svv = suuu = svvv = suvv = svuu = 0.0
    for x, y in points:
        u, v = x - mx, y - my
        suu += u * u
        suv += u * v
        svv += v * v
        suuu += u * u * u
        svvv += v * v * v
        suvv += u * v * v
        svuu += v * u * u
    det = suu * svv - suv * suv
    if det <= 1e-9 * suu * svv:
        return None
    a = (suuu + suvv) / 2.0
    b = (svvv + svuu) / 2.0
    return mx + (a * svv - b * suv) / det, my + (b * suu - a * suv) / det


def _merge_coincident_points(points: list) -> list:
    """Joins almost equal points, such as those a consumed edge leaves between two arcs."""
    merged = [points[0]]
    for point in points[1:]:
        if math.dist(point, merged[-1]) > COINCIDENT_POINT_NM:
            merged.append(point)
    if len(merged) > 1 and math.dist(merged[0], merged[-1]) <= COINCIDENT_POINT_NM:
        merged.pop()
    return merged


def _find_arc_runs(lengths, turns) -> list:
    """Cyclic runs of vertices with equal edges and the same turn.

    Returns [(first_interior_vertex, interior_count), ...].
    """
    n = len(turns)

    def is_interior(i):
        return (abs(lengths[i - 1] - lengths[i]) <= CHORD_LENGTH_TOLERANCE_NM
                and MIN_FILLET_TURN < abs(turns[i]) <= MAX_FILLET_TURN)

    def same_turn(i, j):
        return abs(turns[i] - turns[j]) <= _turn_tolerance(lengths[i])

    # The whole outline turns the same: a circle or a regular polygon. There is no
    # way to know which were its corners, so it is not a run.
    if all(is_interior(i) and same_turn(i, 0) for i in range(n)):
        return []

    start = next(i for i in range(n)
                 if not (is_interior(i) and is_interior(i - 1) and same_turn(i, i - 1)))
    runs = []
    offset = 0
    while offset < n:
        first = (start + offset) % n
        if not is_interior(first):
            offset += 1
            continue
        count = 1
        while offset + count < n:
            candidate = (start + offset + count) % n
            if not (is_interior(candidate) and same_turn(candidate, first)):
                break
            count += 1
        runs.append((first, count))
        offset += count
    return runs


def collapse_fillets(points: list) -> Tuple[list, list]:
    """Recovers the sharp corners of an outline with discretized arcs.

    Returns (vertices, radii_nm), with radii_nm[i] = None if the vertex did not
    come from an arc. It needs no saved state: it works with zones that were moved,
    rotated or rounded by earlier versions of the plugin.

    A discretized fillet has k >= 2 equal chords, a constant turn phi
    between them and phi/2 at each end, because it is tangent to the neighbour edge.
    That phi/2 is what tells it from a regular polygon. If an arc was
    edited by hand it no longer matches the signature and its points are kept as is.
    """
    unchanged = list(points), [None] * len(points)
    if len(points) < 4:
        return unchanged
    points = _merge_coincident_points(points)
    n = len(points)
    if n < 4:
        return unchanged

    lengths =[math.dist(points[i], points[(i + 1) % n]) for i in range(n)]
    turns = [_turn_angle(points[i - 1], points[i], points[(i + 1) % n]) for i in range(n)]

    runs = {}   # T0 (arc start): (first interior, interiors, phi, Tk)
    for first, count in _find_arc_runs(lengths, turns):
        phi = sum(turns[(first + m) % n] for m in range(count)) / count
        runs[(first - 1) % n] = (first, count, phi, (first + count) % n)
    arc_ending_at = {run[3]: t0 for t0, run in runs.items()}

    consumed = set()
    vertices_at = {}    # point index: (recovered vertex, radius)
    for t0, (first, count, phi, tk) in runs.items():
        # If the shared edge was fully consumed, the neighbour arc
        # starts right here and also adds its half of the turn.
        tolerance = _turn_tolerance(lengths[first])
        prev_half = runs[arc_ending_at[t0]][2] / 2.0 if t0 in arc_ending_at else 0.0
        next_half = runs[tk][2] / 2.0 if tk in runs else 0.0
        if (abs(turns[t0] - (phi / 2.0 + prev_half)) > tolerance
                or abs(turns[tk] - (phi / 2.0 + next_half)) > tolerance):
            continue

        chords = count + 1
        # Two equal arcs with the shared edge consumed look like a single
        # one; more than 179 degrees cannot be a single corner.
        parts = 1
        while abs(phi) * chords / parts >= MAX_FILLET_SWEEP:
            parts += 1

        # Extending a single chord amplifies the 1 nm rounding of its ends,
        # and the error would add up on each cycle of rounding and removing. The circle
        # fitted to the whole arc gives a much more stable tangent.
        center = _fit_circle_center([points[(t0 + m) % n] for m in range(chords + 1)])

        recovered = {}
        for part in range(parts):
            a = round(part * chords / parts)
            b = round((part + 1) * chords / parts)
            start_pt = points[(t0 + a) % n]
            end_pt = points[(t0 + b) % n]
            after_start = points[(t0 + a + 1) % n]
            before_end = points[(t0 + b - 1) % n]
            d1 = _rotated((after_start[0] - start_pt[0], after_start[1] - start_pt[1]), -phi / 2.0)
            d2 = _rotated((end_pt[0] - before_end[0], end_pt[1] - before_end[1]), phi / 2.0)
            if center is not None:
                d1 = (center[1] - start_pt[1], start_pt[0] - center[0])
                d2 = (center[1] - end_pt[1], end_pt[0] - center[0])
            # The neighbour straight edge, if any, gives a more precise direction.
            if part == 0 and t0 not in arc_ending_at:
                before = points[(t0 - 1) % n]
                d1 = (start_pt[0] - before[0], start_pt[1] - before[1])
            if part == parts - 1 and tk not in runs:
                after = points[(tk + 1) % n]
                d2 = (after[0] - end_pt[0], after[1] - end_pt[1])
            vertex = _intersect_lines(start_pt, d1, end_pt, d2)
            sweep = abs(phi) * (b - a)
            if vertex is None or sweep <= 0:
                recovered = None
                break
            radius = math.dist(vertex, start_pt) / math.tan(sweep / 2.0)
            recovered[(t0 + a) % n] = (vertex, radius)
        if recovered is None:
            continue

        vertices_at.update(recovered)
        consumed.update((t0 + m) % n for m in range(chords + 1))

    if not vertices_at:
        return unchanged

    vertices, radii = [], []
    for i in range(n):
        if i in vertices_at:
            vertex, radius = vertices_at[i]
            vertices.append((int(round(vertex[0])), int(round(vertex[1]))))
            radii.append(radius)
        elif i not in consumed:
            vertices.append(points[i])
            radii.append(None)
    return vertices, radii
