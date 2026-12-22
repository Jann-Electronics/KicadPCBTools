import { Losses, lossWarnings } from './losses';

describe('lossWarnings', () => {
  const losses: Losses = {
    a: { reference: 'U1', kinds: ['group'] },
    b: { reference: 'J1', kinds: ['group', 'dimension'] },
    c: { reference: 'R1', kinds: ['hatch'] },
  };

  it('names only the components that change', () => {
    expect(lossWarnings(['x'], losses)).toEqual([]);
    const [groups, dimensions, ...rest] = lossWarnings(['a', 'a', 'b'], losses);
    expect(groups).toContain('inside J1, U1 will');
    expect(dimensions).toContain('inside J1 will be deleted');
    expect(rest).toEqual([]);
  });

  it('shortens a long list', () => {
    const many = Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((i) => [`${i}`, { reference: `U${i}`, kinds: ['hatch' as const] }]));
    expect(lossWarnings(Object.keys(many), many)[0]).toContain('U5 and 2 more will');
  });
});
