import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';

import { Bridge } from '../../core/bridge';
import { cornersInside, ZoneCornerRounding } from './zone-corner-rounding';

const SQUARE = [[0, 0], [10, 0], [10, 10], [0, 10]];
const STATE = {
  zone: 'GND on F.Cu', version: { id: 'z', shape: '1' }, side: 'front', outline: SQUARE, holes: [], alreadyRounded: 0,
  canRestore: false, maxError: 1, overlapFit: 90, radius: 2, refill: true,
  corners: SQUARE.map(([x, y]) => ({ x, y, angle: 90, enabled: false, radius: 1, status: '' })),
};
const ANSWERS: Record<string, unknown> = {
  board: { file: 'a.kicad_pcb', project: 'a', kicad: '10' },
  load: STATE,
  preview: STATE,
  selection: null,
};

describe('ZoneCornerRounding', () => {
  it('finds the corners inside a rectangle drawn in any direction', () => {
    const corners = STATE.corners;
    expect(cornersInside(corners, [[12, 12], [5, -2]])).toEqual([1, 2]);
    expect(cornersInside(corners, [[1, 1], [2, 2]])).toEqual([]);
  });

  it('changes all the selected corners at once', async () => {
    const bridge = {
      call: async (_tool: string, command: string) => ANSWERS[command],
      progress: async () => null,
      cancel: async () => undefined,
    };
    TestBed.configureTestingModule({
      imports: [ZoneCornerRounding],
      providers: [provideRouter([]), { provide: Bridge, useValue: bridge }],
    });
    const fixture = TestBed.createComponent(ZoneCornerRounding);
    const page: HTMLElement = fixture.nativeElement;
    document.body.append(page);
    await vi.waitFor(() => expect(page.querySelectorAll('tbody tr').length).toBe(4));
    const row = (i: number) => page.querySelectorAll<HTMLElement>('tbody tr')[i];
    const click = (i: number, keys: MouseEventInit = {}) => row(i).dispatchEvent(new MouseEvent('click', { bubbles: true, ...keys }));
    const radii = () => [...page.querySelectorAll<HTMLInputElement>('.radius')].map((input) => input.value);
    const button = (text: string) => [...page.querySelectorAll('button')].find((b) => b.textContent!.includes(text))!;

    expect(button('Set selected').disabled).toBe(true);
    click(0);
    click(2, { ctrlKey: true });
    await vi.waitFor(() => expect(button('Set selected (2)')).toBeTruthy());
    button('Set selected').click();
    await vi.waitFor(() => expect(radii()).toEqual(['2', '1', '2', '1']));

    const input = row(2).querySelector<HTMLInputElement>('.radius')!;
    input.dispatchEvent(new Event('focus'));
    input.value = '3,5';
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => expect(radii()).toEqual(['3.5', '1', '3.5', '1']));

    click(1);
    click(3, { shiftKey: true });
    await vi.waitFor(() => expect(button('Set selected (3)')).toBeTruthy());
    row(3).querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
    await vi.waitFor(() =>
      expect([...page.querySelectorAll<HTMLInputElement>('tbody input[type=checkbox]')].map((c) => c.checked)).toEqual([true, true, true, true]),
    );
  });
});
