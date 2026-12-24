import { distance, distanceToSegment, Point } from '../../core/geometry';
import { drawPair, Drawing, openingsOf, placeAt } from './draw';
import { aligned } from './lines';
import { Place } from './pairs';

const PITCH = 0.4;
const place = (n: Point, p: Point, heading: Point | null = null): Place => ({ label: '', keys: [`${n}`, `${p}`], points: [n, p], layers: [3], parts: [0, 0], heading });
const J = place([0, -2.5], [0, 2.5]);
const U = place([20, -0.5], [20, 0.5]);

function check({ paths }: Pick<Drawing, 'paths'>, from: Place, to: Place | null) {
  const [n, p] = paths;
  [n, p].forEach((path, net) => {
    expect(distance(path[0], from.points[net])).toBeLessThan(1e-6);
    if (to) expect(distance(path[path.length - 1], to.points[net])).toBeLessThan(1e-6);
    for (let i = 1; i < path.length; i++) {
      const [x, y] = [Math.abs(path[i][0] - path[i - 1][0]), Math.abs(path[i][1] - path[i - 1][1])];
      expect(Math.min(x, y, Math.abs(x - y))).toBeLessThan(1e-6);
    }
  });
  for (const [one, other] of [[n, p], [p, n]]) {
    for (const point of one) for (let i = 1; i < other.length; i++) expect(distanceToSegment(point, other[i - 1], other[i])).toBeGreaterThan(PITCH - 1e-3);
  }
}

describe('drawPair', () => {
  it('goes from pads to pads with its gap, at 45 degrees', () => {
    const [drawing] = drawPair(J, [], U, PITCH);
    check(drawing, J, U);
    // The far pads come together at once, and the close ones at 45 degrees.
    expect(drawing.paths[0].length).toBe(5);
  });

  it('goes through the corners', () => {
    for (const corners of [[[8, 5]], [[6, -5], [12, 5]], [[6, 0], [6, 8], [14, 8]]] as Point[][]) {
      const [drawing] = drawPair(J, corners, U, PITCH);
      check(drawing, J, U);
      for (const corner of corners) {
        const near = Math.min(...drawing.paths[0].slice(1).map((point, i) => distanceToSegment(corner, drawing.paths[0][i], point)));
        expect(near).toBeLessThan(PITCH);
      }
    }
  });

  it('opens evenly even if the first corner is close', () => {
    const [drawing] = drawPair(J, [[5, 3.5], [14, 3.5]], U, PITCH);
    check(drawing, J, U);
    const [n, p] = drawing.paths;
    expect(Math.abs(n[1][0] - p[1][0])).toBeLessThan(0.3);
  });

  it('draws nothing until the pointer leaves the pads', () => {
    expect(drawPair(J, [[0.3, 0]], null, PITCH)).toEqual([]);
  });

  it('can be left half way', () => {
    const [{ paths }] = drawPair(J, [[8, 0]], null, PITCH);
    check({ paths }, J, null);
    expect(paths.map((path) => path[path.length - 1])).toEqual([[8, -0.2], [8, 0.2]]);
  });

  it('keeps N on its side whatever way the pads look', () => {
    const turned = place([10, 10], [12, 10]);
    check(drawPair(J, [[6, 14]], turned, PITCH)[0], J, turned);
    check(drawPair(turned, [[11, 14], [6, 14]], J, PITCH)[0], turned, J);
  });

  it('leaves the pads through an opening that is free, even if it closes after the corner', () => {
    // A pad between both, up to x = 2.6: only those that close later are free.
    const isFree = (paths: Point[][]) => paths.every((path) => path.every(([x, y], i) => !i || x > 2.6 - 1e-6 || Math.abs(y) > 1.5));
    const pads = { ...J, open: openingsOf(J, PITCH).map(isFree) };
    expect(isFree(drawPair(J, [[2.6, 0]], null, PITCH)[0].paths)).toBe(false);
    for (const far of [2.6, 3.5, 8]) {
      const free = drawPair(pads, [[far, 0]], null, PITCH).filter(({ paths }) => isFree(paths));
      expect(free.length).toBeGreaterThan(0);
      check(free[0], J, null);
    }
    check(drawPair(pads, [], U, PITCH)[0], J, U);
    expect(drawPair(pads, [], U, PITCH).some(({ paths }) => isFree(paths))).toBe(true);
  });

  it('offers other paths between the same corners', () => {
    const options = drawPair(J, [[8, 5]], U, PITCH);
    options.forEach((drawing) => check(drawing, J, U));
    expect(new Set(options.map(({ form }) => form)).size).toBe(options.length);
    expect(options.length).toBeGreaterThan(drawPair(J, [[8, 5]], U, PITCH, false).length);
  });

  it('goes on from tracks that are already together', () => {
    const tips = place([5, -0.2], [5, 0.2], [1, 0]);
    const [drawing] = drawPair(tips, [], U, PITCH);
    check(drawing, tips, U);
    expect(drawing.paths[0][1][1]).toBeCloseTo(-0.2);
  });
});

it('aligns what is almost straight or diagonal', () => {
  expect(aligned([0, 0], [5, 0.1], 0.2)).toEqual([5, 0]);
  expect(aligned([0, 0], [4, 4.1], 0.2)[0]).toBeCloseTo(4.05);
  expect(aligned([0, 0], [5, 2], 0.2)).toEqual([5, 2]);
});

it('finds the pads under the pointer', () => {
  expect(placeAt([J, U], [19.8, 0], 0.5)).toBe(U);
  expect(placeAt([J, U], [10, 0], 0.5)).toBeNull();
});
