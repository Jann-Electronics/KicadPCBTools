import { TestBed } from '@angular/core/testing';

import { Bridge } from '../../core/bridge';
import { rect, text } from './design';
import { Editor } from './editor';

describe('Editor', () => {
  let editor: Editor;
  const draw = () => [rect({ x: 0, y: 0, width: 10, height: 5 })];

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [Editor, { provide: Bridge, useValue: { call: async () => [] } }] });
    editor = TestBed.inject(Editor);
  });

  it('knows when the board does not have what is drawn', () => {
    expect(editor.pending()).toBe(false);
    editor.load(draw(), [20, 20], '', false);
    expect(editor.pending()).toBe(true);
    editor.settle();
    expect(editor.pending()).toBe(false);
    editor.change({ origin: [30, 20] });
    expect(editor.pending()).toBe(true);
    editor.undo();
    expect(editor.pending()).toBe(false);
  });

  it('keeps as pending what changes while the label is being written', () => {
    editor.load(draw(), [20, 20], '', false);
    const settle = editor.settleLater();
    editor.change({ origin: [30, 20] });
    settle();
    expect(editor.pending()).toBe(true);
  });

  it('remembers each design when another one takes its place', () => {
    editor.load(draw(), [20, 20], '', false);
    editor.settle();
    editor.load(draw(), [50, 20], '', false);
    expect(editor.pending()).toBe(true);
    editor.undo();
    expect(editor.pending()).toBe(false);
  });

  it('tells a suggested design from one that was touched', () => {
    editor.suggest(draw(), [20, 20], '', false);
    expect(editor.isUntouched()).toBe(true);
    editor.change({ origin: [30, 20] });
    expect(editor.isUntouched()).toBe(false);
  });

  it('says when a design lost everything, but not when undoing leaves it empty', () => {
    editor.load([], [20, 20], '', false);
    editor.change({ items: draw() });
    editor.undo();
    expect(editor.emptied()).toBe('');
    editor.redo();
    editor.settle();
    editor.selectAll();
    editor.remove();
    expect(editor.emptied()).toBe(editor.design().key);
    editor.forget([editor.design().key]);
    editor.undo();
    expect(editor.pending()).toBe(true);
  });

  it('pastes with new ids, on the grid, and never right over what was copied', () => {
    editor.load([rect({ id: 'a', width: 4, height: 2, group: 'g', fit: { text: 'b', margin: 1 } }), text({ id: 'b', group: 'g' }), rect({ id: 'c' })], [0, 0], '', false);
    editor.select('a', 'b');
    editor.copy(true);
    expect(editor.clip()!.isLabel).toBe(false);
    editor.paste(null);
    editor.paste(null);
    const [, , , first, , second] = editor.design().items;
    expect([first, second].map((item) => item.kind === 'rect' && item.x)).toEqual([0.5, 1]);
    expect(editor.design().items).toHaveLength(7);
    expect(first.group).not.toBe('g');
    expect(first.kind === 'rect' && first.fit!.text).toBe(editor.design().items[4].id);
    expect(editor.selected()).toHaveLength(2);
    editor.undo();
    expect(editor.design().items).toHaveLength(5);
  });

  it('copies a whole label of the board as a label, and a rectangle without its text as it is', () => {
    editor.load([rect({ id: 'a', fit: { text: 'b', margin: 1 } }), text({ id: 'b' })], [0, 0], '', false);
    editor.selectAll();
    editor.copy(false);
    expect(editor.clip()!.isLabel).toBe(false);
    editor.copy(true);
    expect(editor.clip()!.isLabel).toBe(true);
    editor.select('a');
    editor.copy(true);
    expect(editor.clip()).toMatchObject({ isLabel: false, items: [{ fit: null }] });
  });

  it('reads the angle from the text, or from how much the shape turned', () => {
    editor.load([rect({ id: 'a' }), text({ id: 'b', angle: 15 })], [0, 0], '', false);
    editor.selectAll();
    expect(editor.tilt()).toBe(15);
    editor.turn(90);
    expect(editor.tilt()).toBe(105);
    editor.select('a');
    expect(editor.tilt()).toBe(90);
  });

  it('moves to the other side with every item still beside its pad', () => {
    const onBoard = () => {
      const { items, origin, back } = editor.design();
      return items.map((item) => (back ? -1 : 1) * (origin[0] + (item as { x: number }).x));
    };
    editor.load([text({ text: 'A', x: -7.6 }), text({ text: 'B' }), text({ text: 'GND', x: 7.6 })], [120, 20], 'J1', false);
    const before = onBoard();
    editor.flip();
    expect(editor.design()).toMatchObject({ back: true, reference: 'J1' });
    onBoard().forEach((x, i) => expect(x).toBeCloseTo(before[i], 4));
    // Seen from the bottom, the A ends up on the right.
    expect(editor.design().items[0]).toMatchObject({ text: 'A', x: 7.6, angle: 0 });
    editor.flip();
    expect(editor.design()).toMatchObject({ back: false, origin: [120, 20], items: [{ x: -7.6 }, { x: 0 }, { x: 7.6 }] });
  });

  it('mirrors the whole label with nothing chosen, but not a lone text', () => {
    editor.load([rect({ id: 'a', x: 0 }), rect({ id: 'b', x: 4 })], [0, 0], '', false);
    editor.mirror('x');
    expect(editor.items()).toMatchObject([{ x: 4 }, { x: 0 }]);
    editor.load([text({})], [0, 0], '', false);
    expect(editor.canMirror()).toBe(false);
  });

  it('does not carry a drawing to another board by itself', () => {
    editor.load(draw(), [20, 20], '', false);
    editor.restart([60, 40]);
    expect(editor.pending()).toBe(false);
  });
});
