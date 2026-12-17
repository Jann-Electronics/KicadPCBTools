import { findBetween, findGap, GAPS } from './field-solver';
import { copperLayers, cutOf, Layer, lineOn, Line, Profile } from './profile';
import solver from './solver.js';

const layer = (id: string, kind: Layer['kind'], thickness: number, er: number | null = null): Layer => ({
  id, name: id, kind, material: '', thickness, er,
});

/** JLC04161H-7628, the template of the original calculator. */
const FOUR_LAYERS = [
  layer('F.Mask', 'mask', 0.01524, 3.5),
  layer('F.Cu', 'copper', 0.035),
  layer('D1', 'prepreg', 0.2104, 4.4),
  layer('In1.Cu', 'copper', 0.0152),
  layer('D2', 'core', 1.065, 4.6),
  layer('In2.Cu', 'copper', 0.0152),
  layer('D3', 'prepreg', 0.2104, 4.4),
  layer('B.Cu', 'copper', 0.035),
  layer('B.Mask', 'mask', 0.01524, 3.5),
];

function profile(change: Partial<Profile> = {}, id = 'F.Cu', line: Partial<Line> = {}): Profile {
  const base: Profile = {
    id: 'p', name: 'USB', type: 'pair', coplanar: true, target: 90, tolerance: 10,
    layer: id, netClass: '', setClearance: false, lines: {}, ...change,
  };
  const usb = { width: 0.17303, gap: 0.127, ground: 0.102 };
  return { ...base, lines: { [id]: { ...lineOn(base, id, FOUR_LAYERS), ...usb, ...line } } };
}

describe('cutOf', () => {
  it('gives the impedance of the original calculator', () => {
    const { section, structure } = cutOf(profile(), 'F.Cu', FOUR_LAYERS, 0.2);
    const { Z, Zcomm } = solver.compute(section, { precision: 'normal' });
    expect(structure).toBe('Microstrip, coplanar');
    expect(Z).toBeCloseTo(89.91, 1);
    expect(Zcomm).toBeCloseTo(36.02, 1);
  });

  it('gives the same on the other side of a symmetric board', () => {
    const top = cutOf(profile(), 'F.Cu', FOUR_LAYERS, 0.2);
    const bottom = cutOf(profile({}, 'B.Cu'), 'B.Cu', FOUR_LAYERS, 0.2);
    expect(bottom.mirrored).toBe(true);
    expect(bottom.section).toEqual(top.section);
  });

  it('takes the distance to ground from the net class, unless the profile has its own', () => {
    const clr = (ground: number | null) => cutOf(profile({}, 'F.Cu', { ground }), 'F.Cu', FOUR_LAYERS, 0.127).section.clr;
    expect([clr(null), clr(0.3)]).toEqual([0.127, 0.3]);
  });

  it('places an inner layer between its two references', () => {
    const { section, structure } = cutOf(profile({ type: 'single', coplanar: false }, 'In1.Cu'), 'In1.Cu', FOUR_LAYERS, 0.2);
    expect(structure).toBe('Stripline');
    expect(section.ys).toBeCloseTo(1.065);
    expect(section.slabs.map((s) => s.er)).toEqual([4.6, 4.4, 4.4]);
    expect(section.mask).toBeNull();
    expect(section.baseBottom).toBe(true);
    expect(section).not.toHaveProperty('gap');
  });

  it('keeps the solder mask as a sheet over a buried line', () => {
    const { section, structure } = cutOf(profile({}, 'In1.Cu', { above: '' }), 'In1.Cu', FOUR_LAYERS, 0.2);
    expect(structure).toBe('Embedded microstrip, coplanar');
    expect(section.slabs.length).toBe(5);
    expect(section.gndTop).toBe(false);
  });

  it('uses the mask thickness of the board until the profile has its own', () => {
    const mask = (line: Partial<Line>) => cutOf(profile({}, 'F.Cu', line), 'F.Cu', FOUR_LAYERS, 0.2).section.mask;
    expect(mask({})).toEqual({ er: 3.5, c1: 0.01524, c2: 0.01524 });
    expect(mask({ c2: 0.03 })).toEqual({ er: 3.5, c1: 0.01524, c2: 0.03 });
    expect(mask({ mask: false, c1: NaN })).toBeNull();
  });

  it('says what is wrong', () => {
    const cut = (line: Partial<Line>, stackup = FOUR_LAYERS) => () => cutOf(profile({}, 'F.Cu', line), 'F.Cu', stackup, 0.2);
    expect(cut({ width: NaN })).toThrow('width');
    expect(cut({ gap: 0 })).toThrow('gap');
    expect(cut({ above: '', below: '' })).toThrow('reference');
    expect(cut({ etch: 0.1 })).toThrow('etch');
    expect(cut({ c1: -0.01 })).toThrow('mask');
    expect(cut({}, FOUR_LAYERS.map((l) => (l.id === 'D1' ? { ...l, thickness: 0 } : l)))).toThrow('D1');
  });
});

