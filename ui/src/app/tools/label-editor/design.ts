import { Point } from '../../core/geometry';

export type CornerShape = 'square' | 'cut' | 'round';
export type Fill = 'solid' | 'hatch' | 'outline' | 'cut';
export type Look = 'boxed' | 'cut' | 'plain';

export interface Corner {
  shape: CornerShape;
  /** What the cut removes from the previous side, or the radius. */
  size: number;
  /** Angle of the cut with the previous side, in degrees. */
  angle: number;
}

/** How a shape is filled with lines. */
export interface Hatch {
  /** In degrees, counterclockwise. 0 is horizontal. It does not turn with the shape. */
  angle: number;
  /** Space between lines. */
  gap: number;
  /** Adds the same lines at 90 degrees. */
  crossed: boolean;
  /** Draws the edge of the shape too. */
  outline: boolean;
}

interface Hatched {
  /** Without it, as `hatchOf` says. */
  hatch?: Hatch;
}

interface Grouped {
  id: string;
  /** Items with the same value are chosen and moved together, and are one drawing in KiCad. */
  group?: string;
  /** The group it had before joining this one. */
  inner?: string;
  /** How much it turned since it was drawn, in counterclockwise degrees. A text uses its own angle. */
  turned?: number;
}

/** Everything in mm from the design 0 point, with Y pointing down. The order is the drawing order. */
export interface Rect extends Grouped, Hatched {
  kind: 'rect';
  /** Center. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** From the top left, clockwise. */
  corners: Corner[];
  fill: Fill;
  stroke: number;
  /** Fits the length of a text and leaves this margin on each side. */
  fit: { text: string; margin: number } | null;
}

/** `turned` is its real angle: unlike a rectangle, it keeps its two sizes when it turns. */
export interface Ellipse extends Grouped, Hatched {
  kind: 'ellipse';
  /** Center. */
  x: number;
  y: number;
  width: number;
  height: number;
  fill: Fill;
  stroke: number;
  fit: { text: string; margin: number } | null;
}

interface Curved {
  /**
   * How much each side curves: the tangent of a quarter of its arc. 0 is straight, 1 is half a circle, and
   * positive goes out of a shape drawn clockwise. It has one entry per point, also in a line.
   */
  bulges?: number[];
}

export interface Poly extends Grouped, Curved, Hatched {
  kind: 'poly';
  points: Point[];
  corners: Corner[];
  fill: Fill;
  stroke: number;
}

export interface Line extends Grouped, Curved {
  kind: 'line';
  points: Point[];
  width: number;
}

export interface Text extends Grouped {
  kind: 'text';
  x: number;
  y: number;
  text: string;
  /** With '', the KiCad font. */
  font: string;
  size: number;
  bold: boolean;
  /** In degrees, counterclockwise. */
  angle: number;
  look: Look;
  /** Around the letters when they have a box. */
  margin: number;
}

/** A drawing imported from a file. As in an ellipse, `turned` is its real angle. */
export interface Art extends Grouped, Hatched {
  kind: 'art';
  /** Of the file it came from. */
  name: string;
  /** Center. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** From -0.5 to 0.5 of each size. What is inside an even number of them is a hole. */
  rings: Point[][];
  /** Prints the box around it and leaves the drawing without ink. */
  inverted?: boolean;
  fill: Fill;
  stroke: number;
  fit?: null;
}

export type Item = Rect | Ellipse | Poly | Line | Text | Art;
/** Those with corners and sides that can be changed one by one. */
export type Outline = Rect | Poly | Line;
export type Boxed = Rect | Ellipse | Art;
export type Shape = Exclude<Item, Text>;
export type Box = readonly [number, number, number, number];

/** What KiCad says about a text. */
export interface Metric {
  path: string;
  bounds: Box | null;
  cap: number;
}

export type Wording = Pick<Text, 'id' | 'text' | 'font' | 'size' | 'bold'>;
export type MetricOf = (text: Wording) => Metric;

const RADIANS = Math.PI / 180;
const ARC_ERROR_MM = 0.005;
/** More than this and the arc closes on itself. */
export const LARGEST_BULGE = 5;
const STRAIGHT = 1e-6;
export const SQUARE: Corner = { shape: 'square', size: 1, angle: 45 };

export const DEFAULT_STROKE = 0.15;
export const SMALLEST_MM = 0.1;
export const SMALLEST_TEXT_MM = 0.3;

let nextId = 0;

export function newId(): string {
  return `${Date.now().toString(36)}-${nextId++}`;
}

export function rect(values: Partial<Rect>): Rect {
  return {
    kind: 'rect',
    id: newId(),
    x: 0,
    y: 0,
    width: 1,
    height: 1,
    corners: Array(4).fill(SQUARE),
    fill: 'solid',
    stroke: DEFAULT_STROKE,
    fit: null,
    ...values,
  };
}

