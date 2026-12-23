import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';

import { Bridge } from '../../core/bridge';
import { DifferentialPairs } from './differential-pairs';

const DRAWING = { outline: '', bounds: [0, 0, 50, 50], zones: [], tracks: [], pads: [], vias: [], holes: [] };
const RULES = {
  net_classes: ['120R', 'Default'], width: 0.134, gap: 0.251, via: 0.45, drill: 0.2, via_gap: 0.25, clearance: 0.15, hole_to_hole: 0.25,
  least_width: 0.1, least_via: 0.4, least_drill: 0.2, least_ring: 0.1,
};
const LAYERS = [{ id: 3, name: 'F.Cu' }, { id: 34, name: 'B.Cu' }];
const PLACES = [
  { label: 'J5', keys: ['a', 'b'], points: [[1, 1], [1, 3]], layers: [3, 34], parts: [1, 1], heading: null },
  { label: 'U13', keys: ['c', 'd'], points: [[9, 1], [9, 3]], layers: [3, 34], parts: [9, 9], heading: null },
  { label: 'J8', keys: ['e', 'f'], points: [[20, 1], [20, 3]], layers: [3, 34], parts: [20, 20], heading: null },
];
const PAIRS = [
  { nets: ['CAN_N', 'CAN_P'], places: PLACES, missing: [[0, 1], [1, 2]], alone: [], rules: RULES },
  { nets: ['USB_N', 'USB_P'], places: [], missing: [], alone: [], rules: RULES },
];
const WAYS = [
  { id: 'even', lengths: [9, 9.01], coupled: 6, paths: [[[1, 1], [9, 1]], [[1, 3], [9, 3]]] },
  { id: 'beside', lengths: [8, 8.5], coupled: 7, paths: [[[1, 1], [9, 1]], [[1, 3], [9, 3]]] },
];
const BOARD = { drawing: DRAWING, zones: true, ground: 'GND', layers: LAYERS, pairs: PAIRS, sections: [] };
const EMPTY = { board: null, pair: null, ways: [], hint: '', problem: '', at: null, through: [], picked: null, section: '' };
const ROUTED = {
  id: 'r1', nets: ['USB_N', 'USB_P'], label: 'J1 to U1', tip: '', ends: ['g,h', 'i,j'], reason: '', locked: false, grounds: 2, lengths: [10, 10.5], vias: [],
  tracks: [{ net: 0, layer: 3, width: 0.2, path: [[1, 9.8], [11, 9.8]] }, { net: 1, layer: 3, width: 0.2, path: [[1, 10.2], [11, 10.2]] }],
  route: { legs: [{ layer: 3, width: 0.2, gap: 0.2, paths: [[[1, 9.8], [11, 9.8]], [[1, 10.2], [11, 10.2]]], corners: [], first: [1, 10], last: [11, 10] }], vias: [], via: 0, drill: 0, is_curved: false, is_uneven: false },
};
const USB = {
  nets: ['USB_N', 'USB_P'], alone: [], rules: RULES, missing: [],
  places: [
    { label: 'J1', keys: ['g', 'h'], points: [[1, 9.8], [1, 10.2]], layers: [3], parts: [1, 1], heading: null },
    { label: 'U1', keys: ['i', 'j'], points: [[11, 9.8], [11, 10.2]], layers: [3], parts: [1, 1], heading: null },
  ],
};

