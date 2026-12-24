import { distance, distanceToPath, distanceToSegment, Point } from '../../core/geometry';

/** Two points closer than this are the same. */
const SAME_MM = 1e-5;

export const minus = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];
export const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1];
export const cross = (a: Point, b: Point) => a[0] * b[1] - a[1] * b[0];
export const opposite = ([x, y]: Point): Point => [-x, -y];
export const leftOf = ([x, y]: Point): Point => [y, -x];
export const rounded = ([x, y]: Point): Point => [Math.round(x * 1e6) / 1e6, Math.round(y * 1e6) / 1e6];
export const along = (a: Point, heading: Point, length: number): Point => [a[0] + heading[0] * length, a[1] + heading[1] * length];
export const headingOf = (a: Point, b: Point): Point => {
  const length = distance(a, b);
  return [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
};
export const lengthOf = (path: readonly Point[]) => path.reduce((sum, point, i) => sum + (i ? distance(path[i - 1], point) : 0), 0);

/** How far from a point, along its heading, it crosses another line. Null if they are parallel. */
export function crossingOf(a: Point, heading: Point, b: Point, other: Point): number | null {
  const turn = cross(heading, other);
  return Math.abs(turn) < 1e-3 ? null : cross(minus(b, a), other) / turn;
}

/** From one point to another with a straight and a diagonal piece, in one order or the other. */
export function leg(a: Point, b: Point, order: number): Point[] {
  const [dx, dy] = minus(b, a);
  const short = Math.min(Math.abs(dx), Math.abs(dy));
  const diagonal: Point = [Math.sign(dx) * short, Math.sign(dy) * short];
  return joined([a, order ? [a[0] + diagonal[0], a[1] + diagonal[1]] : [b[0] - diagonal[0], b[1] - diagonal[1]], b]);
}

/** The distance between two paths. */
export function distanceBetween(one: readonly Point[], other: readonly Point[]): number {
  const [a, b] = [one, other].map((path) => (path.length > 1 ? path : [path[0], path[0]]));
  let best = Infinity;
  for (let i = 1; i < a.length; i++) {
    for (let j = 1; j < b.length; j++) {
      const [p, q, r, s] = [a[i - 1], a[i], b[j - 1], b[j]];
      const cuts = cross(minus(q, p), minus(r, p)) * cross(minus(q, p), minus(s, p)) < 0 && cross(minus(s, r), minus(p, r)) * cross(minus(s, r), minus(q, r)) < 0;
      if (cuts) return 0;
      best = Math.min(best, distanceToSegment(p, r, s), distanceToSegment(q, r, s), distanceToSegment(r, p, q), distanceToSegment(s, p, q));
    }
  }
  return best;
}

/** The path beside this one, on the left if the distance is positive, with sharp corners. */
export function parallel(path: readonly Point[], away: number): Point[] {
  const normals = path.slice(1).map((point, i) => leftOf(headingOf(path[i], point)));
  return path.map((point, i) => {
    const [a, b] = [normals[Math.max(0, i - 1)], normals[Math.min(normals.length - 1, i)]];
    const sum: Point = [a[0] + b[0], a[1] + b[1]];
    const size = sum[0] ** 2 + sum[1] ** 2;
    const corner: Point = size < 0.1 ? a : [(sum[0] * 2) / size, (sum[1] * 2) / size];
    return along(point, corner, away);
  });
}

/** Without repeated points, or those in the middle of a straight piece. */
export function joined(points: readonly Point[]): Point[] {
  const kept: Point[] = [points[0]];
  for (const point of points.slice(1)) {
    const last = kept[kept.length - 1];
    if (distance(last, point) < SAME_MM) continue;
    if (kept.length > 1) {
      const [a, b] = [headingOf(kept[kept.length - 2], last), headingOf(last, point)];
      if (Math.abs(cross(a, b)) < 1e-5 && dot(a, b) > 0) kept.pop();
    }
    kept.push(point);
  }
  return kept;
}

/** Moves a point that is almost straight or diagonal from another one until it is. */
export function aligned(from: Point, to: Point, reach: number): Point {
  const [dx, dy] = minus(to, from);
  if (Math.abs(dx) < reach) return [from[0], to[1]];
  if (Math.abs(dy) < reach) return [to[0], from[1]];
  if (Math.abs(Math.abs(dx) - Math.abs(dy)) < reach) {
    const size = (Math.abs(dx) + Math.abs(dy)) / 2;
    return [from[0] + Math.sign(dx) * size, from[1] + Math.sign(dy) * size];
  }
  return to;
}

/** The same part with fewer corners, if it goes almost where it went: moving piece after piece would leave a staircase. */
export function tidied(part: Point[], near: number, build: (part: Point[]) => Point[]): Point[] {
  let best = { part, line: build(part) };
  for (let isBetter = true; isBetter;) {
    isBetter = false;
    const { part: now, line } = best;
    for (let i = 0; i < now.length - 2; i++) {
      for (let j = now.length - 1; j > i + 1; j--) {
        const old = now.slice(i, j + 1);
        for (const order of [0, 1]) {
          const way = leg(now[i], now[j], order);
          if (way.length < 2 || old.some((point) => distanceToPath(point, way) > near) || way.some((point) => distanceToPath(point, old) > near)) continue;
          const next = [...now.slice(0, i), ...way, ...now.slice(j + 1)];
          const whole = build(next);
          // What goes on from its ends is not drawn again.
          if (!goesOn(whole, line) || whole.length >= best.line.length || sharpest(whole) < Math.min(0.7, sharpest(line)) - 1e-6) continue;
          best = { part: next, line: whole };
          isBetter = true;
        }
      }
    }
  }
  return best.part;
}

/** Whether its ends have the headings of the other line, for what stays to be in line with them. */
function goesOn(line: Point[], other: Point[]): boolean {
  return [[0, 1], [-1, -2]].every(([end, next]) => dot(headingOf(line.at(end)!, line.at(next)!), headingOf(other.at(end)!, other.at(next)!)) > 1 - 1e-6);
}

/** The cosine of its sharpest turn. */
export function sharpest(line: readonly Point[]): number {
  return Math.min(1, ...line.slice(2).map((point, i) => dot(headingOf(line[i], line[i + 1]), headingOf(line[i + 1], point))));
}
