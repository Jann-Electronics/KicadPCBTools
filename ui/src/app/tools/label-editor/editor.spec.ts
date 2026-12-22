import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';

import { Bridge } from '../../core/bridge';
import { art, Item, line, rect, text } from './design';
import { Editor } from './editor';
import { contentOf } from './pieces';

describe('Editor', () => {
  let editor: Editor;
  const box = (id: string, x: number, values = {}) => rect({ id, x, width: 4, height: 2, ...values });
  const add = (...items: Item[]) => items.forEach((item) => editor.add(item));
  const keys = () => editor.pieces().map(({ key }) => key);
  const contents = () => editor.pieces().map(contentOf);

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [Editor, { provide: Bridge, useValue: { call: async () => [] } }] });
    editor = TestBed.inject(Editor);
    editor.restart([20, 20]);
  });

  it('makes a drawing of its own with each item, until they are grouped', () => {
    add(box('a', 0), box('b', 10), text({ id: 'c', x: 20 }));
    expect(keys()).toEqual(['a', 'b', 'c']);
    editor.select('a', 'b');
    editor.group();
    expect(editor.pieces().map(({ items }) => items.map(({ id }) => id))).toEqual([['c'], ['a', 'b']]);
    expect(editor.selected()).toHaveLength(2);
    expect(editor.canGroup()).toBe(false);
    editor.ungroup();
    expect(keys()).toEqual(['c', 'a', 'b']);
    expect(editor.items().map((item) => 'x' in item && item.x)).toEqual([20, 0, 10]);
    editor.undo();
    editor.undo();
    expect(keys()).toEqual(['a', 'b', 'c']);
  });

  it('gives back the groups that were inside when it is ungrouped', () => {
    add(box('a', 0), box('b', 10), box('c', 20));
    editor.select('a', 'b');
    editor.group();
    editor.selectAll();
    editor.group();
    expect(keys()).toHaveLength(1);
    editor.ungroup();
    expect(editor.pieces().map(({ items }) => items.length)).toEqual([1, 2]);
  });

  it('does not cut the other drawings when it groups them', () => {
    add(box('a', 0), text({ id: 't', x: 20, look: 'plain' }), box('b', 20));
    editor.add(text({ id: 'c', x: 21, look: 'cut' }));
    editor.groupAll([new Set(['b', 't'])]);
    expect(editor.items().map(({ id }) => id)).toEqual(['a', 'b', 'c', 't']);
  });

  it('merges shapes into one, and leaves the texts over it', async () => {
    const call = vi.spyOn(TestBed.inject(Bridge), 'call');
    call.mockImplementation(async (_tool, command) => (command === 'merge' ? { rings: [[[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5]]], width: 6, height: 2, x: 1, y: 0, heavy: false } : []) as any);
    add(box('a', 0, { fill: 'outline', stroke: 0.3 }), box('b', 3));
    editor.select('a');
    expect(editor.canMerge()).toBe(false);
    editor.select('a', 'b');
    await editor.merge();
    expect(editor.pieces()).toMatchObject([{ items: [{ kind: 'art', name: 'Merged shape', x: 1, width: 6, fill: 'outline', stroke: 0.3 }] }]);
    expect(editor.pieces()[0].items[0].group).toBeUndefined();
    editor.undo();
    expect(keys()).toEqual(['a', 'b']);
    add(text({ id: 't', x: 20, look: 'plain' }), { ...line([[0, 0], [5, 0]]), id: 'l' });
    editor.select('l', 'b', 't');
    expect(editor.canMerge()).toBe(true);
    editor.select('a', 'b', 't', 'l');
    await editor.merge();
    expect(editor.pieces().map(({ items }) => items.map(({ kind }) => kind))).toEqual([['art', 'text']]);
    expect(editor.selected()).toHaveLength(2);
    contents();
  });

  it('merges a part of a group without what cuts it', async () => {
    const call = vi.spyOn(TestBed.inject(Bridge), 'call');
    call.mockImplementation(async (_tool, command) => (command === 'merge' ? { rings: [[[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5]]], width: 6, height: 2, x: 1, y: 0, heavy: false } : []) as any);
    add(box('a', 0), box('b', 3), box('c', 6));
    editor.selectPieces(['a', 'b', 'c']);
    editor.group();
    add(box('d', 0, { width: 1, height: 1, fill: 'cut' }));
    editor.select('a', 'b', 'd');
    await editor.merge();
    expect(call.mock.calls.find(([, command]) => command === 'merge')![2]).toMatchObject({ pieces: [[{ add: true }, { add: true }]] });
    expect(editor.items().map((item) => ('fill' in item ? [item.kind, item.fill] : []))).toEqual([['art', 'solid'], ['rect', 'solid'], ['rect', 'cut']]);
    expect(keys()).toHaveLength(1);
  });

  it('joins what cuts to the shape behind it, and does not take it apart', () => {
    add(box('a', 0), box('far', 20));
    editor.add(text({ id: 't', look: 'cut' }));
    // The shape keeps its key, so its drawing in KiCad is updated.
    expect(keys()).toEqual(['a', 'far']);
    expect(editor.wholeOf('t')).toEqual(['t']);
    editor.select('a', 't');
    expect(editor.canUngroup()).toBe(false);
    editor.selectAll();
    editor.group();
    editor.ungroup();
    expect(editor.pieces().map(({ items }) => items.map(({ id }) => id))).toEqual([['a', 't'], ['far']]);
  });

  it('prints what was cutting a shape that was deleted', () => {
    add(box('a', 0), text({ id: 't', look: 'cut' }), box('s', 0, { fill: 'cut', width: 1 }));
    editor.select('a');
    editor.remove();
    expect(editor.items()).toMatchObject([{ id: 't', look: 'plain' }, { id: 's', fill: 'solid' }]);
  });

  it('joins what cuts when it is dropped over a shape, in the same undo step', () => {
    add(box('a', 0), box('s', 20));
    editor.set('s', { fill: 'cut' });
    expect(keys()).toEqual(['a', 's']);
    editor.select('s');
    editor.swap([box('s', 1, { fill: 'cut' })], 'drag', Infinity);
    editor.land('drag');
    expect(keys()).toEqual(['a']);
    editor.undo();
    expect(editor.items()[1]).toMatchObject({ x: 20 });
  });

  it('makes one drawing of a shape and the text it follows', () => {
    add(box('a', 0), text({ id: 't', look: 'plain' }), text({ id: 'far', x: 30 }));
    const shape = editor.items()[0] as ReturnType<typeof rect>;
    expect(editor.textsFor(shape).map(({ id }) => id)).toEqual(['t']);
    editor.followText(shape, 't');
    expect(keys()).toEqual(['a', 'far']);
    expect(editor.items()[0]).toMatchObject({ fit: { text: 't' } });
  });

  it('does not touch the other drawings when it changes one', () => {
    add(box('a', 0), text({ id: 't', x: 0, look: 'plain' }), box('b', 10));
    editor.followText(editor.items()[0] as ReturnType<typeof rect>, 't');
    const before = contents().find((content) => content.includes('"id":"a"'));
    editor.select('b');
    editor.turn(90);
    editor.mirror('x');
    expect(contents()).toContain(before);
  });

  it('is the same drawing wherever it is measured from, and from both sides', () => {
    add(box('a', 3), text({ id: 't', x: 9 }));
    const before = contents();
    editor.measureFrom([31.7, 12.345], 'J1');
    expect(editor.items()[0]).toMatchObject({ x: -8.7 });
    expect(contents()).toEqual(before);
    editor.view(true);
    expect(editor.items()).toEqual([]);
    editor.measureFrom([-50, 10], '');
    expect(contents()).toEqual(before);
    editor.view(false);
    expect(editor.items()[0]).toMatchObject({ x: -27 });
  });

  it('looks at the other side without adding an undo step', () => {
    add(box('a', 0));
    editor.view(true);
    editor.view(false);
    editor.undo();
    expect(editor.items()).toEqual([]);
    expect(editor.canUndo()).toBe(false);
  });

  it('moves to the other side only what is selected, still beside its pad', () => {
    const logo = art({ name: 'x', rings: [[[-0.5, -0.5], [0.5, 0.5], [0.5, 0]]], width: 2, height: 2 });
    add(text({ id: 'a', x: -7.6 }), { ...logo, id: 'l', x: 7.6 }, box('b', 10));
    editor.select('a', 'l');
    editor.flip();
    expect(editor.design()).toMatchObject({ back: true, origin: [-20, 20] });
    // Seen from the bottom, the A ends up on the right, and nothing is drawn mirrored.
    expect(editor.items()).toMatchObject([{ id: 'a', x: 7.6, angle: 0 }, { id: 'l', x: -7.6, rings: logo.rings }]);
    expect(editor.selected()).toHaveLength(2);
    editor.flip();
    expect(editor.items().map(({ id }) => id)).toEqual(['b', 'a', 'l']);
    expect(editor.items()[1]).toMatchObject({ x: -7.6 });
  });

  it('pastes with new ids, on the grid, and never right over what was copied', () => {
    add(box('a', 0), text({ id: 'b', look: 'plain' }), box('c', 10));
    editor.followText(editor.items()[0] as ReturnType<typeof rect>, 'b');
    editor.selectPieces(['a']);
    editor.copy();
    editor.paste(null);
    editor.paste(null);
    expect(editor.pieces()).toHaveLength(4);
    const [first, second] = editor.pieces().slice(2);
    expect([first, second].map(({ items: [shape] }) => shape.kind === 'rect' && shape.x)).toEqual([0.5, 1]);
    expect(first.items[0]).toMatchObject({ fit: { text: first.items[1].id } });
    editor.undo();
    expect(editor.pieces()).toHaveLength(3);
  });

  it('copies part of a group on its own, or inside it while it is entered', () => {
    add(box('a', 0), box('b', 10));
    editor.selectAll();
    editor.group();
    editor.enter('a');
    editor.copy();
    editor.paste(null);
    expect(editor.pieces().map(({ items }) => items.length)).toEqual([3]);
    editor.select();
    editor.paste(null);
    expect(editor.pieces().map(({ items }) => items.length)).toEqual([3, 1]);
  });

  it('replaces a ready made drawing only while it is as it came', () => {
    editor.suggest([box('a', 0), box('b', 5)], [30, 30], 'J1', false);
    const [key] = keys();
    expect(editor.untouched()).toBe(key);
    editor.suggest([box('a', 0), box('b', 6)], [30, 30], 'J1', true);
    expect(keys()).toHaveLength(1);
    editor.moveSelected(1, 0);
    expect(editor.untouched()).toBe('');
    // The same template twice: its ids are not repeated.
    editor.suggest([box('a', 0), box('b', 6)], [40, 30], '', false);
    expect(new Set(editor.items().map(({ id }) => id)).size).toBe(4);
  });

  it('changes the order only inside the group', () => {
    add(box('a', 0), box('b', 10), box('c', 20));
    editor.select('a', 'c');
    editor.group();
    editor.enter('a');
    editor.reorder(1);
    expect(editor.items().map(({ id }) => id)).toEqual(['b', 'c', 'a']);
    editor.select('b');
    expect(editor.canReorder()).toBe(false);
  });

  it('reads the angle from the text, or from how much the shape turned', () => {
    add(box('a', 0), text({ id: 'b', x: 10, angle: 15 }));
    editor.selectAll();
    expect(editor.tilt()).toBe(15);
    editor.turn(90);
    expect(editor.tilt()).toBe(105);
    editor.select('a');
    expect(editor.tilt()).toBe(90);
    editor.select('b');
    expect(editor.canMirror()).toBe(false);
  });
});
