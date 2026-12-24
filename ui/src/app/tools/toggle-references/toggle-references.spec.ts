import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';

import { Bridge } from '../../core/bridge';
import { ToggleReferences } from './toggle-references';

const part = (reference: string, change = {}) => ({
  id: reference, reference, type: reference.replace(/\d/g, ''), fragile: false, visible: true, back: false,
  box: [0, 0, 1, 1], strokes: [], pads: [], ...change,
});
const DRAWING = {
  parts: [part('R1'), part('R2', { box: [5, 0, 1, 1] }), part('C1', { visible: false }), part('U1', { fragile: true })],
  losses: { R1: { reference: 'R1', kinds: ['group'] }, U1: { reference: 'U1', kinds: ['hatch'] } },
  outline: '', bounds: [0, 0, 10, 10],
};

describe('ToggleReferences', () => {
  it('says what changes with the chosen types, and applies only that', async () => {
    const calls: unknown[][] = [];
    const answers: Record<string, unknown> = {
      board: { file: 'a.kicad_pcb', project: 'a', kicad: '10' }, selection: [], drawing: DRAWING, apply: { shown: 0, hidden: 1 },
    };
    const bridge = {
      call: async (_tool: string, command: string, args?: unknown) => {
        calls.push([command, args]);
        return answers[command];
      },
      progress: async () => null,
      cancel: async () => undefined,
    };
    TestBed.configureTestingModule({
      imports: [ToggleReferences],
      providers: [provideRouter([]), { provide: Bridge, useValue: bridge }],
    });
    const fixture = TestBed.createComponent(ToggleReferences);
    const page: HTMLElement = fixture.nativeElement;
    document.body.append(page);
    const status = () => page.querySelector('.status')!.textContent!;
    const label = (text: string) => [...page.querySelectorAll('label')].find((l) => l.textContent!.trim().startsWith(text))!;
    const button = (text: string) => [...page.querySelectorAll('button')].find((b) => b.textContent!.trim() === text)!;

    const legend = () => [...page.querySelectorAll('.legend li')].map((li) => li.className);

    await vi.waitFor(() => expect(status()).toContain('2 references will be hidden. 1 was already hidden.'));
    expect(legend()).toEqual(['hidden', 'kept']);
    label('Invert').click();
    await vi.waitFor(() => expect(status()).toContain('1 reference will be shown, 2 hidden.'));
    expect(status()).toContain('Not changed: U1.');
    expect(status()).toContain('The groups inside R1 will');

    label('R (2)').click();
    await vi.waitFor(() => expect(status()).toContain('1 reference will be shown.'));
    expect(page.querySelector('summary')!.textContent).toContain('(1 left out)');
    expect(status()).not.toContain('R1');

    expect(page.querySelectorAll('.reference.shown').length).toBe(1);
    expect(page.querySelectorAll('.reference.kept').length).toBe(3);
    label('Hide').click();
    await vi.waitFor(() => expect(status()).toContain('Nothing to change: 1 reference was already hidden.'));
    expect(page.querySelectorAll('.reference').length).toBe(3);
    label('Invert').click();

    button('None').click();
    await vi.waitFor(() => expect(button('Invert references').disabled).toBe(true));
    label('R (2)').click();
    await vi.waitFor(() => expect(status()).toContain('2 references will be hidden.'));
    button('Invert 2 references').click();
    await vi.waitFor(() => expect(status()).toContain('1 reference hidden'));
    expect(calls.find(([command]) => command === 'apply')![1]).toEqual({ action: 'toggle', scope: 'all', skip_types: ['C', 'U'] });

    // A click in the preview selects in KiCad, and only that changes.
    const canvas = page.querySelector('svg.canvas')!;
    Object.assign(canvas, { setPointerCapture: () => undefined, getScreenCTM: () => ({ inverse: () => ({}) }) });
    vi.stubGlobal('DOMPoint', class { constructor(readonly x: number, readonly y: number) {} matrixTransform() { return this; } });
    for (const type of ['pointerdown', 'pointerup']) canvas.dispatchEvent(new MouseEvent(type, { clientX: 5.5, clientY: 0.5 }));
    vi.unstubAllGlobals();
    await vi.waitFor(() => expect(calls.find(([command]) => command === 'select')![1]).toEqual({ ids: ['R2'] }));
    page.remove();
  });
});
