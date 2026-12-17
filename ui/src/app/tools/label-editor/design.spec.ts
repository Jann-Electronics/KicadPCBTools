import { Point } from '../../core/geometry';
import { stepsOf } from './artwork';
import {
  addPoint, boxOf, canRemovePoint, constrain, Corner, cornerAngle, cornerDepth, cornerLimit, cornerWay, crowded, follow, groupOf, isInside, Item, line, Metric, mirror, mirrorAll, outline, pointAt,
  pointsOf, poly, rect, removePoint, resizeText, resolve, rotate, rotateAll, scaleMetric, sideAngle, sideLength, sideTilt, text, textBox, touches, turn, withCornerAngle,
  withCornerSize, withSide, withTilt,
} from './design';

const METRIC: Metric = { path: 'M0 0', bounds: [-2, -0.5, 2, 0.5], cap: 1 };
const metricOf = () => METRIC;
const SQUARE: Point[] = [[0, 0], [10, 0], [10, 4], [0, 4]];
const square: Corner = { shape: 'square', size: 1, angle: 45 };
const near = (a: readonly number[], b: readonly number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 3));

describe('outline', () => {
  it('cuts the typed size from one side and what the angle says from the other', () => {
    const cut = outline(SQUARE, [square, { shape: 'cut', size: 2, angle: 30 }, square, square]);
    expect(cut).toHaveLength(5);
    near(cut[1], [8, 0]);
    near(cut[2], [10, 2 * Math.tan(Math.PI / 6)]);
  });

  it('never cuts more than half a side', () => {
    const cut = outline(SQUARE, Array(4).fill({ shape: 'cut', size: 50, angle: 45 }));
    near(boxOf(cut), [0, 0, 10, 4]);
    near(cut[1], [5, 0]);
  });

  it('rounds with the typed radius', () => {
    const round = outline(SQUARE, [{ shape: 'round', size: 1, angle: 45 }, square, square, square]);
    const arc = round.slice(0, -3);
    expect(arc.length).toBeGreaterThan(5);
    arc.forEach(([x, y]) => expect(Math.hypot(x - 1, y - 1)).toBeCloseTo(1, 6));
    near(arc[0], [0, 1]);
    near(arc.at(-1)!, [1, 0]);
  });

  it('rounds an inner corner without leaving the shape', () => {
    const ell: Point[] = [[0, 0], [6, 0], [6, 6], [4, 6], [4, 2], [0, 2]];
    const corners = ell.map((_, i): Corner => (i === 4 ? { shape: 'round', size: 1, angle: 45 } : square));
    const arc = outline(ell, corners).slice(4, -1);
    arc.forEach(([x, y]) => expect(Math.hypot(x - 3, y - 3)).toBeCloseTo(1, 6));
  });

  it('leaves straight and repeated points alone', () => {
    const points: Point[] = [[0, 0], [5, 0], [10, 0], [10, 0], [5, 5]];
    const result = outline(points, points.map((): Corner => ({ shape: 'round', size: 1, angle: 45 })));
    expect(result.flat().every(Number.isFinite)).toBe(true);
  });
});

describe('rotate', () => {
  it('turns a rectangle a quarter and keeps it a rectangle', () => {
    const marked = [{ shape: 'cut', size: 1, angle: 45 } as Corner, square, square, square];
    const item = rect({ x: 5, y: 1, width: 4, height: 2, corners: marked });
    const turned = rotate(item, 90);
    expect(turned).toMatchObject({ kind: 'rect', x: 1, y: -5, width: 2, height: 4 });
    // The top left mark ends up at the bottom left.
    expect(turned.kind === 'rect' && turned.corners.map((c) => c.shape)).toEqual(['square', 'square', 'square', 'cut']);
    near(turn(pointsOf(item)[0], 90), pointsOf(turned)[3]);
  });

  it('turns other angles into a polygon', () => {
    expect(rotate(rect({}), 30).kind).toBe('poly');
    expect(rotate(text({ angle: 350 }), 30)).toMatchObject({ kind: 'text', angle: 20 });
  });
});