export function ellipse(values: Partial<Ellipse>): Ellipse {
  return { kind: 'ellipse', id: newId(), x: 0, y: 0, width: 1, height: 1, fill: 'solid', stroke: DEFAULT_STROKE, fit: null, ...values };
}

export function art(values: Pick<Art, 'name' | 'rings' | 'width' | 'height'> & Partial<Art>): Art {
  return { kind: 'art', id: newId(), x: 0, y: 0, fill: 'solid', stroke: DEFAULT_STROKE, ...values };
}

export function poly(points: Point[]): Poly {
  return { kind: 'poly', id: newId(), points, corners: points.map(() => SQUARE), fill: 'solid', stroke: DEFAULT_STROKE };
}

export function line(points: Point[]): Line {
  return { kind: 'line', id: newId(), points, width: 0.3 };
}

export function text(values: Partial<Text>): Text {
  return {
    kind: 'text',
    id: newId(),
    x: 0,
    y: 0,
    text: 'TEXT',
    font: '',
    size: 1.8,
    bold: true,
    angle: 0,
    look: 'boxed',
    margin: 0.25,
    ...values,
  };
}

export function hatchOf({ hatch, stroke }: Exclude<Shape, Line>): Hatch {
  return hatch ?? { angle: 45, gap: round(2 * stroke), crossed: false, outline: true };
}

export function round(value: number): number {
  // Adding 0 removes the sign of -0.
  return Math.round(value * 1e4) / 1e4 + 0;
}

/** Points of an item: the corners of a shape or of the box of an ellipse or a drawing, or the center of a text. */
export function pointsOf(item: Item): Point[] {
  switch (item.kind) {
    case 'rect':
    case 'ellipse':
    case 'art': {
      const [w, h] = [item.width / 2, item.height / 2];
      const box: Point[] = [
        [item.x - w, item.y - h],
        [item.x + w, item.y - h],
        [item.x + w, item.y + h],
        [item.x - w, item.y + h],
      ];
      const angle = item.kind !== 'rect' && item.turned;
      return angle ? box.map((p) => turn(p, angle, [item.x, item.y])) : box;
    }
    case 'text':
      return [[item.x, item.y]];
    default:
      return item.points;
  }
}

const BOX: Point[] = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]];

/** The outlines of an imported drawing where it is now. */
export function ringsOf({ x, y, width, height, turned, rings, inverted }: Art): Point[][] {
  const place = ([px, py]: Point) => turn([x + px * width, y + py * height], turned ?? 0, [x, y]);
  return (inverted ? [BOX, ...rings] : rings).map((ring) => ring.map(place));
}

/** What is drawn, with arcs made of straight segments. Of an imported drawing, its box. */
export function pathOf(item: Shape): Point[] {
  switch (item.kind) {
    case 'ellipse': {
      // With a multiple of 4 it has a point at each end of its two axes, and measures what it says.
      const steps = 4 * Math.ceil(arcSteps(2 * Math.PI, Math.max(item.width, item.height) / 2) / 4);
      return Array.from({ length: steps }, (_, n) => {
        const angle = (2 * Math.PI * n) / steps;
        const p: Point = [item.x + (item.width / 2) * Math.cos(angle), item.y + (item.height / 2) * Math.sin(angle)];
        return turn(p, item.turned ?? 0, [item.x, item.y]);
      });
    }
    case 'art':
      return pointsOf(item);
    case 'line':
      return item.points.flatMap((p, i) => (i < item.points.length - 1 ? [p, ...arcInside(p, item.points[i + 1], bulgeOf(item, i))] : [p]));
    default:
      return outline(pointsOf(item), item.corners, item.kind === 'poly' ? item.bulges : undefined);
  }
}

function arcSteps(sweep: number, radius: number): number {
  return Math.max(1, Math.ceil(Math.abs(sweep) / (2 * Math.acos(Math.max(0, 1 - ARC_ERROR_MM / radius)))));
}

export function bulgeOf(item: Outline, side: number): number {
  return ('bulges' in item && item.bulges?.[side]) || 0;
}

/** Point of a side, straight or curved. `part` goes from 0 to 1. */
export function alongSide(a: Point, b: Point, bulge: number, part: number): Point {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  if (Math.abs(bulge) < STRAIGHT) return [a[0] + dx * part, a[1] + dy * part];
  const away = (bulge * bulge - 1) / (4 * bulge);
  const [cx, cy] = [(a[0] + b[0]) / 2 + dy * away, (a[1] + b[1]) / 2 - dx * away];
  const radius = Math.hypot(a[0] - cx, a[1] - cy);
  const angle = Math.atan2(a[1] - cy, a[0] - cx) + 4 * Math.atan(bulge) * part;
  return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)];
}

