import { Point } from '../../core/geometry';
import { History } from '../../core/history';
import { align, snap } from './snap';

describe('History', () => {
  it('goes back and forth', () => {
    const history = new History(0);
    history.change(1);
    history.change(2);
    history.undo();
    expect(history.state()).toBe(1);
    history.redo();
    expect(history.state()).toBe(2);
    history.undo();
    history.change(3);
    expect(history.canRedo()).toBe(false);
    history.undo();
    history.undo();
    expect([history.state(), history.canUndo()]).toEqual([0, false]);
  });

  it('counts typing in one field as one change', () => {
    const history = new History('');
    history.change('a', 'name');
    history.change('ab', 'name');
    history.change('abc', 'size');
    history.undo();
    expect(history.state()).toBe('ab');
    history.undo();
    expect(history.state()).toBe('');
  });
});

describe('align', () => {
  const pads: Point[] = [[0, 0], [5, 0], [10, 0]];

  it('lines up each axis on its own with the closest center', () => {
    expect(align([5.2, 6], pads, 0.3)).toEqual({ x: [5, 0], y: null });
    expect(align([4.9, 0.1], pads, 0.3)).toEqual({ x: [5, 0], y: [5, 0] });
    expect(align([2.5, 6], pads, 0.3)).toEqual({ x: null, y: null });
  });

  it('points at the nearest one of a row', () => {
    expect(align([9, 0.2], pads, 0.3).y).toEqual([10, 0]);
    expect(align([5, 8], [[5, 0], [5, 9]], 0.3).x).toEqual([5, 9]);
  });
});

describe('snap', () => {
  it('goes to the grid unless a neighbour is close', () => {
    expect(snap([1.3, 2.2], 0.5, [], [], 0.2)).toEqual({ point: [1.5, 2], guideX: null, guideY: null });
    expect(snap([1.3, 2.2], 0.5, [[1.2, 9]], [], 0.2)).toEqual({ point: [1.2, 2], guideX: 1.2, guideY: null });
    expect(snap([1.3, 2.2], 0.5, [], [[1.2, 2.4], [1.25, 2.15]], 0.2).point).toEqual([1.25, 2.15]);
  });
});