describe('follow', () => {
  it('lands every point where KiCad left it', () => {
    const items: Item[] = [rect({ x: 3, y: 1 })];
    const moved = follow(items, [2, 1], { x: 50, y: 60, angle: 90, back: false });
    const [box] = moved.items;
    if (box.kind !== 'rect') throw new Error();
    // The rectangle was 1 mm right of the anchor; turned, it ends up 1 mm above.
    near([box.x + moved.origin[0], box.y + moved.origin[1]], [50, 59]);
  });
});

describe('resolve', () => {
  it('gives the rectangle the length of its text', () => {
    const label = text({});
    const box = rect({ height: 3, fit: { text: label.id, margin: 0.5 } });
    expect(resolve([box, label], metricOf)[0]).toMatchObject({ width: 5, height: 3 });
    expect(resolve([box, { ...label, angle: 90 }], metricOf)[0]).toMatchObject({ width: 1, height: 5 });
    expect(resolve([box], metricOf)[0]).toBe(box);
  });
});

describe('rotateAll', () => {
  const ids = (items: readonly Item[]) => items.map((item) => item.id);

  it('turns a shape and its text as one piece, and four quarters bring them back', () => {
    const name = text({ look: 'cut', x: 12, y: 3 });
    const items = [rect({ x: 12, y: 2, width: 8, height: 4 }), name];
    const once = rotateAll(items, ids(items), 90, metricOf);
    expect(once[0]).toMatchObject({ x: 12, y: 2, width: 4, height: 8 });
    expect(once[1]).toMatchObject({ x: 13, y: 2, angle: 90 });
    const back = [90, 90, 90].reduce((all, angle) => rotateAll(all, ids(all), angle, metricOf), once);
    expect(back).toEqual(items);
  });

  it('leaves the rest alone, and a shape without its text stops following it', () => {
    const name = text({});
    const shape = rect({ width: 5, height: 2, fit: { text: name.id, margin: 0.5 } });
    const [turned, same] = rotateAll([shape, name], [shape.id], 90, metricOf);
    expect(same).toBe(name);
    expect(turned).toMatchObject({ width: 2, height: 5, fit: null });
    expect(rotateAll([shape, name], [shape.id, name.id], 90, metricOf)[0]).toMatchObject({ fit: shape.fit });
  });
});