/** Points of the arc between its two ends, without them. */
export function arcInside(a: Point, b: Point, bulge: number): Point[] {
  if (Math.abs(bulge) < STRAIGHT) return [];
  const radius = (sideLength(a, b) * (1 + bulge * bulge)) / (4 * Math.abs(bulge));
  // Even, to have a point where the arc is farthest.
  const steps = 2 * Math.ceil(arcSteps(4 * Math.atan(bulge), radius) / 2);
  return Array.from({ length: steps - 1 }, (_, n) => alongSide(a, b, bulge, (n + 1) / steps));
}

/** Does the corner touch a curved side? There it is always square. */
export function isByCurve(item: Outline, index: number): boolean {
  return !!bulgeOf(item, index) || !!bulgeOf(item, (index + pointsOf(item).length - 1) % pointsOf(item).length);
}

/** How far the middle of the side is from where it would be if it were straight. */
export function curveOf(item: Outline, side: number): number {
  const points = pointsOf(item);
  return round((bulgeOf(item, side) * sideLength(points[side], points[(side + 1) % points.length])) / 2);
}

/** The shape with that side curved. A rectangle becomes a polygon. */
export function withCurve(item: Outline, side: number, curve: number): Poly | Line {
  const shape = item.kind === 'rect' ? asPoly(item) : item;
  const length = sideLength(shape.points[side], shape.points[(side + 1) % shape.points.length]);
  const bulge = length ? Math.max(-LARGEST_BULGE, Math.min(LARGEST_BULGE, (2 * curve) / length)) : 0;
  return withBulges(shape, shape.points.map((_, i) => (i === side ? bulge : bulgeOf(shape, i))));
}

function withBulges<T extends Poly | Line>(shape: T, bulges: number[]): T {
  return { ...shape, bulges: bulges.some((b) => Math.abs(b) > STRAIGHT) ? bulges : undefined };
}

/** Outline with its corners cut or rounded. */
export function outline(points: readonly Point[], corners: readonly Corner[], bulges: readonly number[] = []): Point[] {
  const count = points.length;
  return points.flatMap((p, i) => [...cornerPoints(points, i, bulges[i] || bulges[(i + count - 1) % count] ? SQUARE : corners[i]), ...arcInside(p, points[(i + 1) % count], bulges[i] ?? 0)]);
}

function cornerPoints(points: readonly Point[], i: number, corner: Corner): Point[] {
  const count = points.length;
  const p = points[i];
  if (corner.shape === 'square' || !(corner.size > 0)) return [p];
  const before = towards(p, points[(i + count - 1) % count]);
  const after = towards(p, points[(i + 1) % count]);
  if (!before.length || !after.length) return [p];
  const at = (way: Way, distance: number): Point => [p[0] + way.x * distance, p[1] + way.y * distance];
  // Two neighbouring corners share the side.
  if (corner.shape === 'cut') {
    return [
      at(before, Math.min(corner.size, before.length / 2)),
      at(after, Math.min(corner.size * Math.tan(corner.angle * RADIANS), after.length / 2)),
    ];
  }
  const cosine = Math.max(-1, Math.min(1, before.x * after.x + before.y * after.y));
  const half = Math.acos(cosine) / 2;
  if (half < 1e-3 || half > Math.PI / 2 - 1e-3) return [p];
  const reach = Math.min(corner.size / Math.tan(half), before.length / 2, after.length / 2);
  const radius = reach * Math.tan(half);
  const start = at(before, reach);
  const end = at(after, reach);
  const toCentre = radius / Math.sin(half) / Math.hypot(before.x + after.x, before.y + after.y);
  const centre: Point = [p[0] + (before.x + after.x) * toCentre, p[1] + (before.y + after.y) * toCentre];
  const from = Math.atan2(start[1] - centre[1], start[0] - centre[0]);
  let sweep = Math.atan2(end[1] - centre[1], end[0] - centre[0]) - from;
  if (sweep > Math.PI) sweep -= 2 * Math.PI;
  if (sweep < -Math.PI) sweep += 2 * Math.PI;
  const steps = arcSteps(sweep, radius);
  return Array.from({ length: steps + 1 }, (_, n): Point => {
    const angle = from + (sweep * n) / steps;
    return [centre[0] + radius * Math.cos(angle), centre[1] + radius * Math.sin(angle)];
  });
}

interface Way {
  x: number;
  y: number;
  length: number;
}

function towards(from: Point, to: Point): Way {
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
  return length ? { x: (to[0] - from[0]) / length, y: (to[1] - from[1]) / length, length } : { x: 0, y: 0, length: 0 };
}

/** Turns counterclockwise around a point, as seen on screen. */
export function turn([x, y]: Point, angle: number, [cx, cy]: Point = [0, 0]): Point {
  const cos = Math.cos(angle * RADIANS);
  const sin = Math.sin(angle * RADIANS);
  return [round(cx + (x - cx) * cos + (y - cy) * sin), round(cy - (x - cx) * sin + (y - cy) * cos)];
}

