import { applyLabel, boardStatus, nameOf } from './wording';

describe('what the screen says about the board', () => {
  const plan = { name: '50R', create: false, updates: false, tracks: 0 };

  it('names on the button what will change', () => {
    expect(applyLabel(plan)).toBe('Nothing to change');
    expect(applyLabel({ ...plan, tracks: 1 })).toBe('Change 1 track');
    expect(applyLabel({ ...plan, updates: true })).toBe('Update class 50R');
    expect(applyLabel({ ...plan, updates: true, tracks: 3 })).toBe('Update 50R and 3 tracks');
    expect(applyLabel({ ...plan, create: true, updates: true })).toBe('Create class 50R');
  });

  it('gives each profile its state on the board', () => {
    expect(boardStatus('', false, null)).toEqual({ text: 'No net class yet', warn: false });
    expect(boardStatus('50R', false, 0)).toEqual({ text: '50R: up to date', warn: false });
    expect(boardStatus('50R', true, 1)).toEqual({ text: '50R: class differs, 1 track differs', warn: true });
  });

  it('names a profile after its type and target until it gets a name', () => {
    expect(nameOf({ name: '', type: 'pair', target: 90 })).toBe('Pair 90 Ω');
    expect(nameOf({ name: ' ', type: 'single', target: NaN })).toBe('Single');
    expect(nameOf({ name: 'USB', type: 'pair', target: 90 })).toBe('USB');
  });

  it('does not say the tracks are right before reading them', () => {
    expect(boardStatus('50R', false, null).text).toBe('50R: class up to date');
  });
});
