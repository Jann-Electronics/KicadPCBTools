import { Point } from '../../core/geometry';
import { stepsOf } from './artwork';
import { art, flip, mirror, resizeArt, ringsOf, rotate, text } from './design';

/** A triangle with its square corner at the bottom left. */
const RINGS: Point[][] = [[[-0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]];
const logo = art({ name: 'logo', rings: RINGS, width: 4, height: 2, x: 10, y: 5 });
const metricOf = () => ({ path: '', bounds: null, cap: 1 });

describe('Imported drawing', () => {
  it('is drawn with its place, size and angle', () => {
    expect(ringsOf(logo)).toEqual([[[8, 4], [12, 6], [8, 6]]]);
    expect(ringsOf(rotate(logo, 90, [10, 5]) as typeof logo)).toEqual([[[9, 7], [11, 3], [11, 7]]]);
  });

  it('is mirrored when asked, but still reads right on the other side', () => {
    expect(ringsOf(mirror(logo, 'x', 10) as typeof logo)).toEqual([[[12, 4], [8, 6], [12, 6]]]);
    expect(ringsOf(flip(logo) as typeof logo)).toEqual([[[-12, 4], [-8, 6], [-12, 6]]]);
    expect(flip({ ...logo, turned: 30 })).toMatchObject({ x: -10, turned: 330 });
    expect(flip(text({ x: 3, angle: 0 }))).toMatchObject({ x: -3, angle: 0 });
  });

  it('keeps its proportions when a size is typed', () => {
    expect(resizeArt(logo, 0, 10)).toMatchObject({ width: 10, height: 5 });
    expect(resizeArt(logo, 1, 1)).toMatchObject({ width: 2, height: 1 });
  });

  it('prints its box around it when inverted, and can be cut out', () => {
    const [step] = stepsOf([{ ...logo, inverted: true, fill: 'cut' }], metricOf);
    expect(step).toMatchObject({ kind: 'area', add: false, rings: [[[8, 4], [12, 4], [12, 6], [8, 6]], [[8, 4], [12, 6], [8, 6]]] });
  });
});