/** From 0 to 360. */
function fullTurn(angle: number): number {
  return round(((round(angle) % 360) + 360) % 360);
}

export function rotate(source: Item, angle: number, centre: Point = [0, 0]): Item {
  const item = source.kind === 'text' ? source : { ...source, turned: fullTurn((source.turned ?? 0) + angle) || undefined };
  const quarter = ((Math.round(angle / 90) % 4) + 4) % 4;
  const straight = Math.abs(angle - Math.round(angle / 90) * 90) < 1e-6;
  switch (item.kind) {
    case 'text': {
      const [x, y] = turn([item.x, item.y], angle, centre);
      return { ...item, x, y, angle: fullTurn(item.angle + angle) };
    }
    case 'rect': {
      if (!straight) return rotate(asPoly(source as Rect), angle, centre);
      const [x, y] = turn([item.x, item.y], angle, centre);
      const [width, height] = quarter % 2 ? [item.height, item.width] : [item.width, item.height];
      return { ...item, x, y, width, height, corners: item.corners.map((_, i) => item.corners[(i + quarter) % 4]) };
    }
    case 'ellipse':
    case 'art': {
      const [x, y] = turn([item.x, item.y], angle, centre);
      return { ...item, x, y };
    }
    default:
      return { ...item, points: item.points.map((p) => turn(p, angle, centre)) };
  }
}

/** Turns several items as one piece, around the center of what they cover. */
export function rotateAll(items: readonly Item[], ids: readonly string[], angle: number, metricOf: MetricOf): Item[] {
  const [x0, y0, x1, y1] = boundsOfAll(items.filter((item) => ids.includes(item.id)), metricOf) ?? [0, 0, 0, 0];
  const centre = middle([x0, y0], [x1, y1]);
  return items.map((item) => {
    if (!ids.includes(item.id)) return item;
    const turned = rotate(item, angle, centre);
    // If its text does not turn with it, it can no longer follow its length.
    return isBoxed(turned) && turned.fit && !ids.includes(turned.fit.text) ? { ...turned, fit: null } : turned;
  });
}

/** 'x' swaps left and right and 'y' swaps top and bottom, around that coordinate. Texts stay readable. */
export function mirror(source: Item, axis: 'x' | 'y', at = 0): Item {
  const over = ([x, y]: Point): Point => (axis === 'x' ? [round(2 * at - x), y] : [x, round(2 * at - y)]);
  if (source.kind === 'text') {
    const [x, y] = over([source.x, source.y]);
    // A vertical one reads equally well both ways: it keeps its own.
    return { ...source, x, y, angle: source.angle % 180 === 90 ? source.angle : fullTurn(-source.angle) };
  }
  const item = { ...source, turned: fullTurn(-(source.turned ?? 0)) || undefined };
  if ('points' in item) return { ...item, points: item.points.map(over), ...(item.bulges && { bulges: item.bulges.map((b) => -b) }) };
  const [x, y] = over([item.x, item.y]);
  if (item.kind === 'ellipse') return { ...item, x, y };
  if (item.kind === 'art') {
    return { ...item, x, y, rings: item.rings.map((ring) => ring.map(([px, py]): Point => (axis === 'x' ? [-px, py] : [px, -py]))) };
  }
  const order = axis === 'x' ? [1, 0, 3, 2] : [3, 2, 1, 0];
  return { ...item, x, y, corners: order.map((i) => swapSides(item.corners[i])) };
}

/** Moves the item to the other side of the board, seen from there. An imported drawing still reads right, like the texts. */
export function flip(item: Item): Item {
  const flipped = mirror(item, 'x');
  return item.kind === 'art' && flipped.kind === 'art' ? { ...flipped, rings: item.rings } : flipped;
}

/** The same cut, counted from the other side of the corner. */
function swapSides(corner: Corner): Corner {
  if (corner.shape !== 'cut') return corner;
  return { ...corner, size: round(corner.size * Math.tan(corner.angle * RADIANS)), angle: round(90 - corner.angle) };
}

/** Mirrors several items as one piece, around the center of what they cover. */
export function mirrorAll(items: readonly Item[], ids: readonly string[], axis: 'x' | 'y', metricOf: MetricOf): Item[] {
  const [x0, y0, x1, y1] = boundsOfAll(items.filter((item) => ids.includes(item.id)), metricOf) ?? [0, 0, 0, 0];
  const at = axis === 'x' ? (x0 + x1) / 2 : (y0 + y1) / 2;
  return items.map((item) => (ids.includes(item.id) ? mirror(item, axis, at) : item));
}

export function move(item: Item, dx: number, dy: number): Item {
  if ('points' in item) return { ...item, points: item.points.map(([x, y]): Point => [round(x + dx), round(y + dy)]) };
  return { ...item, x: round(item.x + dx), y: round(item.y + dy) };
}