function open({ preview = {}, saved = null, clashes = [], routed = null }: { preview?: object; saved?: object | null; clashes?: object[]; routed?: object | null } = {}) {
  const calls: { command: string; args: any }[] = [];
  const bridge = {
    call: async (_tool: string, command: string, args?: any) => {
      calls.push({ command, args });
      if (command === 'selection') return [];
      if (command === 'saved') return saved;
      if (command === 'check') return args.traces.map(({ legs }: any) => ({ picks: legs.map(() => 0), ways: legs.map(() => null), clashes, grounds: [], without_ground: 0 }));
      if (command === 'openings') return args.asks.map(({ ways, couples }: any) => (ways ? ways.map(() => true) : couples.map((turns: unknown[]) => turns.map(() => true))));
      if (command === 'draw') return { pairs: args.traces.length, tracks: 6, vias: 2, refilled: true, refill_error: '' };
      // Without the routed one, its pads can be joined again.
      const pairs = args?.removed?.length ? [{ ...USB, missing: [[0, 1]], places: USB.places.map((place, i) => ({ ...place, parts: [i, i] })) }] : [USB];
      if (command === 'pairs') return pairs;
      const board = args?.reload ? (routed ? { ...BOARD, pairs, sections: [routed] } : BOARD) : null;
      if (command === 'preview') return args.ends?.length ? { ...EMPTY, board, pair: { width: args.values.width ?? 0.134, layer: 3, layers: LAYERS, problem: '' }, ways: WAYS, ...preview } : { ...EMPTY, board };
      return command === 'board' ? { file: 'a.kicad_pcb', project: 'a', kicad: '10' } : [];
    },
    progress: async () => null,
    cancel: async () => undefined,
  };
  const proto = SVGElement.prototype as any;
  proto.getScreenCTM = () => ({ a: 20, inverse: () => ({}) });
  proto.setPointerCapture = () => undefined;
  vi.stubGlobal('DOMPoint', class { constructor(private x: number, private y: number) {} matrixTransform() { return { x: this.x / 20, y: this.y / 20 }; } });
  TestBed.configureTestingModule({ imports: [DifferentialPairs], providers: [provideRouter([]), { provide: Bridge, useValue: bridge }] });
  const page: HTMLElement = TestBed.createComponent(DifferentialPairs).nativeElement;
  document.body.replaceChildren(page);
  const button = (text: string) => [...page.querySelectorAll('button')].find((b) => b.textContent!.trim().startsWith(text))!;
  const send = (type: string, [x, y]: number[]) => page.querySelector('.canvas')!.dispatchEvent(new MouseEvent(type, { clientX: x * 20, clientY: y * 20, bubbles: true }));
  const click = (at: number[]) => ['pointermove', 'pointerdown', 'pointerup'].forEach((type) => send(type, at));
  const press = (key: string, options = {}) => document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...options }));
  const last = (command: string) => calls.filter((call) => call.command === command).at(-1)?.args;
  return { page, calls, button, send, click, press, last };
}

const see = (check: () => void) => vi.waitFor(check, 4000);

