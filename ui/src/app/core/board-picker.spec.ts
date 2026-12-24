import { TestBed } from '@angular/core/testing';
import { Component, inject } from '@angular/core';
import { vi } from 'vitest';

import { amongBoxes, BoardPicker, itemAt, itemsInside } from './board-picker';
import { Bridge } from './bridge';
import { ComponentScope } from './component-scope';
import { Job } from './job';
import { ZoomView } from './zoom-view';

const ITEMS = [
  { id: 'big', x: 0, y: 0, width: 10, height: 10 },
  { id: 'inner', x: 2, y: 0, width: 2, height: 2 },
  { id: 'pair', x: 40, y: 0, width: 4, height: 4, ids: ['one', 'two'] },
  { id: 'turned', x: 20, y: 0, width: 8, height: 1, angle: 90 },
];

@Component({ template: '' })
class Page {
  readonly bridge = inject(Bridge);
  readonly job = new Job(this.bridge);
  readonly scope = new ComponentScope('tool', this.bridge, this.job, () => undefined);
  readonly picker = new BoardPicker(new ZoomView(), this.scope, amongBoxes(() => ITEMS));
}

function open() {
  let inKiCad: string[] = [];
  const sent: string[][] = [];
  const bridge = {
    call: async (_tool: string, command: string, args: { ids: string[] }) => {
      if (command !== 'select') return inKiCad;
      sent.push(args.ids);
      inKiCad = args.ids;
      return null;
    },
  };
  TestBed.configureTestingModule({ imports: [Page], providers: [{ provide: Bridge, useValue: bridge }] });
  const fixture = TestBed.createComponent(Page);
  document.body.append(fixture.nativeElement);
  const { picker, scope } = fixture.componentInstance;
  // One pixel is one mm.
  vi.stubGlobal('DOMPoint', class { constructor(readonly x: number, readonly y: number) {} matrixTransform() { return this; } });
  const svg = { setPointerCapture: () => undefined, getScreenCTM: () => ({ inverse: () => ({}) }) };
  const at = (x: number, y: number, keys = {}) => ({ clientX: x, clientY: y, button: 0, buttons: 1, currentTarget: svg, ...keys }) as unknown as PointerEvent;
  const drag = (from: [number, number], to: [number, number], keys = {}) => {
    picker.press(at(...from, keys));
    picker.move(at(...to, keys));
    picker.release(at(...to, keys));
  };
  const click = (x: number, y: number, keys = {}) => drag([x, y], [x, y], keys);
  const selected = () => [...scope.selectedIds()];
  return { scope, sent, drag, click, selected, setInKiCad: (ids: string[]) => (inKiCad = ids) };
}

describe('BoardPicker', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('finds the smallest part under the pointer, also if it is turned', () => {
    expect([[2, 0], [-3, 0], [20, 3], [23, 0], [50, 50]].map(([x, y]) => itemAt(ITEMS, [x, y])?.id)).toEqual(['inner', 'big', 'turned', undefined, undefined]);
    expect(itemsInside(ITEMS, [[21, 1], [1, -1]]).map(({ id }) => id)).toEqual(['inner', 'turned']);
  });

  it('selects in KiCad with clicks, Ctrl and a rectangle', async () => {
    const { scope, sent, drag, click, selected } = open();
    click(-3, 0);
    expect([selected(), scope.value()]).toEqual([['big'], 'selection']);
    click(20, 0, { ctrlKey: true });
    click(-3, 0, { ctrlKey: true });
    expect(selected()).toEqual(['turned']);
    drag([1, -1], [3, 1], { shiftKey: true });
    expect(selected()).toEqual(['inner', 'turned']);
    // What goes together is added and taken away together.
    click(20, 0);
    click(40, 0, { ctrlKey: true });
    expect(selected()).toEqual(['one', 'turned', 'two']);
    click(40, 0, { ctrlKey: true });
    expect(selected()).toEqual(['turned']);
    // Without a selection it does not go back to the whole board.
    click(50, 50);
    expect([selected(), scope.value()]).toEqual([[], 'selection']);
    await scope.settled();
    expect(sent).toEqual([['big'], ['big', 'turned'], ['turned'], ['inner', 'turned'], ['turned'], ['one', 'turned', 'two'], ['turned'], []]);
  });

  it('selects with a rectangle, and moves the view with the other buttons', () => {
    const { drag, click, selected } = open();
    drag([-1, -1], [3, 1]);
    expect(selected()).toEqual(['big', 'inner']);
    drag([30, -3], [45, 3], { shiftKey: true });
    expect(selected()).toEqual(['big', 'inner', 'one', 'two']);
    drag([1, -1], [45, 3], { ctrlKey: true });
    expect(selected()).toEqual(['big', 'turned']);
    drag([30, -3], [45, 3], { button: 2 });
    click(2, 0, { button: 1 });
    expect(selected()).toEqual(['big', 'turned']);
    click(2, 0);
    expect(selected()).toEqual(['inner']);
    drag([60, 60], [70, 70]);
    expect(selected()).toEqual([]);
  });

  it('still follows what is selected in KiCad', async () => {
    const { scope, click, selected, setInKiCad } = open();
    setInKiCad(['turned']);
    await vi.waitFor(() => expect(selected()).toEqual(['turned']));
    click(2, 0);
    await scope.settled();
    expect(selected()).toEqual(['inner']);
    setInKiCad(['big']);
    await vi.waitFor(() => expect(selected()).toEqual(['big']));
    scope.choose('all');
    click(2, 0);
    expect(scope.value()).toBe('selection');
  });
});
