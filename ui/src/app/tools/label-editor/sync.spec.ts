import { TestBed } from '@angular/core/testing';

import { Bridge } from '../../core/bridge';
import { rect, text } from './design';
import { Editor } from './editor';
import { Draft, Sync } from './sync';

const CUT = { pads: false, silk: false, loose: false, drawings: false, edge: false, clearance: 0.2 };

describe('Sync', () => {
  let editor: Editor;
  let sync: Sync;
  let labels: Map<string, any>;
  let writes: { drawings: any[]; remove: string[]; path: string }[];
  let refuse: Record<number, string>;
  let fail = '';
  let next = 0;

  /** KiCad, with what matters of tools/label_editor. */
  const kicad = async (_tool: string, command: string, args: any) => {
    if (command === 'measure') return args.texts.map(() => ({ path: '', bounds: [-1, -1, 1, 1], cap: 1 }));
    if (command === 'drawing') return { overlaps: [], parts: [...labels].map(([id, label]) => ({ id, label, pads: [], silk: { front: [], back: [] } })) };
    if (command !== 'write') return null;
    if (fail) throw new Error(fail);
    writes.push(args);
    if (Object.keys(refuse).length && args.remove.length) return { ids: args.drawings.map(() => null), refused: refuse };
    const ids = args.drawings.map((drawing: any, i: number) => {
      if (refuse[i]) return null;
      const id = drawing.replace || `fp${next++}`;
      const { items, origin, back, cut } = JSON.parse(JSON.stringify(drawing));
      labels.set(id, { items, anchor: [0, 0], cut, back, angle: 0, x: origin[0], y: origin[1] });
      return id;
    });
    for (const id of args.remove) labels.delete(id);
    return { ids, refused: refuse };
  };
  const label = (values = {}) => ({ items: [rect({ id: 'a', width: 4 })], anchor: [0, 0], cut: CUT, back: false, angle: 0, x: 10, y: 10, ...values });
  const box = (id: string, x: number, values = {}) => rect({ id, x, width: 4, height: 2, ...values });

  beforeEach(() => {
    labels = new Map();
    writes = [];
    refuse = {};
    fail = '';
    next = 0;
    TestBed.configureTestingModule({ providers: [Editor, Sync, { provide: Bridge, useValue: { call: kicad } }] });
    editor = TestBed.inject(Editor);
    sync = TestBed.inject(Sync);
    sync.reset('a.kicad_pcb');
  });

  it('opens what is on the board without having anything to save', async () => {
    labels.set('x', label({ angle: 90 }));
    // A copy made in KiCad has the same design, with the same ids.
    labels.set('y', label({ x: 30, back: true, items: [box('a', 0, { group: 'g' }), box('b', 5, { group: 'g' }), box('c', 9)] }));
    await sync.read();
    expect(editor.pieces().map(({ items, back }) => [items.length, back])).toEqual([[1, false], [3, true]]);
    expect(new Set(editor.pieces().flatMap(({ items }) => items.map(({ id }) => id))).size).toBe(4);
    expect(sync.pending()).toEqual([]);
    expect(sync.isDue()).toBeNull();
    expect(sync.shown().size).toBe(2);
    editor.selectPieces(sync.keysOf(['y']));
    editor.ungroup();
    expect(editor.pieces().map(({ items }) => items.length).sort()).toEqual([1, 1, 2]);
  });

  it('adds what was turned in KiCad to what is being dragged here', async () => {
    labels.set('x', label());
    await sync.read();
    const [item] = editor.items();
    editor.hold();
    labels.set('x', label({ angle: 90 }));
    const reading = sync.read();
    editor.swap([{ ...item, x: 15 } as any], 'drag', Infinity);
    await new Promise((resolve) => setTimeout(resolve));
    expect(editor.items()).toMatchObject([{ x: 15 }]);
    editor.release();
    await reading;
    await sync.save(true);
    const { width, height, turned } = editor.items()[0] as any;
    expect(turned || [width, height].join() === [(item as any).height, (item as any).width].join()).toBeTruthy();
    expect(labels.size).toBe(1);
    expect(sync.pending()).toEqual([]);
    editor.undo();
    expect(editor.items()).toMatchObject([{ x: 15 }]);
  });

  it('saves a drawing when it is no longer selected, and updates it later', async () => {
    editor.add(box('a', 0));
    expect(sync.isDue()).toBeNull();
    await sync.save();
    expect(writes).toEqual([]);
    editor.select();
    expect(sync.isDue()).not.toBeNull();
    await sync.save();
    expect(writes[0]).toMatchObject({ path: 'a.kicad_pcb', remove: [], drawings: [{ replace: '', items: [{ id: 'a', x: 0 }], steps: [{ kind: 'area' }] }] });
    expect(sync.pending()).toEqual([]);
    editor.select('a');
    editor.moveSelected(1, 0);
    editor.select();
    await sync.save();
    expect(writes[1].drawings).toMatchObject([{ replace: 'fp0' }]);
    editor.undo();
    await sync.save();
    expect(labels.size).toBe(1);
    expect(writes).toHaveLength(3);
    editor.undo();
    await sync.save();
    expect(writes[3]).toMatchObject({ drawings: [], remove: ['fp0'] });
  });

  it('writes a group and deletes its parts in one go', async () => {
    editor.add(box('a', 0));
    editor.add(box('b', 10));
    await sync.save(true);
    editor.selectAll();
    editor.group();
    // Deleting them now would leave the board without them while the group is selected.
    expect(sync.isDue()).toBeNull();
    editor.select();
    await sync.save();
    expect(writes[1].drawings).toHaveLength(1);
    expect(writes[1].remove).toEqual(['fp0', 'fp1']);
    editor.selectAll();
    editor.ungroup();
    editor.select('a');
    await sync.save();
    expect(writes[2]).toMatchObject({ remove: ['fp2'], drawings: [{ items: [{ id: 'a' }] }, { items: [{ id: 'b' }] }] });
    expect(sync.pending()).toEqual([]);
  });

  it('follows what is moved, deleted and undone in KiCad, and undoes it here too', async () => {
    editor.add(box('a', 0));
    editor.add(box('b', 10));
    await sync.save(true);
    editor.select('a');
    editor.moveSelected(0, 1);
    await sync.save(true);
    labels.set('fp1', { ...labels.get('fp1'), x: labels.get('fp1').x + 5 });
    await sync.read();
    expect(editor.items()).toMatchObject([{ x: 0, y: 1 }, { x: 15 }]);
    expect(sync.pending()).toEqual([]);
    editor.undo();
    await sync.save(true);
    expect(editor.items()).toMatchObject([{ x: 0, y: 1 }, { x: 10 }]);
    expect(labels.get('fp1').x + labels.get('fp1').items[0].x).toBe(10);
    editor.undo();
    expect(editor.items()).toMatchObject([{ x: 0, y: 0 }, { x: 10 }]);
    await sync.save(true);
    const kept = labels.get('fp0');
    labels.delete('fp0');
    await sync.read();
    expect(editor.items()).toMatchObject([{ id: 'b' }]);
    expect(sync.removed()).toEqual([]);
    labels.set('fp0', kept);
    await sync.read();
    expect(editor.pieces().map(({ key }) => key).sort()).toEqual(['a', 'b']);
    expect(sync.pending()).toEqual([]);
    // Deleted there, it is placed again when it is undone here.
    labels.delete('fp1');
    await sync.read();
    editor.undo();
    await sync.save(true);
    expect(labels.size).toBe(2);
    expect(sync.pending()).toEqual([]);
  });

  it('keeps a change that was not saved when its drawing is moved in KiCad', async () => {
    editor.add(box('a', 0));
    await sync.save(true);
    editor.set('a', { width: 7 });
    labels.set('fp0', { ...labels.get('fp0'), x: labels.get('fp0').x + 5 });
    await sync.read();
    expect(editor.items()).toMatchObject([{ width: 7, x: 5 }]);
    expect(sync.pending()).toHaveLength(1);
  });

  it('does not send again what cannot be printed until it changes', async () => {
    refuse = { 0: 'Nothing is left.' };
    editor.add(box('a', 0));
    editor.select();
    await sync.save();
    expect(sync.refusals()).toMatchObject([{ piece: { key: 'a' }, reason: 'Nothing is left.' }]);
    expect(sync.isDue()).toBeNull();
    refuse = {};
    editor.replace(['a'], (item) => ({ ...item, x: 3 }) as typeof item);
    await sync.save();
    expect(sync.refusals()).toEqual([]);
    expect(labels.size).toBe(1);
  });

  it('deletes nothing if what replaces it cannot be printed', async () => {
    editor.add(box('a', 0));
    editor.add(box('b', 10));
    await sync.save(true);
    refuse = { 0: 'Nothing is left.' };
    editor.selectAll();
    editor.group();
    editor.select();
    await sync.save();
    expect(labels.size).toBe(2);
    expect(sync.isDue()).toBeNull();
    refuse = {};
    await sync.save(true);
    expect(labels.size).toBe(1);
  });

  it('keeps what KiCad did not take, and saves it the next time', async () => {
    fail = 'KiCad is busy';
    editor.add(box('a', 0));
    await sync.save(true);
    expect(sync.failure()).toBe('KiCad is busy');
    expect(sync.pending()).toHaveLength(1);
    fail = '';
    await sync.save(true);
    expect(sync.failure()).toBe('');
    expect(sync.pending()).toEqual([]);
  });

  it('does not repeat a drawing when only the answer of KiCad was lost', async () => {
    editor.add(box('a', 0));
    await sync.save(true);
    const [saved] = labels.values();
    sync.reset('a.kicad_pcb');
    labels = new Map([['fp9', saved]]);
    await sync.read();
    await sync.save(true);
    expect(editor.pieces()).toHaveLength(1);
    expect(writes[1].drawings).toMatchObject([{ replace: 'fp9' }]);
    expect(sync.pending()).toEqual([]);
  });

  it('brings back what did not reach the board, where its drawing is now', async () => {
    labels.set('x', label());
    await sync.read();
    editor.selectPieces(['a']);
    editor.set('a', { width: 9 });
    editor.add(text({ id: 't', x: 30 }));
    const draft: Draft = JSON.parse(JSON.stringify(sync.draft()));
    expect(draft.drawings).toHaveLength(2);

    labels.set('x', label({ x: 15 }));
    sync.reset('a.kicad_pcb');
    editor.restart([0, 0]);
    await sync.read();
    sync.restore(draft);
    expect(editor.items()).toMatchObject([{ id: 'a', width: 9, x: 15 }, { id: 't', x: 30 }]);
    await sync.save(true);
    expect(writes[0].drawings.map(({ replace }) => replace)).toEqual(['x', '']);
    expect(sync.draft()).toBeNull();
  });
});