/** Text box, with its margin and already turned. */
export function textBox(item: Text, { bounds, cap }: Metric, margin = item.margin): Point[] {
  const [x0, y0, x1, y1] = bounds ?? [0, 0, 0, 0];
  // The tail of a Q does not grow the box; the tail of a g does.
  const top = Math.min(-cap / 2 - margin, y0 - margin / 2);
  const bottom = Math.max(cap / 2 + margin, y1 + margin / 2);
  const corners: Point[] = [
    [x0 - margin, top],
    [x1 + margin, top],
    [x1 + margin, bottom],
    [x0 - margin, bottom],
  ];
  return corners.map(([x, y]) => turn([item.x + x, item.y + y], item.angle, [item.x, item.y]));
}

/** The same letters at another height. */
export function scaleMetric({ path, bounds, cap }: Metric, factor: number): Metric {
  return {
    path: path.replace(/-?\d+(\.\d+)?(e-?\d+)?/g, (n) => String(+(Number(n) * factor).toFixed(4))),
    bounds: bounds && [bounds[0] * factor, bounds[1] * factor, bounds[2] * factor, bounds[3] * factor],
    cap: cap * factor,
  };
}

/**
 * The text with the height that brings a corner of its box, or the middle of a side, to `to`.
 * The opposite part stays in place, and the letters are not distorted.
 */
export function resizeText(item: Text, metric: Metric, index: number, isMiddle: boolean, to: Point, step: number): Text {
  const bare = { ...metric, path: '' };
  const ends = (factor: number): [Point, Point] => {
    const box = textBox({ ...item, x: 0, y: 0 }, scaleMetric(bare, factor));
    const at = (i: number) => (isMiddle ? middle(box[i % 4], box[(i + 1) % 4]) : box[i % 4]);
    return [at(index + 2), at(index)];
  };
  const [from, grip] = ends(1);
  const length = sideLength(from, grip);
  if (!length) return item;
  const way: Point = [(grip[0] - from[0]) / length, (grip[1] - from[1]) / length];
  const along = ([a, b]: [Point, Point]) => (b[0] - a[0]) * way[0] + (b[1] - a[1]) * way[1];
  const fixed: Point = [item.x + from[0], item.y + from[1]];
  // The margin does not grow with the letters.
  const margins = along(ends(0));
  const factor = (along([fixed, to]) - margins) / (length - margins);
  const size = round(Math.max(SMALLEST_TEXT_MM, Math.round((item.size * factor) / step) * step));
  const [moved] = ends(size / item.size);
  return { ...item, size, x: round(fixed[0] - moved[0]), y: round(fixed[1] - moved[1]) };
}

