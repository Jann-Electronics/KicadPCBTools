import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';

import { Bridge } from '../../core/bridge';
import { ViaStitching } from './via-stitching';

const ZONE = { id: 'z', name: 'Zone 1', net: 'GND', layers: ['F.Cu'], size: [1, 1], copper: 1, vias: 0 };
const ANSWERS: Record<string, unknown> = {
  board: { file: 'a.kicad_pcb', project: 'a', kicad: '10' },
  defaults: {
    nets: ['GND'],
    options: {
      net: 'GND', copper: 0.5, drill: 0.3, extraClearance: 0, refill: true,
      fill: 'area', edgeGap: 0.5, grid: 1, pattern: 'rectangular', skipZones: [], crossZones: [], singleZones: [],
    },
  },
  nets: ['GND'],
  selection: [],
  groups: [],
  advanced: false,
  preview: {
    vias: [], skipped: 0, reason: '', problem: '', route: [], arrows: '', zones: ['z'], focus: null, board: null,
    targets: [{ ...ZONE, problem: 'Copper on one layer only' }], inTheWay: [], netZones: { GND: 1 }, skips: [],
  },
};

describe('ViaStitching', () => {
  it('says in the simple view what is wrong and what was changed in the advanced one', async () => {
    const saved: unknown[] = [];
    const bridge = {
      call: async (_tool: string, command: string, args?: unknown) => {
        if (command === 'set_advanced') saved.push(args);
        return ANSWERS[command];
      },
      progress: async () => null,
      cancel: async () => undefined,
    };
    TestBed.configureTestingModule({
      imports: [ViaStitching],
      providers: [provideRouter([]), { provide: Bridge, useValue: bridge }],
    });
    const fixture = TestBed.createComponent(ViaStitching);
    const page: HTMLElement = fixture.nativeElement;
    document.body.append(page);
    const toggle = () => page.querySelector<HTMLButtonElement>('.toggle')!;

    await vi.waitFor(() => expect(page.textContent).toContain('1 zone gets no vias.'));
    expect(page.querySelector('app-zone-list')).toBeNull();
    expect(toggle().textContent).not.toContain('change');

    page.querySelector<HTMLButtonElement>('.notice button')!.click();
    await vi.waitFor(() => expect(page.querySelector('app-zone-list')).toBeTruthy());
    page.querySelector<HTMLInputElement>('app-zone-list li input')!.click();
    [...page.querySelectorAll('label')].find((l) => l.textContent!.includes('Refill'))!.querySelector('input')!.click();
    toggle().click();
    await vi.waitFor(() => expect(page.querySelector('app-zone-list')).toBeNull());
    expect(toggle().textContent).toContain('2 changes');
    expect(saved).toEqual([{ is_open: true }, { is_open: false }]);
  });
});
