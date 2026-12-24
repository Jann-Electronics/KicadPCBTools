import { Point } from '../../core/geometry';

/** As in SVG: x' = a x + c y + e, y' = b x + d y + f. */
export interface Matrix {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

export interface SubPath {
  points: Point[];
  closed: boolean;
}

const COUNTS: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
const NUMBER = /[\s,]*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)/iy;
const FLAG = /[\s,]*([01])/y;
const LARGEST_STEPS = 200;

/** The lines of the `d` of a path once moved by `matrix`, with its curves less than `tolerance` away. */
export function readPath(d: string, matrix: Matrix, tolerance: number): SubPath[] {
  const place = ([x, y]: Point): Point => [matrix.a * x + matrix.c * y + matrix.e, matrix.b * x + matrix.d * y + matrix.f];
  const paths: SubPath[] = [];
  let path: SubPath | null = null;
  let start: Point = [0, 0];
  let now: Point = [0, 0];
  /** Second control point of the last curve, that S and T continue. */
  let control: Point | null = null;

  const open = () => {
    if (!path) paths.push((path = { points: [place(now)], closed: false }));
    return path.points;
  };
  const lineTo = (to: Point) => {
    open().push(place(to));
    now = to;
  };
  const curveTo = (b: Point, c: Point, to: Point) => {
    open().push(...flatten(place(now), place(b), place(c), place(to), tolerance));
    now = to;
  };

  let previous = '';
  for (const { letter, values: v } of commandsOf(d)) {
    const kind = letter.toUpperCase();
    const [x, y] = letter === kind ? [0, 0] : now;
    const mirrored: Point = control ? [2 * now[0] - control[0], 2 * now[1] - control[1]] : now;
    let next: Point | null = null;
    switch (kind) {
      case 'M':
        now = start = [x + v[0], y + v[1]];
        path = null;
        break;
      case 'L':
        lineTo([x + v[0], y + v[1]]);
        break;
      case 'H':
        lineTo([x + v[0], now[1]]);
        break;
      case 'V':
        lineTo([now[0], y + v[0]]);
        break;
      case 'C':
        next = [x + v[2], y + v[3]];
        curveTo([x + v[0], y + v[1]], next, [x + v[4], y + v[5]]);
        break;
      case 'S':
        next = [x + v[0], y + v[1]];
        curveTo('CS'.includes(previous) && previous ? mirrored : now, next, [x + v[2], y + v[3]]);
        break;
      case 'Q':
      case 'T': {
        const to: Point = kind === 'Q' ? [x + v[2], y + v[3]] : [x + v[0], y + v[1]];
        next = kind === 'Q' ? [x + v[0], y + v[1]] : 'QT'.includes(previous) && previous ? mirrored : now;
        curveTo(between(now, next, 2 / 3), between(to, next, 2 / 3), to);
        break;
      }
      case 'A':
        for (const [b, c, to] of arcCurves(now, v, [x + v[5], y + v[6]])) curveTo(b, c, to);
        now = [x + v[5], y + v[6]];
        break;
      case 'Z':
        if (path) (path as SubPath).closed = true;
        path = null;
        now = start;
    }
    control = next;
    previous = kind;
  }
  return paths;
}

/** One entry per command, also those written without repeating the letter. What is wrong ends the path, as in a browser. */
function* commandsOf(d: string): Generator<{ letter: string; values: number[] }> {
  let at = 0;
  let isFirst = true;
  const read = (pattern: RegExp): number | null => {
    pattern.lastIndex = at;
    const found = pattern.exec(d);
    if (found) at = pattern.lastIndex;
    return found && Number(found[1]);
  };
  const command = /[\s,]*([mlhvcsqtaz])/iy;
  for (;;) {
    command.lastIndex = at;
    const found = command.exec(d);
    if (!found || (isFirst && found[1].toUpperCase() !== 'M')) return;
    isFirst = false;
    at = command.lastIndex;
    let letter = found[1];
    const count = COUNTS[letter.toUpperCase()];
    for (let round = 0; ; round++) {
      const values: number[] = [];
      while (values.length < count) {
        const value = read(count === 7 && (values.length === 3 || values.length === 4) ? FLAG : NUMBER);
        if (value === null) break;
        values.push(value);
      }
      if (values.length < count) {
        if (values.length || !round) return;
        break;
      }
      yield { letter, values };
      if (!count) break;
      if (letter === 'M') letter = 'L';
      if (letter === 'm') letter = 'l';
    }
  }
}

