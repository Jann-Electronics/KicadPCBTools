import { FieldSolver } from './field-solver';
import { Layer, Profile } from './profile';
import { review } from './review';

const STACKUP: Layer[] = [
  { id: 'BL_F_Cu', name: 'F.Cu', kind: 'copper', material: '', thickness: 0.035, er: null },
  { id: 'd', name: 'Core', kind: 'core', material: '', thickness: 0.2, er: 4.4 },
  { id: 'BL_B_Cu', name: 'B.Cu', kind: 'copper', material: '', thickness: 0.035, er: null },
];
const LINE = { used: true, above: '', below: 'BL_B_Cu', width: 0.3, gap: 0.15, ground: null, etch: 0, mask: false, c1: null, c2: null, flipped: false };
const PROFILE: Profile = {
  id: 'p', name: 'RF', type: 'single', coplanar: false, target: 50, tolerance: 10, layer: 'BL_F_Cu', netClass: 'RF', setClearance: false,
  lines: { BL_F_Cu: LINE, BL_B_Cu: { ...LINE, used: false } },
};

describe('review of the impedance profiles', () => {
  const run = async (ohms: number, trackWidth: number, routed: number, profile = PROFILE) => {
    FieldSolver.prototype.impedance = async () => ohms;
    const answers: Record<string, unknown> = {
      saved: { stackup: STACKUP.map((l) => ({ ...l, thickness: l.thickness * (1 + ohms / 1000) })), classes: [{ name: 'RF', trackWidth, pairWidth: null, pairGap: null, clearance: null }], profiles: [profile] },
      tracks: [{ layer: 'BL_F_Cu', width: routed, gap: null, count: 3, length: 1, locked: 0, tuned: 0 }],
    };
    return (await review({ call: async (_: string, command: string) => answers[command] } as never)).map(({ text }) => text);
  };

  it('finds the tracks, the class and the stackup that no longer match', async () => {
    expect(await run(51, 0.3, 0.3)).toEqual([]);
    expect(await run(52, 0.3, 0.2)).toEqual(['3 tracks do not have the width or gap of RF.']);
    expect(await run(53, 0.25, 0.3)).toEqual(['The net class has other values than RF.']);
    expect(await run(61, 0.3, 0.3)).toEqual(['With this stackup, RF gives 61.0 Ω.']);
  });

  it('says nothing of a profile that was not applied', async () => {
    expect(await run(62, 0.25, 0.2, { ...PROFILE, netClass: '' })).toEqual([]);
  });
});
