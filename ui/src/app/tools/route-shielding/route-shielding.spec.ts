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
});
