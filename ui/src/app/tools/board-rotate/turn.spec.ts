import { angleFor, Contents, nearestLevel, normalize, notesFor, sameAngle, Side, tidy } from './turn';

const facing = (out: number): Side => ({ from: [0, 0], to: [1, 0], length: 1, out });
const NOTHING: Contents = {
  tuningPatterns: 0, tiltedTextBoxes: 0, tables: 0, barcodes: 0, points: 0, images: 0, textBoxes: 0, hatches: 0,
  footprintExtras: 0, zones: 0, exclusions: 0,
};

describe('angles', () => {
  it('keeps them between -180 and 180', () => {
    expect([270, -270, 180, -180, 720].map(normalize)).toEqual([-90, 90, 180, 180, 0]);
    expect(sameAngle(180, -180)).toBe(true);
  });

  it('removes the rounding of the outline, but not a real angle', () => {
    expect(tidy(59.9999)).toBe(60);
    expect(tidy(22.5004)).toBe(22.5);
    expect(tidy(29.9546)).toBe(29.9546);
  });
});

describe('levelling a side', () => {
  it('turns the side to where it was asked', () => {
    expect(angleFor(facing(30), 'top', 0)).toBe(60);
    expect(angleFor(facing(30), 'bottom', 0)).toBe(-120);
    expect(angleFor(facing(30), 'right', 0)).toBe(-30);
    expect(angleFor(facing(30), 'left', 0)).toBe(150);
  });

  it('counts from where the board already is', () => {
    expect(angleFor(facing(30), 'top', 60)).toBe(120);
  });

  it('starts with the shortest turn', () => {
    const levels = [30, -30, 150, -150, 0, 180].map((out) => nearestLevel(facing(out)));
    expect(levels).toEqual(['top', 'bottom', 'top', 'bottom', 'top', 'top']);
  });
});

it('warns only about what the board has', () => {
  expect(notesFor(NOTHING)).toEqual([]);
  expect(notesFor({ ...NOTHING, zones: 1, tables: 2, points: 1, hatches: 1 })).toEqual([
    '1 shape will lose the hatch fill, and going back home does not restore it.',
    '1 zone will lose the lock or the hatch smoothing.',
    '2 tables will stay in place.',
    '1 reference point will stay in place, also inside components.',
  ]);
});