describe('mirror', () => {
  const corners: Corner[] = [{ shape: 'cut', size: 1, angle: 30 }, { shape: 'round', size: 0.5, angle: 45 }, square, square];
  const sorted = (points: readonly Point[]) => [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  it('draws each shape as seen in a mirror, cut corners included', () => {
    for (const item of [rect({ x: 3, y: 1, width: 8, height: 5, corners }), { ...poly(SQUARE), corners }]) {
      for (const axis of ['x', 'y'] as const) {
        const before = outline(pointsOf(item), item.corners).map(([x, y]): Point => (axis === 'x' ? [4 - x, y] : [x, 4 - y]));
        const after = mirror(item, axis, 2) as typeof item;
        const drawn = sorted(outline(pointsOf(after), after.corners));
        sorted(before).forEach((point, i) => near(point, drawn[i]));
      }
    }
  });

  it('keeps texts readable, and twice brings everything back', () => {
    expect(mirror(text({ x: 5, angle: 0 }), 'x')).toMatchObject({ x: -5, angle: 0 });
    expect(mirror(text({ angle: 30 }), 'x')).toMatchObject({ angle: 330 });
    expect(mirror(text({ angle: 90 }), 'x')).toMatchObject({ angle: 90 });
    const items: Item[] = [rect({ x: 2, width: 4, corners }), line([[0, 0], [3, 1]]), text({ x: 6, angle: 30 }), { ...poly(SQUARE), turned: 30 }];
    const ids = items.map((item) => item.id);
    const once = mirrorAll(items, ids, 'x', metricOf);
    expect(once[3]).toMatchObject({ turned: 330 });
    expect(once).not.toEqual(items);
    mirrorAll(once, ids, 'x', metricOf).forEach((item, i) => pointsOf(item).forEach((p, n) => near(p, pointsOf(items[i])[n])));
  });

  it('mirrors what is chosen around its own middle, and leaves the rest', () => {
    const wedge = poly([[10, 0], [13, 0], [13, 1]]);
    const other = rect({});
    const [mirrored, same] = mirrorAll([wedge, other], [wedge.id], 'x', metricOf);
    expect(pointsOf(mirrored)).toEqual([[13, 0], [10, 0], [10, 1]]);
    expect(same).toBe(other);
  });
});

describe('crowded', () => {
  const small = rect({ width: 3, height: 2 });
  const large = rect({ width: 6, height: 2 });

  it('finds texts wider than their shape', () => {
    const label = text({ look: 'cut' });
    expect(crowded([small, label], metricOf).has(label.id)).toBe(true);
    expect(crowded([large, label], metricOf).size).toBe(0);
    expect(crowded([label], metricOf).size).toBe(0);
  });

  it('does not count the space around tilted texts', () => {
    const label = text({ look: 'cut', angle: 45 });
    const parallel = text({ look: 'cut', angle: 45, x: 1, y: 1 });
    expect(crowded([label, parallel], metricOf).size).toBe(0);
    expect(crowded([rotate(small, 45), label], metricOf).size).toBe(1);
    expect(crowded([rotate(large, 45), label], metricOf).size).toBe(0);
  });

  it('finds texts over a separator or another text', () => {
    const label = text({ look: 'cut' });
    const separator = rect({ x: 1.5, width: 0.3, height: 1.5, fill: 'cut' });
    expect(crowded([large, separator, label], metricOf).size).toBe(1);
    expect(crowded([label, text({ x: 3 })], metricOf).size).toBe(2);
    // A cut that holds the text is a window, not a collision.
    expect(crowded([large, rect({ width: 5, height: 1.5, fill: 'cut' }), label], metricOf).size).toBe(0);
  });
});

describe('sides', () => {
  it('measures and places by length and angle', () => {
    expect(sideLength([0, 0], [3, 4])).toBe(5);
    expect(sideAngle([0, 0], [1, -1])).toBeCloseTo(45);
    near(pointAt([0, 0], 5, 45), [3.5355, -3.5355]);
    expect(sideAngle([2, 2], pointAt([2, 2], 3, 250))).toBeCloseTo(250, 2);
  });

  it('changes a side by moving only its second point', () => {
    expect(withSide(SQUARE, 0, 6)).toEqual([[0, 0], [6, 0], [10, 4], [0, 4]]);
    expect(withSide(SQUARE, 3, 2, 90)).toEqual([[0, 2], [10, 0], [10, 4], [0, 4]]);
  });
});

describe('corner angles', () => {
  const reversed = [...SQUARE].reverse();
  const ell: Point[] = [[0, 0], [6, 0], [6, 6], [4, 6], [4, 2], [0, 2]];

  it('measures inside the shape, whichever way it was drawn', () => {
    for (const points of [SQUARE, reversed]) points.forEach((_, i) => expect(cornerAngle(points, i, true)).toBeCloseTo(90));
    expect(cornerAngle(ell, 4, true)).toBeCloseTo(270);
    expect(cornerAngle([...ell].reverse(), 1, true)).toBeCloseTo(270);
  });

  it('turns only the next side and keeps its length', () => {
    for (const points of [SQUARE, reversed]) {
      const moved = withCornerAngle(points, 1, 60, true);
      expect(cornerAngle(moved, 1, true)).toBeCloseTo(60, 1);
      expect(sideLength(moved[1], moved[2])).toBeCloseTo(sideLength(points[1], points[2]), 3);
      expect([moved[0], moved[1], moved[3]]).toEqual([points[0], points[1], points[3]]);
    }
  });

  it('has none at the ends of a line', () => {
    const path: Point[] = [[0, 0], [5, 0], [5, 5]];
    expect([0, 1, 2].map((i) => cornerAngle(path, i, false))).toEqual([null, 90, null]);
    expect(cornerAngle(withCornerAngle(path, 1, 135, false), 1, false)).toBeCloseTo(135, 1);
  });

  it('tilts a side without turning it around', () => {
    expect(SQUARE.map((p, i) => sideTilt(p, SQUARE[(i + 1) % 4]))).toEqual([0, 90, 0, 90]);
    near(withTilt(SQUARE, 2, 0)[3], [0, 4]);
    // The bottom side goes to the left: with 10 degrees its tip goes down.
    const moved = withTilt(SQUARE, 2, 10);
    expect(moved[3][0]).toBeLessThan(1);
    expect(moved[3][1]).toBeGreaterThan(4);
    expect(sideTilt(moved[2], moved[3])).toBeCloseTo(10, 1);
  });

  it('knows the largest chamfer and fillet that fit', () => {
    expect(cornerLimit(SQUARE, 0, { ...square, shape: 'round' })).toBeCloseTo(2);
    expect(cornerLimit(SQUARE, 0, { ...square, shape: 'cut' })).toBeCloseTo(2);
    near(outline(SQUARE, [{ shape: 'cut', size: 2, angle: 45 }, square, square, square])[0], [0, 2]);
  });
});

describe('points', () => {
  const marked: Corner[] = [{ shape: 'round', size: 1, angle: 45 }, square, square, square];

  it('makes a rectangle a polygon when it gets a point, and keeps its corners', () => {
    const shape = addPoint(rect({ x: 5, y: 2, width: 10, height: 4, corners: marked }), 1, 1.5);
    expect(shape).toMatchObject({ kind: 'poly', points: [[0, 0], [10, 0], [10, 1.5], [10, 4], [0, 4]] });
    expect(shape.kind === 'poly' && shape.corners.map((c) => c.shape)).toEqual(['round', 'square', 'square', 'square', 'square']);
  });

  it('adds one on the side that closes the shape', () => {
    expect(addPoint(poly(SQUARE), 3, 1).points.at(-1)).toEqual([0, 3]);
  });

  it('removes a point with its corner, down to the smallest shape', () => {
    const shape = removePoint({ ...poly(SQUARE), corners: marked }, 0);
    expect(shape).toMatchObject({ points: SQUARE.slice(1), corners: [square, square, square] });
    expect(canRemovePoint(shape)).toBe(false);
    expect(canRemovePoint(line([[0, 0], [1, 0]]))).toBe(false);
  });
});

describe('rounding a corner on the drawing', () => {
  it('follows the pointer from the corner to the middle of its arc', () => {
    const way = cornerWay(SQUARE, 0)!;
    near([way.x, way.y], [Math.SQRT1_2, Math.SQRT1_2]);
    const round2: Corner = { shape: 'round', size: 2, angle: 45 };
    const path = outline(SQUARE, [round2, square, square, square]);
    const closest = Math.min(...path.map((p) => Math.hypot(p[0], p[1])));
    expect(2 * cornerDepth(way.half, 'round')).toBeCloseTo(closest, 1);
    expect(cornerWay([[0, 0], [5, 0], [10, 0]], 1)).toBeNull();
  });

  it('turns a square corner into a round one, up to what fits, and back with 0', () => {
    const shape = poly(SQUARE);
    expect(withCornerSize(shape, [0], 1.5).corners.map((c) => c.shape)).toEqual(['round', 'square', 'square', 'square']);
    expect(withCornerSize(shape, [0], 99).corners[0].size).toBeLessThanOrEqual(4);
    const cut = { ...shape, corners: shape.corners.map((c): Corner => ({ ...c, shape: 'cut' })) };
    expect(withCornerSize(cut, [0, 1], 0.5).corners.map((c) => [c.shape, c.size])).toEqual([['cut', 0.5], ['cut', 0.5], ['cut', 1], ['cut', 1]]);
    expect(withCornerSize(cut, [2], 0).corners[2].shape).toBe('square');
  });
});

describe('constrain', () => {
  it('uses the typed measures and takes the rest from the pointer', () => {
    expect(constrain([1, 1], [-4, 3], true, [8, null])).toEqual([-7, 3]);
    near(constrain([0, 0], [3, -3], false, [10, null]), [10 * Math.SQRT1_2, -10 * Math.SQRT1_2]);
    near(constrain([0, 0], [5, 0], false, [null, 90]), [0, -5]);
  });
});

describe('turned', () => {
  it('keeps how much a shape turned, from 0 to 360', () => {
    const shape = rotate(rotate(rect({ width: 4, height: 2 }), 30), 90);
    expect(shape).toMatchObject({ kind: 'poly', turned: 120 });
    expect(rotate(shape, -120)).toMatchObject({ turned: undefined });
    expect(rotate(rect({}), -90)).toMatchObject({ kind: 'rect', turned: 270 });
    expect(rotate(text({ angle: 350 }), 20)).not.toHaveProperty('turned');
  });
});

describe('selection box', () => {
  it('needs the whole shape inside, or only a touch', () => {
    expect(isInside(SQUARE, [-1, -1, 11, 5])).toBe(true);
    expect(isInside(SQUARE, [-1, -1, 9, 5])).toBe(false);
    expect(touches(SQUARE, true, [9, 1, 20, 2])).toBe(true);
    expect(touches(SQUARE, true, [11, 1, 20, 2])).toBe(false);
  });

  it('touches a shape from inside, but not the corner its box leaves empty', () => {
    const triangle: Point[] = [[0, 0], [10, 0], [0, 10]];
    expect(touches(triangle, true, [1, 1, 2, 2])).toBe(true);
    expect(touches(triangle, true, [8, 8, 9, 9])).toBe(false);
  });

  it('crosses a line without reaching its ends', () => {
    const path: Point[] = [[0, 0], [10, 10], [20, 10]];
    expect(touches(path, false, [4, 0, 6, 20])).toBe(true);
    expect(touches(path, false, [6, 0, 8, 4])).toBe(false);
    // The segment that would close the line does not exist.
    expect(touches(path, false, [12, 5, 13, 7])).toBe(false);
  });
});

describe('groups', () => {
  it('brings the whole group, and keeps it when a rectangle becomes a polygon', () => {
    const items: Item[] = [rect({ id: 'a', group: 'g' }), text({ id: 'b', group: 'g' }), rect({ id: 'c' })];
    expect(groupOf('b', items)).toEqual(['a', 'b']);
    expect(groupOf('c', items)).toEqual(['c']);
    expect(addPoint(rect({ group: 'g' }), 0, 0.5).group).toBe('g');
    expect(items.map((item) => rotate(item, 30).group)).toEqual(['g', 'g', undefined]);
  });
});

describe('stepsOf', () => {
  it('keeps the order, and cuts only what is marked', () => {
    const steps = stepsOf(
      [rect({}), rect({ fill: 'cut' }), poly(SQUARE), text({ look: 'boxed' }), text({ look: 'cut' }), text({ text: ' ' })],
      metricOf,
    );
    expect(steps.map((s) => [s.kind, s.add])).toEqual([
      ['area', true], ['area', false], ['area', true], ['area', true], ['text', false], ['text', false],
    ]);
  });
});

describe('resizing a text', () => {
  const metric = { path: 'M-1.5 0.5L2 -0.5Z', bounds: [-4, -1, 4, 1] as const, cap: 2 };
  const item = text({ x: 10, y: 5, size: 2, look: 'plain', margin: 0 });
  const boxed = (value: typeof item) => textBox(value, scaleMetric(metric, value.size / 2));
  const expectPoint = (a: Point, b: Point) => a.forEach((value, i) => expect(value).toBeCloseTo(b[i], 3));

  it('follows a corner and leaves the opposite one in place', () => {
    const bigger = resizeText(item, metric, 2, false, [18, 7], 0.1);
    expect(bigger.size).toBe(3);
    expectPoint(boxed(bigger)[0], boxed(item)[0]);
    expectPoint(boxed(bigger)[2], [18, 7]);
  });

  it('keeps the space around it, also when it is turned', () => {
    const turned = { ...item, margin: 0.5, angle: 90 };
    const [corner, , opposite] = boxed(turned);
    const resized = resizeText(turned, metric, 0, false, [corner[0] - 1, corner[1] + 4], 0.1);
    expect(resized.size).toBeGreaterThan(2);
    expectPoint(boxed(resized)[2], opposite);
  });

  it('follows the middle of a side', () => {
    const taller = resizeText(item, metric, 0, true, [99, 2], 0.1);
    expect(taller.size).toBe(4);
    expectPoint(boxed(taller)[2], [18, 6]);
    expect(boxed(taller)[0][1]).toBeCloseTo(2, 3);
  });

  it('stops at the smallest height, even past the other side', () => {
    expect(resizeText(item, metric, 2, false, [0, 0], 0.1).size).toBe(0.3);
  });

  it('scales the drawing of the letters', () => {
    expect(scaleMetric(metric, 2)).toEqual({ path: 'M-3 1L4 -1Z', bounds: [-8, -2, 8, 2], cap: 4 });
  });
});
