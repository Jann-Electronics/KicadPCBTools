import { Point, touchesBox } from './geometry';

describe('touchesBox', () => {
  const box: [Point, Point] = [[10, 10], [0, 0]];

  it('takes a path that ends in it or only crosses it', () => {
    expect(touchesBox([[5, 5], [50, 5]], box)).toBe(true);
    expect(touchesBox([[-5, 5], [50, 5]], box)).toBe(true);
    expect(touchesBox([[-20, 30], [-5, 5], [5, 15], [5, 5]], box)).toBe(true);
  });

  it('leaves out one that passes by', () => {
    expect(touchesBox([[-5, 11], [50, 11]], box)).toBe(false);
    expect(touchesBox([[0, 15], [15, 0.1], [30, 0]], [[0, 0], [5, 5]])).toBe(false);
  });
});