export function boxOf(points: readonly Point[]): Box {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

export function boundsOf(item: Item, metricOf: MetricOf): Box {
  return boxOf(item.kind === 'text' ? textBox(item, metricOf(item)) : pathOf(item));
}

export function boundsOfAll(items: readonly Item[], metricOf: MetricOf): Box | null {
  if (!items.length) return null;
  return boxOf(
    items.flatMap((item): Point[] => {
      const [x0, y0, x1, y1] = boundsOf(item, metricOf);
      return [[x0, y0], [x1, y1]];
    }),
  );
}

export function isBoxed(item: Item): item is Boxed {
  return item.kind === 'rect' || item.kind === 'ellipse' || item.kind === 'art';
}

export function isOutline(item: Item): item is Outline {
  return item.kind !== 'text' && item.kind !== 'ellipse' && item.kind !== 'art';
}

/** Is it the height of the shape, and not its width, what follows the length of the text? */
export function followsHeight(item: Boxed, inside: Text): boolean {
  return isUpright(item.kind === 'ellipse' ? { ...inside, angle: inside.angle - (item.turned ?? 0) } : inside);
}

/** The drawing with that width or height and the same proportions. */
export function resizeArt(item: Art, axis: 0 | 1, size: number): Art {
  const factor = size / (axis ? item.height : item.width);
  return axis ? { ...item, width: round(item.width * factor), height: size } : { ...item, width: size, height: round(item.height * factor) };
}

/** A polygon or a line with another size and the same proportions, around its center. */
export function scale(item: Poly | Line, factor: number): Poly | Line {
  const [x0, y0, x1, y1] = boxOf(pathOf(item));
  const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
  const points = item.points.map(([x, y]): Point => [round(cx + (x - cx) * factor), round(cy + (y - cy) * factor)]);
  if (item.kind === 'line') return { ...item, points };
  return { ...item, points, corners: item.corners.map((corner) => ({ ...corner, size: round(corner.size * factor) })) };
}

/** The shapes that fit a text, with the size they get now. */
export function resolve(items: readonly Item[], metricOf: MetricOf): Item[] {
  return items.map((item) => {
    if (!isBoxed(item) || !item.fit) return item;
    const inside = items.find((other): other is Text => other.kind === 'text' && other.id === item.fit!.text);
    const metric = inside && metricOf(inside);
    if (!metric?.bounds) return item;
    const byHeight = followsHeight(item, inside!);
    let length = metric.bounds[2] - metric.bounds[0] + 2 * item.fit.margin;
    // An ellipse is narrower at the height of the letters than at its middle.
    if (item.kind === 'ellipse') length /= Math.sqrt(1 - Math.min(0.9, metric.cap / (byHeight ? item.width : item.height)) ** 2);
    length = round(length);
    return byHeight ? { ...item, height: length } : { ...item, width: length };
  });
}

export function isUpright(item: Text): boolean {
  return Math.abs(Math.sin(item.angle * RADIANS)) > Math.SQRT1_2;
}

function contains(outer: Box, inner: Box): boolean {
  const slack = 1e-6;
  return outer[0] <= inner[0] + slack && outer[1] <= inner[1] + slack && outer[2] >= inner[2] - slack && outer[3] >= inner[3] - slack;
}

export function overlap(a: Box, b: Box): boolean {
  return a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
}

type Holder = Rect | Ellipse | Poly;

function isHolder(item: Item): item is Holder {
  return item.kind === 'rect' || item.kind === 'ellipse' || item.kind === 'poly';
}

/** The smallest inked shape that holds the text. */
export function holderOf(item: Text, items: readonly Item[]): Holder | null {
  const at: Box = [item.x, item.y, item.x, item.y];
  const area = (shape: Holder) => {
    const [x0, y0, x1, y1] = boxOf(pathOf(shape));
    return (x1 - x0) * (y1 - y0);
  };
  return items
    .filter(isHolder)
    .filter((other) => other.fill !== 'cut' && contains(boxOf(pathOf(other)), at))
    .reduce<Holder | null>((best, other) => (!best || area(other) < area(best) ? other : best), null);
}

function isInEllipse(point: Point, { x, y, width, height, turned }: Ellipse): boolean {
  const [px, py] = turn(point, -(turned ?? 0), [x, y]);
  return Math.hypot((px - x) / (width / 2), (py - y) / (height / 2)) <= 1.001;
}

/** Texts that go outside their shape or collide with a cut or with another text. */
export function crowded(items: readonly Item[], metricOf: MetricOf): Set<string> {
  const texts = items.filter((item): item is Text => item.kind === 'text' && !!item.text.trim());
  const letters = new Map(texts.map((item) => [item.id, textBox(item, metricOf(item), 0)]));
  const cuts = items.filter(isHolder).filter((item) => item.fill === 'cut');
  const bad = texts.filter((item) => {
    // With the text upright, the boxes do not take the spare space of a tilted one.
    const tilt = item.angle % 90;
    const level = (points: readonly Point[]) => boxOf(tilt ? points.map((p) => turn(p, -tilt)) : points);
    const own = level(letters.get(item.id)!);
    const holder = holderOf(item, items);
    if (holder?.kind === 'ellipse' && letters.get(item.id)!.some((p) => !isInEllipse(p, holder))) return true;
    if (holder && !contains(level(pathOf(holder)), own)) return true;
    const isOver = (other: Holder) => {
      const box = level(pathOf(other));
      return overlap(own, box) && !contains(box, own);
    };
    return cuts.some(isOver) || texts.some((other) => other !== item && overlap(own, level(letters.get(other.id)!)));
  });
  return new Set(bad.map((item) => item.id));
}

export function sideLength(a: Point, b: Point): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

/** From 0 to 360, counterclockwise: 0 is to the right and 90 is up. */
export function sideAngle(a: Point, b: Point): number {
  return (Math.atan2(a[1] - b[1], b[0] - a[0]) / RADIANS + 360) % 360;
}

export function pointAt([x, y]: Point, length: number, angle: number): Point {
  return [round(x + length * Math.cos(angle * RADIANS)), round(y - length * Math.sin(angle * RADIANS))];
}

/** The side with another length: moves its second point and leaves the rest where they are. */
export function withSide(points: readonly Point[], side: number, length: number, angle?: number): Point[] {
  const end = (side + 1) % points.length;
  const moved = pointAt(points[side], length, angle ?? sideAngle(points[side], points[end]));
  return points.map((p, i) => (i === end ? moved : p));
}

export function middle(a: Point, b: Point): Point {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

export function spanning(a: Point, b: Point): Rect {
  const [x, y] = middle(a, b);
  return rect({ x: round(x), y: round(y), width: round(Math.abs(a[0] - b[0])), height: round(Math.abs(a[1] - b[1])) });
}

export function asPoly(item: Rect): Poly {
  const { id, group, inner, turned, corners, fill, stroke, hatch } = item;
  return { kind: 'poly', id, group, inner, turned, corners, fill, stroke, hatch, points: pointsOf(item) };
}

export function isClosed(item: Outline): boolean {
  return item.kind !== 'line';
}

/** Tilt of a side no matter which way it was drawn: from 0 to 180. */
export function sideTilt(a: Point, b: Point): number {
  return round(sideAngle(a, b)) % 180;
}

/** The side with another tilt: moves its second point the shortest way. */
export function withTilt(points: readonly Point[], side: number, tilt: number): Point[] {
  const [a, b] = [points[side], points[(side + 1) % points.length]];
  const isBackwards = Math.cos((tilt - sideAngle(a, b)) * RADIANS) < -1e-9;
  return withSide(points, side, sideLength(a, b), isBackwards ? tilt + 180 : tilt);
}

/** 1 if the inner angle is measured counterclockwise from the previous side, -1 if the other way. */
function insideTurn(points: readonly Point[], index: number, closed: boolean): 1 | -1 {
  const count = points.length;
  if (!closed) {
    const [p, before, after] = [points[index], points[index - 1], points[index + 1]];
    return (sideAngle(p, after) - sideAngle(p, before) + 360) % 360 > 180 ? -1 : 1;
  }
  const area = points.reduce((sum, [x, y], i) => {
    const [nextX, nextY] = points[(i + 1) % count];
    return sum + x * nextY - nextX * y;
  }, 0);
  return area < 0 ? -1 : 1;
}

/** Inner angle of a corner, or null at the ends of a line. */
export function cornerAngle(points: readonly Point[], index: number, closed: boolean): number | null {
  const count = points.length;
  if (!closed && (index === 0 || index === count - 1)) return null;
  const before = sideAngle(points[index], points[(index + count - 1) % count]);
  const after = sideAngle(points[index], points[(index + 1) % count]);
  return round(((after - before) * insideTurn(points, index, closed) + 360) % 360);
}

/** The corner with another angle: turns the next side, without changing its length. */
export function withCornerAngle(points: readonly Point[], index: number, angle: number, closed: boolean): Point[] {
  const count = points.length;
  const before = sideAngle(points[index], points[(index + count - 1) % count]);
  const length = sideLength(points[index], points[(index + 1) % count]);
  return withSide(points, index, length, before + angle * insideTurn(points, index, closed));
}

/** The largest cut or radius that fits in a corner, with half a side for each one. */
export function cornerLimit(points: readonly Point[], index: number, { shape, angle }: Corner): number {
  const count = points.length;
  const before = towards(points[index], points[(index + count - 1) % count]);
  const after = towards(points[index], points[(index + 1) % count]);
  if (shape === 'cut') return Math.min(before.length / 2, after.length / 2 / Math.tan(angle * RADIANS));
  const cosine = Math.max(-1, Math.min(1, before.x * after.x + before.y * after.y));
  return (Math.min(before.length, after.length) / 2) * Math.tan(Math.acos(cosine) / 2);
}

/** Which way a corner is rounded, and half its angle. null if there is no corner. */
export function cornerWay(points: readonly Point[], index: number): { x: number; y: number; half: number } | null {
  const count = points.length;
  const before = towards(points[index], points[(index + count - 1) % count]);
  const after = towards(points[index], points[(index + 1) % count]);
  const [x, y] = [before.x + after.x, before.y + after.y];
  const length = Math.hypot(x, y);
  if (!before.length || !after.length || length < 1e-3) return null;
  const cosine = Math.max(-1, Math.min(1, before.x * after.x + before.y * after.y));
  return { x: x / length, y: y / length, half: Math.acos(cosine) / 2 };
}

/** How far the middle of the cut or arc goes into the shape, per mm of its size. */
export function cornerDepth(half: number, shape: CornerShape): number {
  return shape === 'cut' ? Math.cos(half) : 1 / Math.sin(half) - 1;
}

/** The shape with another radius or cut at those corners, up to what fits. A straight one gets rounded; with 0 it is straight again. */
export function withCornerSize<T extends Rect | Poly>(item: T, indexes: readonly number[], size: number): T {
  const points = pointsOf(item);
  const corners = item.corners.map((corner, i): Corner => {
    if (!indexes.includes(i)) return corner;
    const shape = corner.shape === 'square' ? 'round' : corner.shape;
    const fits = Math.floor(Math.min(size, cornerLimit(points, i, { ...corner, shape })) * 100 + 1e-6) / 100;
    return fits >= 0.01 ? { ...corner, shape, size: fits } : { ...corner, shape: 'square' };
  });
  return { ...item, corners };
}

/** Where what is drawn with the typed dimensions ends: width and height, or length and angle. The missing ones come from the pointer. */
export function constrain(from: Point, to: Point, isRect: boolean, [first, second]: readonly [number | null, number | null]): Point {
  if (!isRect) return pointAt(from, first ?? sideLength(from, to), second ?? sideAngle(from, to));
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  return [
    round(from[0] + (dx < 0 ? -1 : 1) * (first ?? Math.abs(dx))),
    round(from[1] + (dy < 0 ? -1 : 1) * (second ?? Math.abs(dy))),
  ];
}

/** The shape with one more point on a side, `at` mm from where it starts. A rectangle becomes a polygon. */
export function addPoint(item: Outline, side: number, at: number): Poly | Line {
  const shape = item.kind === 'rect' ? asPoly(item) : item;
  const [a, b] = [shape.points[side], shape.points[(side + 1) % shape.points.length]];
  const part = at / sideLength(a, b);
  const [x, y] = alongSide(a, b, bulgeOf(shape, side), part);
  return insertPoint(shape, side, [round(x), round(y)], part);
}

/** `part` is how far along the side it goes, to share its curve. */
export function insertPoint(source: Poly | Line, side: number, point: Point, part = 0.5): Poly | Line {
  const curve = Math.atan(bulgeOf(source, side));
  const item = !source.bulges ? source : withBulges(source, source.points.flatMap((_, i) => (
    i === side ? [Math.tan(curve * part), Math.tan(curve * (1 - part))] : [bulgeOf(source, i)]
  )));
  const add = <T>(list: readonly T[], value: T) => [...list.slice(0, side + 1), value, ...list.slice(side + 1)];
  const points = add(item.points, point);
  if (item.kind === 'line') return { ...item, points };
  return { ...item, points, corners: add<Corner>(item.corners, { ...item.corners[side], shape: 'square' }) };
}

export function canRemovePoint(item: Outline): boolean {
  return pointsOf(item).length > (item.kind === 'line' ? 2 : 3);
}

export function removePoint(item: Outline, index: number): Poly | Line {
  const source = item.kind === 'rect' ? asPoly(item) : item;
  const count = source.points.length;
  // The side that is left goes straight from one neighbour to the other.
  const shape = !source.bulges ? source : withBulges(
    source, source.bulges.map((b, i) => (i === (index + count - 1) % count ? 0 : b)).filter((_, i) => i !== index),
  );
  const without = <T>(list: readonly T[]) => list.filter((_, i) => i !== index);
  const points = without(shape.points);
  return shape.kind === 'line' ? { ...shape, points } : { ...shape, points, corners: without(shape.corners) };
}

export function isInside(points: readonly Point[], [x0, y0, x1, y1]: Box): boolean {
  return points.every(([x, y]) => x >= x0 && x <= x1 && y >= y0 && y <= y1);
}

/** Does the box touch the line, or the shape if it is closed? */
export function touches(points: readonly Point[], closed: boolean, box: Box): boolean {
  const ends = points.map((p, i) => [p, points[(i + 1) % points.length]] as const).slice(0, closed ? undefined : -1);
  if (ends.some(([a, b]) => crosses(a, b, box))) return true;
  // The whole box can be inside the shape.
  const [x, y] = box;
  const above = ends.filter(([a, b]) => a[1] > y !== b[1] > y && x < a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
  return closed && above.length % 2 === 1;
}

/** Clips the segment with each edge of the box: if something is left, it crosses it. */
function crosses(a: Point, b: Point, box: Box): boolean {
  let [from, to] = [0, 1];
  for (const axis of [0, 1] as const) {
    const way = b[axis] - a[axis];
    const [low, high] = [box[axis] - a[axis], box[axis + 2] - a[axis]];
    if (!way) {
      if (low > 0 || high < 0) return false;
      continue;
    }
    from = Math.max(from, Math.min(low / way, high / way));
    to = Math.min(to, Math.max(low / way, high / way));
  }
  return from <= to;
}

/** The items chosen together with this one: its group, or itself alone. */
export function groupOf(id: string, items: readonly Item[]): string[] {
  const group = items.find((item) => item.id === id)?.group;
  return group ? items.filter((item) => item.group === group).map((item) => item.id) : [id];
}

/** What a label is cut around, and the space left there. */
export interface Around {
  pads: boolean;
  silk: boolean;
  /** Silkscreen drawn on the board, outside the components. */
  loose: boolean;
  /** The other drawings made with this tool. */
  drawings: boolean;
  /** Is what is outside the board left out? */
  edge: boolean;
  clearance: number;
}

export function isCut({ pads, silk, loose, drawings, edge }: Around): boolean {
  return pads || silk || loose || drawings || edge;
}

/** Where a label ended up on the board, seen from its side. */
export interface Pose {
  x: number;
  y: number;
  angle: number;
  back: boolean;
}

/** Brings the design to where KiCad left its label. `anchor` is the design point that is now at `pose`. */
export function follow(items: readonly Item[], anchor: Point, pose: Pose): { items: Item[]; origin: Point } {
  const [x, y] = turn(anchor, pose.angle);
  return {
    items: items.map((item) => (pose.angle ? rotate(item, pose.angle) : item)),
    origin: [round(pose.x - x), round(pose.y - y)],
  };
}
