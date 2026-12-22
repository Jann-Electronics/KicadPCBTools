import { boxOf } from './design';
import { readPath } from './svg-path';

const SAME = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
const read = (d: string, matrix = SAME) => readPath(d, matrix, 0.001);
const rounded = (points: readonly (readonly [number, number])[]) => points.map((p) => p.map((v) => Math.round(v * 100) / 100));

describe('readPath', () => {
  it('reads absolute and relative commands, also without repeating the letter', () => {
    expect(read('M1 1 L4 1 4 3 H1 Z')).toEqual([{ points: [[1, 1], [4, 1], [4, 3], [1, 3]], closed: true }]);
    expect(read('m1,1 3,0 0,2h-3z')).toEqual([{ points: [[1, 1], [4, 1], [4, 3], [1, 3]], closed: true }]);
  });

  it('reads numbers written together', () => {
    expect(read('M.5.5-1-2e0L10-5')[0].points).toEqual([[0.5, 0.5], [-1, -2], [10, -5]]);
    expect(rounded(read('M0 0a5 5 0 1110 0')[0].points).at(-1)).toEqual([10, 0]);
  });

  it('starts again from the last start after closing', () => {
    const [, second] = read('M2 2h4v4z l-1 -1');
    expect(second).toEqual({ points: [[2, 2], [1, 1]], closed: false });
  });

  it('draws arcs and curves where they go', () => {
    const [circle] = read('M0 5a5 5 0 1 1 10 0a5 5 0 1 1 -10 0z');
    expect(rounded([boxOf(circle.points).slice(0, 2) as any, boxOf(circle.points).slice(2) as any])).toEqual([[0, 0], [10, 10]]);
    expect(circle.points.every(([x, y]) => Math.abs(Math.hypot(x - 5, y - 5) - 5) < 0.003)).toBe(true);
    const middle = (d: string) => rounded(read(d)[0].points)[Math.floor(read(d)[0].points.length / 2)];
    expect(middle('M0 0Q5 10 10 0')).toEqual(middle('M0 0C3.3333 6.6667 6.6667 6.6667 10 0'));
    // S and T continue the previous curve, to the other side.
    expect(boxOf(read('M0 0Q5 10 10 0T20 0')[0].points)[1]).toBeCloseTo(-5, 1);
    expect(boxOf(read('M0 0C0 8 10 8 10 0S20 -8 20 0')[0].points)[1]).toBeCloseTo(-6, 1);
  });

  it('moves it with the matrix, and stops at what is wrong', () => {
    expect(read('M1 1L2 1', { a: 2, b: 0, c: 0, d: 3, e: 10, f: 0 })[0].points).toEqual([[12, 3], [14, 3]]);
    expect(read('M0 0L5 5L6 oops 9 9')[0].points).toEqual([[0, 0], [5, 5]]);
    expect(read('L5 5')).toEqual([]);
  });
});
