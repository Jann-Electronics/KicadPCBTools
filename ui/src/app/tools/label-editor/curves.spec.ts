import { Point } from '../../core/geometry';
import {
  addPoint, boxOf, bulgeOf, crowded, curveOf, ellipse, isByCurve, line, Metric, mirror, pathOf, pointsOf, poly, rect, removePoint, resolve, rotate, scale, Shape, text, withCurve,
} from './design';
import { READY_SHAPES } from './ready-shapes';

const near = (a: readonly number[], b: readonly number[], digits = 2) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], digits));
const METRIC: Metric = { path: '', bounds: [-2, -0.5, 2, 0.5], cap: 1 };
const metricOf = () => METRIC;

describe('curved sides', () => {
  const box = rect({ x: 5, y: 2, width: 10, height: 4 });

  it('makes half a circle when it curves half its length, outwards', () => {
    const round = withCurve(box, 1, 2);
    expect(round.kind).toBe('poly');
    near(boxOf(pathOf(round)), [0, 0, 12, 4], 6);
    pathOf(round).filter(([x]) => x > 10.001).forEach(([x, y]) => expect(Math.hypot(x - 10, y - 2)).toBeCloseTo(2, 4));
    expect(curveOf(round, 1)).toBe(2);
    near(boxOf(pathOf(withCurve(box, 1, -1))), [0, 0, 10, 4]);
    expect(withCurve(round, 1, 0)).not.toMatchObject({ bulges: expect.anything() });
  });

  it('keeps the drawing when it is turned four times or mirrored twice', () => {
    const shape = withCurve(line([[0, 0], [4, 0], [4, 3]]), 0, 1);
    let turned: Shape = shape;
    for (let i = 0; i < 4; i++) turned = rotate(turned, 90) as Shape;
    expect(pathOf(turned)).toEqual(pathOf(shape));
    const mirrored = mirror(shape, 'x') as Shape;
    pathOf(mirrored).forEach(([x, y], i) => near([-x, y], pathOf(shape)[i], 6));
    expect(pathOf(mirror(mirrored, 'x') as Shape)).toEqual(pathOf(shape));
  });

  it('shares the arc with a new point, and goes straight when a point is removed', () => {
    const shape = withCurve(box, 0, 3);
    const more = addPoint(shape, 0, 2.5);
    expect(more.points).toHaveLength(5);
    near(boxOf(pathOf(more)), boxOf(pathOf(shape)), 2);
    const less = removePoint(more, 1);
    expect(less.points).toHaveLength(4);
    expect(less.bulges).toBeUndefined();
  });

  it('leaves the corners of an arc square', () => {
    const shape = withCurve({ ...box, corners: box.corners.map((c) => ({ ...c, shape: 'round' as const })) }, 0, 1);
    expect([0, 1, 2, 3].map((i) => isByCurve(shape, i))).toEqual([true, true, false, false]);
    expect(bulgeOf(shape, 0)).toBeCloseTo(0.2);
    expect(pathOf(shape)).toContainEqual([0, 0]);
  });
});

describe('ellipse', () => {
  it('keeps its sizes at any angle', () => {
    const turned = rotate(rotate(ellipse({ width: 6, height: 2 }), 30), 60) as Shape;
    near(boxOf(pathOf(turned)), [-1, -3, 1, 3]);
    near(boxOf(pointsOf(turned)), [-1, -3, 1, 3]);
    expect(turned).toMatchObject({ width: 6, height: 2, turned: 90 });
  });

  it('gets the width that leaves its text inside', () => {
    const inside = text({ id: 't', look: 'cut' });
    const shape = ellipse({ height: 3, fit: { text: 't', margin: 0.3 } });
    const items = resolve([shape, inside], metricOf);
    expect(items[0]).toMatchObject({ height: 3, width: expect.closeTo(4.6 / Math.sqrt(1 - 1 / 9), 3) });
    expect(crowded(items, metricOf).size).toBe(0);
    expect(crowded([ellipse({ width: 4, height: 3 }), inside], metricOf).size).toBe(1);
  });
});

describe('ready shapes', () => {
  it('fill their box without leaving it, and scale with their proportions', () => {
    const box = rect({ x: 1, y: 1, width: 2, height: 2 });
    for (const { name, make } of READY_SHAPES) {
      const shape = make(box) as Shape;
      const [x0, y0, x1, y1] = boxOf(pathOf(shape));
      expect(x0 >= -0.001 && y0 >= -0.001 && x1 <= 2.001 && y1 <= 2.001, name).toBe(true);
      // The arms of a star do not reach the bottom of its box.
      expect(Math.max(x1 - x0, y1 - y0), name).toBeGreaterThan(1.9);
    }
    const half = READY_SHAPES.find((s) => s.name === 'Half circle')!.make(box) as Shape;
    near(boxOf(pathOf(half)), [0, 0.5, 2, 1.5]);
    pathOf(half).filter(([, y]) => y < 1.499).forEach(([x, y]) => expect(Math.hypot(x - 1, y - 1.5)).toBeCloseTo(1, 3));
  });

  it('scale around their center', () => {
    const points: Point[] = [[0, 0], [4, 0], [4, 2]];
    near(boxOf(scale(poly(points), 2).points), [-2, -1, 6, 3]);
  });
});
