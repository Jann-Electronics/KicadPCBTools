import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';

import { Bridge } from '../../core/bridge';
import { DifferentialPairs } from './differential-pairs';
import { Sketch } from './sketch';

const DRAWING = { outline: '', bounds: [0, 0, 50, 50], zones: [], tracks: [], pads: [], vias: [], holes: [] };
const RULES = {
  net_classes: ['120R', 'Default'], width: 0.134, gap: 0.251, via: 0.45, drill: 0.2, via_gap: 0.25, clearance: 0.15, pair_clearance: 0.15, hole_to_hole: 0.25,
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

function open({ preview = {}, saved = null, clashes = [], routed = null, searchMs = 0, broken = {}, checkMs = 0 }: { searchMs?: number; checkMs?: number; broken?: { is?: boolean; save?: boolean }; preview?: object; saved?: object | null; clashes?: object[]; routed?: object | null } = {}) {
  const calls: { command: string; args: any }[] = [];
  const bridge = {
    call: async (_tool: string, command: string, args?: any) => {
      calls.push({ command, args });
      if (command === 'selection') return [];
      if (args?.ends?.length && searchMs) await new Promise((resolve) => setTimeout(resolve, searchMs));
      if (command === 'saved') return saved;
      if (command === 'check' && broken.is) throw new Error('It broke');
      if (command === 'save' && broken.save) throw new Error('The disk is full');
      if (command === 'check') {
        const seen = [...clashes];
        if (checkMs) await new Promise((resolve) => setTimeout(resolve, checkMs));
        return args.traces.map(({ legs }: any) => ({ picks: legs.map(() => 0), ways: legs.map(() => null), clashes: seen, grounds: [], without_ground: 0 }));
      }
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
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('DOMPoint', class { constructor(private x: number, private y: number) {} matrixTransform() { return { x: this.x / 20, y: this.y / 20 }; } });
  TestBed.configureTestingModule({ imports: [DifferentialPairs], providers: [provideRouter([]), { provide: Bridge, useValue: bridge }] });
  const page: HTMLElement = TestBed.createComponent(DifferentialPairs).nativeElement;
  document.body.replaceChildren(page);
  const button = (text: string) => [...page.querySelectorAll('button')].find((b) => b.textContent!.trim().startsWith(text))!;
  const send = (type: string, [x, y]: number[]) => page.querySelector('.canvas')!.dispatchEvent(new MouseEvent(type, { clientX: x * 20, clientY: y * 20, bubbles: true }));
  const click = (at: number[]) => ['pointermove', 'pointerdown', 'pointerup'].forEach((type) => send(type, at));
  const right = (from: number[], to = from) => [['pointerdown', from], ['pointermove', to], ['pointerup', to]].forEach(([type, [x, y]]: any) =>
    page.querySelector('.canvas')!.dispatchEvent(new MouseEvent(type, { clientX: x * 20, clientY: y * 20, button: 2, bubbles: true })));
  const press = (key: string, options = {}) => document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...options }));
  const last = (command: string) => calls.filter((call) => call.command === command).at(-1)?.args;
  return { page, calls, button, send, click, right, press, last };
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

  it('selects a track beside its pad, and draws from the mark of the pad', async () => {
    const { page, button, click, last } = open();
    await see(() => expect(page.querySelector('.target')).toBeTruthy());
    click([1, 1]);
    click([9, 2]);
    await see(() => expect(button('J5 to U13').textContent).toContain('Drawn'));
    const [a, b] = last('check').traces[0].legs[0].options[0][0].slice(-2);
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const beside = [0, 1].map((i) => b[i] + ((a[i] - b[i]) * Math.min(length, 0.5)) / length);
    click(beside);
    // The button was already there: it has to have time to go away.
    await new Promise((done) => setTimeout(done, 100));
    expect(button('Delete this one')).toBeTruthy();
    expect(page.textContent).not.toContain('Click to fix a corner');
    click(b);
    await see(() => expect(page.textContent).toContain('Click to fix a corner'));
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
    // The corner is only seen once it is chosen.
    expect(page.querySelectorAll('.handle').length).toBe(0);
    click([5, 6]);
    await see(() => expect(page.querySelectorAll('.handle.on').length).toBe(1));
    press('Delete');
    await see(() => expect(page.querySelectorAll('.handle').length).toBe(0));
    expect(button('J5 to U13').textContent).toContain('Drawn');
    press('Delete');
    await see(() => expect(page.querySelectorAll('.n').length).toBe(0));
  });

  it('says that it could not check what is drawn, and places nothing old', async () => {
    const broken = { is: false };
    const { page, button, click, send, calls } = open({ broken });
    const undo = () => page.querySelector<HTMLButtonElement>('[aria-label="Undo"]')!;
    const track = () => page.querySelector('.trace .n')?.getAttribute('d');
    await see(() => expect(page.querySelector('.target')).toBeTruthy());
    click([1, 1]);
    send('pointermove', [5, 2]);
    await see(() => expect(track()).toBeTruthy());
    const before = track();
    broken.is = true;
    click([5, 8]);
    await see(() => expect(page.textContent).toContain('could not be checked: It broke'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(page.querySelectorAll('.handle').length).toBe(0);
    expect(track()).toBe(before);

    broken.is = false;
    click([5, 8]);
    await see(() => expect(page.querySelector('.handle')?.getAttribute('cy')).toBe('8'));
    expect(page.textContent).not.toContain('It broke');
    expect(undo().disabled).toBe(false);

    broken.is = true;
    send('pointermove', [7, 9]);
    await see(() => expect(page.textContent).toContain('It broke'));
    button('Place').click();
    await see(() => expect(page.textContent).toContain('Nothing was placed'));
    expect(calls.some(({ command }) => command === 'draw')).toBe(false);
    broken.is = false;
    button('Place').click();
    await see(() => expect(calls.some(({ command }) => command === 'draw')).toBe(true));
  });

  it('checks again what was being checked when the board was read', async () => {
    const clashes: object[] = [];
    const { page, click, send, calls } = open({ clashes, checkMs: 150 });
    await see(() => expect(page.querySelector('.target')).toBeTruthy());
    click([1, 1]);
    send('pointermove', [5, 2]);
    await see(() => expect(page.querySelector('.trace .n')).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const count = calls.length;
    send('pointermove', [6, 7]);
    await see(() => expect(calls.slice(count).some(({ command }) => command === 'check')).toBe(true));
    // The answer on its way is still of the board from before.
    clashes.push({ what: 'a via of GND', parts: [], spots: [[6, 7]] });
    window.dispatchEvent(new Event('focus'));
    await see(() => expect(page.textContent).toContain('Too close to a via of GND.'));
  });

  it('says that what is drawn is not saved, and tries again', async () => {
    const broken = { save: true };
    const { page, click, last } = open({ broken });
    await see(() => expect(page.querySelector('.target')).toBeTruthy());
    click([1, 1]);
    click([9, 2]);
    await see(() => expect(page.textContent).toContain('What you draw is not being saved in the project: The disk is full'));
    broken.save = false;
    await vi.waitFor(() => expect(page.textContent).not.toContain('The disk is full'), 8000);
    expect(last('save').draft.traces.length).toBe(1);
  }, 15000);

  it('leaves what a button does for after the clicks before it', async () => {
    const { page, button, click } = open();
    await see(() => expect(page.querySelector('.target')).toBeTruthy());
    const undo = () => page.querySelector<HTMLButtonElement>('[aria-label="Undo"]')!;
    click([1, 1]);
    await see(() => expect(undo().disabled).toBe(false));
    click([5, 6]);
    undo().click();
    // Before the corner, it would undo the start of the pair.
    await see(() => expect(page.querySelector<HTMLButtonElement>('[aria-label="Redo"]')!.disabled).toBe(false));
    expect(page.textContent).toContain('Click to fix a corner');
    expect(button('J5 to U13').textContent).not.toContain('Drawn');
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

  it('suggests with the sizes that were typed, also if the search is slow', async () => {
    const saved = { traces: [], sizes: { 'CAN_N,CAN_P': { layers: { 3: { width: 0.3, gap: 0.3 } } } } };
    const { page, button, calls } = open({ saved, searchMs: 300 });
    await see(() => expect(button('J5 to U13')).toBeTruthy());
    button('J5 to U13').click();
    await see(() => expect(button('Suggest a route')).toBeTruthy());
    button('Suggest a route').click();
    await see(() => expect(page.querySelector('.line.n')?.getAttribute('stroke-width')).toBe('0.3'));
    const asked = calls.filter(({ command, args }) => command === 'preview' && args.ends?.length).map(({ args: { values } }) => [values.layer, values.width, values.gap]);
    expect(asked.every((values) => values.join() === '3,0.3,0.3')).toBe(true);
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

  it('moves the straight piece that is taken by one of its tracks, in one step and without a jump', async () => {
    const { page, button, send, last } = open({ routed: ROUTED });
    await see(() => expect(button('J1 to U1')).toBeTruthy());
    button('J1 to U1').click();
    send('pointermove', [6, 9.8]);
    await see(() => expect(page.querySelectorAll('.piece').length).toBe(2));
    send('pointerdown', [6, 9.8]);
    for (const y of [10.4, 11, 11.8]) send('pointermove', [6, y]);
    send('pointerup', [6, 11.8]);
    await see(() => expect(button('Apply to KiCad').disabled).toBe(false));
    button('Apply to KiCad').click();
    await see(() => expect(last('draw')).toBeTruthy());
    const [[n, p]] = last('draw').traces[0].legs[0].options;
    // By the 2 mm of the pointer, and not to where it is.
    expect([Math.max(...n.map(([, y]: number[]) => y)), Math.max(...p.map(([, y]: number[]) => y))]).toEqual([11.8, 12.2]);
    expect([n[0], n.at(-1), n.length]).toEqual([[1, 9.8], [11, 9.8], 6]);
  });

  it('moves the piece also when it is taken by a corner, without showing it', async () => {
    const { page, button, click, send } = open();
    await see(() => expect(page.querySelector('.target')).toBeTruthy());
    click([1, 1]);
    click([5, 6]);
    click([9, 2]);
    await see(() => expect(button('J5 to U13').textContent).toContain('Drawn'));
    send('pointermove', [5, 6]);
    send('pointerdown', [5, 6]);
    send('pointermove', [5, 6.6]);
    send('pointermove', [5, 6.8]);
    await see(() => expect(page.querySelectorAll('.piece').length).toBe(2));
    expect(page.querySelectorAll('.handle').length).toBe(0);
    send('pointerup', [5, 6.6]);
    await see(() => expect(button('J5 to U13').textContent).toContain('Drawn'));
    expect(page.querySelectorAll('.handle').length).toBe(0);
  });

  for (const isSelected of [true, false]) {
    it(`moves both vias when one of them is taken without a jump, ${isSelected ? 'selected' : 'not selected yet'}`, async () => {
      const leg = (layer: number, from: number, to: number) => ({
        layer, width: 0.2, gap: 0.2, corners: [], first: [from, 10], last: [to, 10], paths: [[[from, from < 6 ? 9.8 : 9.65], [to, to > 6 ? 9.8 : 9.65]], [[from, from < 6 ? 10.2 : 10.35], [to, to > 6 ? 10.2 : 10.35]]],
      });
      const vias = [0, 1].map((net) => ({ net, at: [6, net ? 10.35 : 9.65], diameter: 0.45, drill: 0.2 }));
      const route = { ...ROUTED.route, legs: [leg(3, 1, 6), leg(34, 6, 11)], vias: [vias.map(({ at }) => at)], via: 0.45, drill: 0.2 };
      const { page, button, send, last } = open({ routed: { ...ROUTED, vias, route } });
      await see(() => expect(button('J1 to U1')).toBeTruthy());
      if (isSelected) {
        button('J1 to U1').click();
        send('pointermove', [6, 9.5]);
        await see(() => expect(page.querySelectorAll('.piece').length).toBe(2));
        expect(+page.querySelector('.piece')!.getAttribute('stroke-width')!).toBeGreaterThan(0.45);
      }
      // By its ring, outside the circle between both.
      drag(send, [6, 9.5], [7, 12.5]);
      await see(() => expect(button('Apply to KiCad').disabled).toBe(false));
      button('Apply to KiCad').click();
      await see(() => expect(last('draw')).toBeTruthy());
      const [[n, p]] = last('draw').traces[0].vias;
      expect([(n[0] + p[0]) / 2, (n[1] + p[1]) / 2]).toEqual([expect.closeTo(7), expect.closeTo(13)]);
    });
  }

  it('splits a piece from the menu of the right button, and moves only one half', async () => {
    const { page, button, right, send, press, last } = open({ routed: ROUTED });
    await see(() => expect(button('J1 to U1')).toBeTruthy());
    right([6, 9.8], [8, 9.8]);
    right([30, 30]);
    expect(page.querySelector('app-context-menu')).toBeNull();
    right([6, 9.8]);
    await see(() => expect(button('Split here')).toBeTruthy());
    expect(button('Remove split')).toBeFalsy();
    button('Split here').click();
    await see(() => expect(page.querySelectorAll('.split').length).toBe(1));
    // Nothing of the pair changed.
    expect(button('J1 to U1').textContent).toContain('In KiCad');
    right([6, 9.8]);
    await see(() => expect(button('Remove split')).toBeTruthy());
    button('Remove split').click();
    await see(() => expect(page.querySelectorAll('.split').length).toBe(0));
    press('z', { ctrlKey: true });
    await see(() => expect(page.querySelectorAll('.split').length).toBe(1));

    drag(send, [8, 9.8], [8, 11]);
    await see(() => expect(button('J1 to U1').textContent).toContain('Changed'));
    expect(page.querySelectorAll('.split').length).toBe(0);
    await see(() => expect(button('Apply to KiCad').disabled).toBe(false));
    button('Apply to KiCad').click();
    await see(() => expect(last('draw')).toBeTruthy());
    const [[n]] = last('draw').traces[0].legs[0].options;
    expect(n[1][0]).toBeCloseTo(6, 0);
    expect(n[1][1]).toBe(9.8);
  });

  it('separates N and P from the menu, and then a drag moves only one of them', async () => {
    const { page, button, right, send, press, last } = open({ routed: ROUTED });
    await see(() => expect(button('J1 to U1')).toBeTruthy());
    drag(send, [8, 9.8], [8, 9]);
    await see(() => expect(button('J1 to U1').textContent).toContain('Changed'));
    // It is still a pair, however it was dragged.
    expect(page.textContent).not.toContain('N and P go on separate tracks');
    right([8, 9]);
    await see(() => expect(button('Separate N and P')?.disabled).toBe(false));
    button('Separate N and P').click();
    await see(() => expect(page.textContent).toContain('N and P go on separate tracks'));
    const paths = () => last('check').traces.at(-1).legs[0].options[0];
    await see(() => expect(paths().flat().every(([, y]: number[]) => y > 9.3)).toBe(true));
    const [n, p] = paths();
    drag(send, [8, n[1][1]], [8, n[1][1] - 1]);
    await see(() => expect(Math.min(...paths()[0].map(([, y]: number[]) => y))).toBeLessThan(Math.min(...n.map(([, y]: number[]) => y)) - 0.8));
    expect(paths()[1]).toEqual(p);
    for (let i = 0; i < 2; i++) press('z', { ctrlKey: true });
    await see(() => expect(page.textContent).not.toContain('N and P go on separate tracks'));
  });

  it('moves only one way out of the pads with Shift', async () => {
    const grab = vi.spyOn(Sketch.prototype, 'grab');
    const { page, button } = open({ routed: ROUTED });
    await see(() => expect(button('J1 to U1')).toBeTruthy());
    for (const shiftKey of [false, true]) {
      for (const [type, x, y] of [['pointerdown', 8, 9.8], ['pointermove', 8, 9], ['pointerup', 8, 9]] as [string, number, number][]) {
        page.querySelector('.canvas')!.dispatchEvent(new MouseEvent(type, { clientX: x * 20, clientY: (y - (shiftKey ? 0.8 : 0)) * 20, bubbles: true, shiftKey }));
      }
      expect(grab.mock.lastCall![3]).toBe(shiftKey);
      await see(() => expect(button('J1 to U1').textContent).toContain('Changed'));
    }
    grab.mockRestore();
  });

  it('undoes a split half in one step, and deletes the pair from the menu', async () => {
    const { page, button, right, send, press } = open({ routed: ROUTED });
    await see(() => expect(button('J1 to U1')).toBeTruthy());
    right([6, 9.8]);
    await see(() => expect(button('Split here')).toBeTruthy());
    button('Split here').click();
    drag(send, [8, 9.8], [8, 11]);
    await see(() => expect(button('J1 to U1').textContent).toContain('Changed'));
    press('z', { ctrlKey: true });
    await see(() => expect(button('J1 to U1').textContent).toContain('In KiCad'));
    button('J1 to U1').click();
    await see(() => expect(page.querySelectorAll('.split').length).toBe(1));
    right([4, 10.2]);
    await see(() => expect(button('Delete this pair')).toBeTruthy());
    button('Delete this pair').click();
    await see(() => expect(page.textContent).toContain('Deleted when you apply'));
  });

  it('says in the menu why it cannot be split', async () => {
    const { button, right } = open({ routed: { ...ROUTED, route: null, reason: 'Its tracks branch.' } });
    await see(() => expect(button('J1 to U1')).toBeTruthy());
    right([6, 9.8]);
    await see(() => expect(button('Split here')?.disabled).toBe(true));
    expect(button('Split here').textContent).toContain('Not from here');
    expect(button('Delete this pair').disabled).toBe(false);
  });

  it('undoes a whole drag at once', async () => {
    const { button, send, press } = open({ routed: ROUTED });
    await see(() => expect(button('J1 to U1')).toBeTruthy());
    button('J1 to U1').click();
    send('pointerdown', [6, 9.8]);
    for (const y of [10.4, 11, 11.8]) send('pointermove', [6, y]);
    send('pointerup', [6, 11.8]);
    await see(() => expect(button('J1 to U1').textContent).toContain('Changed'));
    press('z', { ctrlKey: true });
    await see(() => expect(button('J1 to U1').textContent).toContain('In KiCad'));
  });

  it('marks a routed pair to be deleted, and its pads can be drawn again', async () => {
    const { page, button, click, press, last } = open({ routed: ROUTED });
    await see(() => expect(button('J1 to U1')).toBeTruthy());
    button('J1 to U1').click();
    press('Delete');
    await see(() => expect(button('J1 to U1').textContent).toContain('Deleted'));
    expect(page.querySelectorAll('.routed').length).toBe(0);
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
    await see(() => expect(last('save')?.draft).toEqual({ traces: [], sizes: {}, gone: ['r1'], splits: [] }));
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
    await see(() => expect(page.querySelectorAll('.trace > .trace').length).toBe(1));
    press('Delete');
    await see(() => expect(last('save')).toEqual({ draft: null }));
  });
});
