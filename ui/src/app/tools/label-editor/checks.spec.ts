import { Clash, clashWarnings, fineWarning } from './checks';
import { line, rect, text } from './design';

const FREE: Clash = { pads: [], bare: false, cut: false, empty: false, fine: false, silk: [], label: false, loose: false, outside: false, openEdge: false, mark: '' };

describe('Label checks', () => {
  it('says nothing in a free place', () => {
    expect(clashWarnings(FREE)).toEqual([]);
  });

  it('says what each part runs into', () => {
    expect(clashWarnings({ ...FREE, pads: ['J1'], outside: true, silk: ['R1', 'R2'], label: true, loose: true })).toEqual([
      'It covers pads of J1: that part is not printed.',
      'Part of it is outside the board.',
      'It is over the silkscreen of R1, R2, another drawing and loose silkscreen.',
    ]);
    expect(clashWarnings({ ...FREE, loose: true })).toEqual(['It is over loose silkscreen.']);
  });

  it('finds lines and texts too small to print, but not the edge of a filled shape', () => {
    expect(fineWarning([rect({ stroke: 0.1 }), text({ size: 0.8 }), { ...line([[0, 0], [1, 0]]), width: 0.15 }])).toBe('');
    expect(fineWarning([rect({ stroke: 0.1, fill: 'hatch' }), text({ size: 0.7 })])).toContain('lines under 0.15 mm and texts under 0.8 mm');
  });
});
