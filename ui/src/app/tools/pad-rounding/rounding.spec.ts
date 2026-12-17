import { isIncluded, newRadius, Options, Pad } from './rounding';

const pad = (change: Partial<Pad> = {}): Pad => ({
  id: 'p', kind: 'smd', corners: 'square', x: 0, y: 0, width: 1, height: 0.5, radius: 0, angle: 0, front: true, back: false,
  ...change,
});
const options = (change: Partial<Options> = {}): Options => ({
  ratio: 0.25, max_radius: 0.25, smd: true, through: false, rounded: false, ...change,
});

describe('newRadius', () => {
  it('uses the shorter side and stops at the largest radius', () => {
    expect(newRadius(pad(), options())).toBeCloseTo(0.125);
    expect(newRadius(pad({ width: 6, height: 5 }), options())).toBeCloseTo(0.25);
    expect(newRadius(pad({ width: 6, height: 5 }), options({ max_radius: null }))).toBeCloseTo(1.25);
  });

  it('is null when the pad already has those corners', () => {
    expect(newRadius(pad({ corners: 'round', radius: 0.125 }), options())).toBeNull();
    expect(newRadius(pad(), options({ ratio: 0 }))).toBeNull();
    // 0.25 / 8 = 0.03125, which is stored as 0.0312.
    expect(newRadius(pad({ corners: 'round', width: 8, height: 8, radius: 8 * 0.0312 }), options())).toBeNull();
  });

  it('makes rounded pads square again with 0', () => {
    expect(newRadius(pad({ corners: 'round', radius: 0.125 }), options({ ratio: 0 }))).toBe(0);
  });
});

describe('isIncluded', () => {
  it('follows the kinds of pad chosen', () => {
    expect(isIncluded(pad(), options())).toBe(true);
    expect(isIncluded(pad({ kind: 'through' }), options())).toBe(false);
    expect(isIncluded(pad({ corners: 'round' }), options())).toBe(false);
    expect(isIncluded(pad({ corners: 'round' }), options({ rounded: true }))).toBe(true);
    expect(isIncluded(pad({ kind: 'through', corners: 'round' }), options({ rounded: true }))).toBe(false);
    expect(isIncluded(pad({ kind: '', corners: '' }), options({ through: true, rounded: true }))).toBe(false);
  });
});