function between(a: Point, b: Point, part: number): Point {
  return [a[0] + (b[0] - a[0]) * part, a[1] + (b[1] - a[1]) * part];
}

/** Points of a curve, without the first. */
function flatten(a: Point, b: Point, c: Point, d: Point, tolerance: number): Point[] {
  const bend = (p: Point, q: Point, r: Point) => Math.hypot(p[0] - 2 * q[0] + r[0], p[1] - 2 * q[1] + r[1]);
  const steps = Math.min(LARGEST_STEPS, Math.max(1, Math.ceil(Math.sqrt((0.75 * Math.max(bend(a, b, c), bend(b, c, d))) / tolerance))));
  return Array.from({ length: steps }, (_, n): Point => {
    const t = (n + 1) / steps;
    const [i, j, k, l] = [(1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t * t, t ** 3];
    return [i * a[0] + j * b[0] + k * c[0] + l * d[0], i * a[1] + j * b[1] + k * c[1] + l * d[1]];
  });
}

/** The arc as curves of up to a quarter of a turn. The formulas are those of the SVG standard. */
function arcCurves(from: Point, [rx0, ry0, tilt, large, sweep]: readonly number[], to: Point): [Point, Point, Point][] {
  let [rx, ry] = [Math.abs(rx0), Math.abs(ry0)];
  if (from[0] === to[0] && from[1] === to[1]) return [];
  if (!rx || !ry) return [[from, to, to]];
  const [cos, sin] = [Math.cos((tilt * Math.PI) / 180), Math.sin((tilt * Math.PI) / 180)];
  const [dx, dy] = [(from[0] - to[0]) / 2, (from[1] - to[1]) / 2];
  const [x, y] = [cos * dx + sin * dy, cos * dy - sin * dx];
  const grow = Math.sqrt((x / rx) ** 2 + (y / ry) ** 2);
  if (grow > 1) [rx, ry] = [rx * grow, ry * grow];
  const below = (rx * y) ** 2 + (ry * x) ** 2;
  const away = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, (rx * ry) ** 2 - below) / below);
  const [cx, cy] = [(away * rx * y) / ry, (-away * ry * x) / rx];
  const first = Math.atan2((y - cy) / ry, (x - cx) / rx);
  let turn = Math.atan2((-y - cy) / ry, (-x - cx) / rx) - first;
  if (sweep && turn < 0) turn += 2 * Math.PI;
  if (!sweep && turn > 0) turn -= 2 * Math.PI;
  const place = (px: number, py: number): Point => [
    cos * (cx + rx * px) - sin * (cy + ry * py) + (from[0] + to[0]) / 2,
    sin * (cx + rx * px) + cos * (cy + ry * py) + (from[1] + to[1]) / 2,
  ];
  const count = Math.ceil(Math.abs(turn) / (Math.PI / 2) - 1e-9);
  const reach = (4 / 3) * Math.tan(turn / count / 4);
  return Array.from({ length: count }, (_, n): [Point, Point, Point] => {
    const [a, b] = [first + (turn * n) / count, first + (turn * (n + 1)) / count];
    return [
      place(Math.cos(a) - reach * Math.sin(a), Math.sin(a) + reach * Math.cos(a)),
      place(Math.cos(b) + reach * Math.sin(b), Math.sin(b) - reach * Math.cos(b)),
      n === count - 1 ? to : place(Math.cos(b), Math.sin(b)),
    ];
  });
}