/** Altium captures with 7628, T 0.035 and C1 = C2 = 0.01524. */
describe('against Altium', () => {
  const cases = [
    { type: 'single', coplanar: false, width: 0.35748, Z: 49.99 },
    { type: 'single', coplanar: true, width: 0.24748, Z: 49.98 },
    { type: 'pair', coplanar: false, width: 0.79459, Z: 50, Zcomm: 17.34 },
    { type: 'pair', coplanar: true, width: 0.72809, Z: 50, Zcomm: 17.14 },
  ] as const;
  for (const { type, coplanar, width, Z, ...common } of cases) {
    it(`${type}${coplanar ? ', coplanar' : ''}`, () => {
      const line = { width, gap: 0.127, ground: 0.127 };
      const { section } = cutOf(profile({ type, coplanar }, 'F.Cu', line), 'F.Cu', FOUR_LAYERS, 0.2);
      const solution = solver.compute(section, { precision: 'normal' });
      expect(Math.abs(solution.Z / Z - 1)).toBeLessThan(0.01);
      if ('Zcomm' in common) expect(Math.abs(solution.Zcomm! / common.Zcomm - 1)).toBeLessThan(0.01);
    });
  }
});

describe('findGap', () => {
  const { section } = cutOf(profile(), 'F.Cu', FOUR_LAYERS, 0.2);
  const impedanceAt = async (gap: number) => solver.compute({ ...section, gap }, { precision: 'normal' }).Z;

  it('finds the gap of the target impedance', async () => {
    expect(await findGap(await impedanceAt(0.127), impedanceAt)).toEqual({ gap: expect.closeTo(0.127, 3) });
  });

  it('gives what can be reached when no gap does', async () => {
    const limits = { lowest: await impedanceAt(GAPS.min), highest: await impedanceAt(GAPS.max) };
    expect(await findGap(300, impedanceAt)).toEqual(limits);
    expect(await findGap(10, impedanceAt)).toEqual(limits);
  });
});

describe('findBetween', () => {
  const { section } = cutOf(profile(), 'F.Cu', FOUR_LAYERS, 0.2);
  const impedanceAt = async (W1: number, gap: number) => solver.compute({ ...section, W1, gap }, { precision: 'normal' }).Z;

  it('finds the width that keeps two tracks where they are', async () => {
    expect(await findBetween(0.3, await impedanceAt(0.173, 0.127), impedanceAt)).toEqual({ width: expect.closeTo(0.173, 3) });
  });

  it('says what can be reached, and when nothing fits', async () => {
    expect(await findBetween(0.3, 300, impedanceAt)).toHaveProperty('highest');
    await expect(findBetween(0.1, 90, impedanceAt)).rejects.toThrow('too close');
  });
});

describe('lineOn', () => {
  it('uses the outer layers and the nearest planes by default', () => {
    const lines = copperLayers(FOUR_LAYERS).map((l) => lineOn({ ...profile(), lines: {} }, l.id, FOUR_LAYERS));
    expect(lines.map((l) => l.used)).toEqual([true, false, false, true]);
    expect(lines.map((l) => [l.above, l.below])).toEqual([
      ['', 'In1.Cu'], ['F.Cu', 'In2.Cu'], ['In1.Cu', 'B.Cu'], ['In2.Cu', ''],
    ]);
  });

  it('replaces a reference that is no longer on the board', () => {
    expect(lineOn(profile({}, 'F.Cu', { below: 'In7.Cu' }), 'F.Cu', FOUR_LAYERS).below).toBe('In1.Cu');
  });
});
