import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';

import { Bridge } from '../../core/bridge';
import { RouteShielding } from './route-shielding';

const OPTIONS = {
  net: 'GND', copper: 0.5, drill: 0.3, extraClearance: 0, refill: true,
  pitch: 1, offset: 0.5, side: 'both', crossZones: [], tracks: [],
};
const ANSWERS: Record<string, unknown> = {
  board: { file: 'a.kicad_pcb', project: 'a', kicad: '10' },
  defaults: { nets: ['GND'], options: OPTIONS },
  nets: ['GND'], selection: ['x'], advanced: false, highlight_group: [], review: [],
  groups: [{ id: 'g', name: 'g', net: 'GND', vias: 9, created: 0, copper: 0.5, options: { ...OPTIONS, tracks: ['a'] } }],
  added_tracks: ['b', 'c'],
  preview: { vias: [], skipped: 0, reason: '', problem: '', route: [], arrows: '', zones: [], focus: null, board: null, inTheWay: [], skips: [] },
};

describe('RouteShielding', () => {
  it('includes the new tracks of the route when a group is edited, and lets them be left out', async () => {
    const previewed: string[][] = [];
    const bridge = {
      call: async (_tool: string, command: string, args?: any) => {
        if (command === 'preview') previewed.push(args.options?.tracks);
        return ANSWERS[command];
      },
      progress: async () => null,
      cancel: async () => undefined,
    };
    TestBed.configureTestingModule({
      imports: [RouteShielding],
      providers: [provideRouter([]), { provide: Bridge, useValue: bridge }],
    });
    const page: HTMLElement = TestBed.createComponent(RouteShielding).nativeElement;
    document.body.append(page);
    const press = async (text: string) => {
      const find = () => [...page.querySelectorAll('button')].find((b) => b.textContent!.trim() === text && !b.disabled);
      await vi.waitFor(() => expect(find()).toBeTruthy());
      find()!.click();
    };

    await press('Edit');
    await vi.waitFor(() => expect(page.textContent).toContain('2 new tracks of the route are included.'));
    await vi.waitFor(() => expect(previewed.at(-1)).toEqual(['a', 'b', 'c']));
    await press('Leave them out');
    await vi.waitFor(() => expect(previewed.at(-1)).toEqual(['a']));
    expect(page.textContent).not.toContain('new tracks');
  });

  it('selects the tracks from the preview, without moving the view, also when a group is edited', async () => {
    const line = (id: string, route: number, y: number) => ({ id, route, width: 0.2, points: [[0, y], [10, y]] });
    const board = {
      outline: '', bounds: [0, 0, 100, 100], zones: [], tracks: [], pads: [], vias: [], holes: [],
      picks: [line('a', 0, 10), line('b', 0, 20), line('c', 1, 50)],
    };
    let inKiCad: string[] = [];
    const sent: string[][] = [];
    const previewed: unknown[] = [];
    const answers: Record<string, unknown> = { ...ANSWERS, added_tracks: [] };
    const bridge = {
      call: async (_tool: string, command: string, args?: any) => {
        if (command === 'selection') return inKiCad;
        if (command === 'select') sent.push((inKiCad = args.ids));
        if (command !== 'preview') return answers[command];
        previewed.push([args.options?.tracks, inKiCad]);
        return { ...(ANSWERS['preview'] as object), board, focus: inKiCad.length ? [0, 10, 10, 20] : null };
      },
      progress: async () => null,
      cancel: async () => undefined,
    };
    TestBed.configureTestingModule({
      imports: [RouteShielding],
      providers: [provideRouter([]), { provide: Bridge, useValue: bridge }],
    });
    const page: HTMLElement = TestBed.createComponent(RouteShielding).nativeElement;
    document.body.append(page);
    await vi.waitFor(() => expect(previewed.length).toBeGreaterThan(0));
    const canvas = await vi.waitFor(() => page.querySelector('svg.canvas')!);
    Object.assign(canvas, { setPointerCapture: () => undefined, getScreenCTM: () => ({ inverse: () => ({}) }) });
    vi.stubGlobal('DOMPoint', class { constructor(readonly x: number, readonly y: number) {} matrixTransform() { return this; } });
    const drag = (from: number[], to: number[], keys = {}) => {
      for (const [type, [x, y]] of [['pointerdown', from], ['pointermove', to], ['pointerup', to]] as const) {
        canvas.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, buttons: 1, ...keys }));
      }
    };
    const click = (x: number, y: number, keys = {}) => drag([x, y], [x, y], keys);
    await vi.waitFor(() => expect(canvas.getAttribute('viewBox')).toBe('-8 -8 116 116'));

    click(5, 10.5);
    await vi.waitFor(() => expect(previewed.at(-1)).toEqual([[], ['a']]));
    click(5, 20, { ctrlKey: true });
    await vi.waitFor(() => expect(previewed.at(-1)).toEqual([[], ['a', 'b']]));
    // A rectangle takes what it touches.
    drag([8, 5], [12, 15]);
    await vi.waitFor(() => expect(previewed.at(-1)).toEqual([[], ['a']]));
    [...page.querySelectorAll('label')].find((l) => l.textContent!.trim() === 'Whole routes')!.click();
    click(5, 10.5);
    await vi.waitFor(() => expect(previewed.at(-1)).toEqual([[], ['a', 'b']]));
    await vi.waitFor(() => expect(canvas.querySelector('.picked')!.getAttribute('d')).toBe('M0 10L10 10M0 20L10 20'));
    expect(canvas.getAttribute('viewBox')).toBe('-8 -8 116 116');

    const edit = [...page.querySelectorAll('button')].find((b) => b.textContent!.trim() === 'Edit')!;
    edit.click();
    await vi.waitFor(() => expect(previewed.at(-1)).toEqual([['a'], ['a', 'b']]));
    // An empty place does not leave the group without tracks.
    click(90, 90);
    click(5, 50, { ctrlKey: true });
    await vi.waitFor(() => expect(previewed.at(-1)).toEqual([[], ['a', 'c']]));
    expect(sent).toEqual([['a'], ['a', 'b'], ['a'], ['a', 'b'], ['a', 'c']]);
    vi.unstubAllGlobals();
    page.remove();
  });
});