describe('DifferentialPairs', () => {
  it('draws several pairs, one with vias, and places them together', async () => {
    const { page, button, click, send, press, last } = open();
    await see(() => expect(page.querySelectorAll('.target').length).toBe(6));
    expect(page.textContent).toMatch(/USB\s*Routed/);
    expect(button('Place').disabled).toBe(true);
    click([1, 1]);
    send('pointermove', [5, 2]);
    await see(() => expect(page.querySelectorAll('.n').length).toBe(1));
    click([5, 5]);
    click([9, 2]);
    await see(() => expect(button('J5 to U13').textContent).toContain('Drawn'));

    click([9, 2]);
    click([12, 2]);
    press('v');
    await see(() => expect(page.textContent).toContain('go on in B.Cu'));
    click([15, 2]);
    click([20, 2]);
    await see(() => expect(button('U13 to J8').textContent).toContain('Drawn'));
    expect(page.textContent).toContain('Diameter');
    await see(() => expect(button('Place all 2 in KiCad')).toBeTruthy());
    button('Place all 2').click();
    await see(() => expect(page.textContent).toContain('2 pairs placed with 6 tracks and 2 vias'));
    const { traces, accepted } = last('draw');
    expect(accepted).toBe(false);
    expect(traces.map(({ legs }: any) => legs.map(({ layer, options }: any) => [layer, options.length]))).toEqual([[[3, 1]], [[3, 1], [34, 1]]]);
    expect(traces[1].vias.length).toBe(1);
    await see(() => expect(page.querySelectorAll('.n').length).toBe(0));
  });

  it('warns about what is too close and lets it be placed', async () => {
    const { page, button, click, last } = open({ clashes: [{ what: 'a via of GND', parts: [[[1, 1], [2, 1]]], spots: [] }] });
    await see(() => expect(page.querySelector('.target')).toBeTruthy());
    click([1, 1]);
    click([9, 2]);
    await see(() => expect(page.textContent).toContain('Too close to a via of GND.'));
    expect(page.querySelectorAll('.clash').length).toBe(1);
    button('Place anyway').click();
    await see(() => expect(last('draw')?.accepted).toBe(true));
  });

  it('undoes, takes a corner away and leaves a pair half way', async () => {
    const { page, button, click, press } = open();
    await see(() => expect(page.querySelector('.target')).toBeTruthy());
    click([1, 1]);
    click([5, 6]);
    press('Enter');
    await see(() => expect(button('J5 to U13').textContent).toContain('Half way'));
    press('z', { ctrlKey: true });
    await see(() => expect(page.textContent).toContain('Click to fix a corner'));
    click([9, 2]);
    await see(() => expect(button('J5 to U13').textContent).toContain('Drawn'));
    expect(page.querySelectorAll('.handle').length).toBe(1);
    click([5, 6]);
    await see(() => expect(page.querySelectorAll('.handle.on').length).toBe(1));
    press('Delete');
    await see(() => expect(page.querySelectorAll('.handle').length).toBe(0));
    expect(button('J5 to U13').textContent).toContain('Drawn');
    press('Delete');
    await see(() => expect(page.querySelectorAll('.n').length).toBe(0));
  });

  it('adds a suggested route to what is drawn', async () => {
    const { page, button, last } = open();
    await see(() => expect(button('J5 to U13')).toBeTruthy());
    button('J5 to U13').click();
    await see(() => expect(button('Suggest a route')).toBeTruthy());
    button('Suggest a route').click();
    await see(() => expect(page.textContent).toContain('Even lengths'));
    expect(page.textContent).toContain('Difference 0.01 mm');
    page.querySelectorAll<HTMLInputElement>('.way input')[1].click();
    await see(() => expect(button('Use this route').disabled).toBe(false));
    const field = page.querySelector<HTMLInputElement>('app-number-field input')!;
    field.value = '0.2';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await see(() => expect(last('preview').values).toEqual({ width: 0.2, gap: null, layer: 3, through: [] }));
    await see(() => expect(button('Use this route').disabled).toBe(false));
    button('Use this route').click();
    await see(() => expect(button('J5 to U13').textContent).toContain('Drawn'));
    button('Place in KiCad').click();
    await see(() => expect(last('draw')?.traces[0].legs).toEqual([{ layer: 3, width: 0.2, options: [WAYS[1].paths], around: null, redo: null }]));
  });

  it('marks where a suggestion stops when there is no way', async () => {
    const { page, button } = open({ preview: { ways: [], problem: 'The pair cannot get through on F.Cu.', at: [5, 2] } });
    await see(() => expect(button('J5 to U13')).toBeTruthy());
    button('J5 to U13').click();
    await see(() => expect(button('Suggest a route')).toBeTruthy());
    button('Suggest a route').click();
    await see(() => expect(page.textContent).toContain('cannot get through'));
    expect(page.querySelector('.stuck')!.getAttribute('cx')).toBe('5');
    expect(button('Use this route').disabled).toBe(true);
  });

  const drag = (send: (type: string, at: number[]) => void, from: number[], to: number[]) => {
    send('pointerdown', from);
    send('pointermove', to);
    send('pointerup', to);
  };

  it('shows a routed pair, and dragging it changes it in one step', async () => {
    const { page, button, click, send, press, last } = open({ routed: ROUTED });
    await see(() => expect(button('J1 to U1')?.textContent).toContain('In KiCad'));
    click([6, 10]);
    await see(() => expect(page.textContent).toContain('N 10.00 mm, P 10.50 mm'));
    expect(page.textContent).toContain('2 ground vias beside it will stay');
    expect(page.querySelectorAll('.trace > .trace').length).toBe(0);
    drag(send, [6, 10], [6, 14]);
    await see(() => expect(button('J1 to U1').textContent).toContain('Changed'));
    expect(page.querySelectorAll('.routed').length).toBe(0);
    expect(page.textContent).toContain('1 changed, not in KiCad yet.');
    // Its sizes are those it had.
    expect(page.querySelector<HTMLInputElement>('app-number-field input')!.value).toBe('0.2');
    press('z', { ctrlKey: true });
    await see(() => expect(button('J1 to U1').textContent).toContain('In KiCad'));
    press('y', { ctrlKey: true });
    await see(() => expect(button('Apply to KiCad').disabled).toBe(false));
    button('Apply to KiCad').click();
    await see(() => expect(last('draw')?.removed).toEqual(['r1']));
    expect(last('draw').traces[0].legs[0]).toMatchObject({ layer: 3, width: 0.2 });
    await see(() => expect(page.textContent).toContain('Applied to KiCad: 1 changed'));
  });

  it('marks a routed pair to be deleted, and its pads can be drawn again', async () => {
    const { page, button, click, press, last } = open({ routed: ROUTED });
    await see(() => expect(button('J1 to U1')).toBeTruthy());
    button('J1 to U1').click();
    press('Delete');
    await see(() => expect(button('J1 to U1').textContent).toContain('Deleted'));
    expect(page.querySelectorAll('.routed.gone').length).toBe(1);
    await see(() => expect(page.querySelectorAll('.target').length).toBe(4));
    button('Do not delete it').click();
    await see(() => expect(button('J1 to U1').textContent).toContain('In KiCad'));
    press('Delete');
    await see(() => expect(page.querySelectorAll('.target').length).toBe(4));
    click([1, 10]);
    click([11, 10]);
    await see(() => expect(page.textContent).toContain('1 new, 1 deleted, not in KiCad yet.'));
    button('Apply to KiCad').click();
    await see(() => expect(last('draw')).toMatchObject({ removed: ['r1'], accepted: false }));
  });

  it('shows again with Reload board what is still in KiCad, and undo brings the change back', async () => {
    const { page, button, click, press } = open({ routed: ROUTED });
    await see(() => expect(button('J1 to U1')).toBeTruthy());
    button('J1 to U1').click();
    press('Delete');
    await see(() => expect(page.querySelectorAll('.target').length).toBe(4));
    click([1, 10]);
    click([11, 10]);
    await see(() => expect(page.textContent).toContain('1 new, 1 deleted, not in KiCad yet.'));
    button('Reload board').click();
    await see(() => expect(button('J1 to U1').textContent).toContain('In KiCad'));
    expect(page.textContent).toContain('1 change to routed pairs discarded: they are as in KiCad.');
    await see(() => expect(page.querySelectorAll('.trace > .trace').length).toBe(0));
    press('z', { ctrlKey: true });
    await see(() => expect(page.textContent).toContain('1 new, 1 deleted, not in KiCad yet.'));
  });

  it('says what would be lost before changing it', async () => {
    const { page, button, send } = open({ routed: { ...ROUTED, route: { ...ROUTED.route, is_curved: true } } });
    await see(() => expect(button('J1 to U1')).toBeTruthy());
    drag(send, [6, 10], [6, 14]);
    await see(() => expect(page.textContent).toContain('it can lose its curves'));
    expect(button('J1 to U1').textContent).toContain('In KiCad');
    drag(send, [6, 10], [6, 14]);
    await see(() => expect(button('J1 to U1').textContent).toContain('Changed'));
    button('Keep the one in KiCad').click();
    await see(() => expect(button('J1 to U1').textContent).toContain('In KiCad'));
  });

  it('lets what cannot be dragged be deleted, and says why', async () => {
    const { page, button, send, last } = open({ routed: { ...ROUTED, route: null, reason: 'Its tracks branch' } });
    await see(() => expect(button('J1 to U1')).toBeTruthy());
    drag(send, [6, 10], [6, 14]);
    await see(() => expect(page.textContent).toContain('Its tracks branch, so it can be deleted here but not dragged.'));
    button('Delete this one').click();
    await see(() => expect(button('Apply to KiCad').disabled).toBe(false));
    await see(() => expect(last('save')?.draft).toEqual({ traces: [], sizes: {}, gone: ['r1'] }));
    button('Apply to KiCad').click();
    await see(() => expect(last('draw')).toMatchObject({ traces: [], removed: ['r1'] }));
  });

  it('discards a saved change of what is not in KiCad anymore', async () => {
    const trace = { id: 1, nets: ['CAN_N', 'CAN_P'], start: 'a,b', layer: 3, stops: [{ at: [5, 6] }], end: 'c,d', replaces: 'old' };
    const { page, button, last } = open({ saved: { traces: [trace], sizes: {}, gone: ['old'] } });
    await see(() => expect(page.textContent).toContain('1 drawn here was discarded: those tracks changed in KiCad.'));
    expect(button('J5 to U13').textContent).not.toContain('Drawn');
    expect(page.querySelectorAll('.n').length).toBe(0);
    await see(() => expect(last('save')?.draft?.traces ?? []).toEqual([]));
  });

  it('keeps in the project what is not placed, and brings it back', async () => {
    const trace = { id: 1, nets: ['CAN_N', 'CAN_P'], start: 'a,b', layer: 3, stops: [{ at: [5, 6] }], end: 'c,d' };
    const { page, button, press, last } = open({ saved: { traces: [trace], sizes: {} } });
    await see(() => expect(button('J5 to U13')?.textContent).toContain('Drawn'));
    expect(last('save')).toBeUndefined();
    button('J5 to U13').click();
    await see(() => expect(page.querySelectorAll('.handle').length).toBe(1));
    press('Delete');
    await see(() => expect(last('save')).toEqual({ draft: null }));
  });
});
