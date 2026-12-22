import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';

import { Bridge } from '../../core/bridge';
import { rect } from './design';
import { LabelEditor } from './label-editor';

const DRAFT = { items: [rect({ width: 5 })], origin: [3, 4], back: false, reference: '', label: null };
const FREE = { pads: [], silk: [], label: false, loose: false, outside: false, openEdge: false, mark: '' };

describe('LabelEditor', () => {
  let calls: [string, any][];
  let page: HTMLElement;
  const sent = (command: string) => calls.filter(([name]) => name === command).map(([, args]) => args);
  const button = (text: string) => [...page.querySelectorAll('button')].find((b) => b.textContent!.trim() === text)!;
  const status = () => page.querySelector('.status')!.textContent!;

  beforeEach(() => {
    calls = [];
    const answers: Record<string, unknown> = {
      board: { file: 'a.kicad_pcb', project: 'a', kicad: '10' },
      open: { folder: 'a', fonts: [], templates: [], shared: [], grid: { step: 0.5, own: [] }, path: 'a/a.kicad_pcb', draft: DRAFT },
      drawing: { parts: [], loose: { front: [], back: [] }, outline: '', bounds: [0, 0, 10, 10] },
      selection: [], measure: [], check: { ...FREE, pads: ['J1'], mark: 'M0 0Z' }, place: { id: 'x', updated: false },
      share: [{ id: 's', name: 'Two pins', items: DRAFT.items }],
    };
    const bridge = {
      call: async (_tool: string, command: string, args?: unknown) => {
        calls.push([command, args]);
        return answers[command];
      },
      progress: async () => null,
      cancel: async () => undefined,
    };
    TestBed.configureTestingModule({ imports: [LabelEditor], providers: [provideRouter([]), { provide: Bridge, useValue: bridge }] });
    page = TestBed.createComponent(LabelEditor).nativeElement;
    document.body.append(page);
  });

  it('offers the label left without placing, warns about its place, and forgets it once placed', async () => {
    await vi.waitFor(() => expect(button('Restore it')).toBeTruthy());
    expect(sent('keep_draft')).toEqual([]);
    button('Restore it').click();
    await vi.waitFor(() => expect(status()).toContain('It covers pads of J1'));
    expect(page.querySelector('.clash')!.getAttribute('d')).toBe('M0 0Z');
    expect(button('Restore it')).toBeUndefined();
    expect(sent('check')[0]).toMatchObject({ origin: [3, 4], back: false, own: '' });

    button('Place label').click();
    await vi.waitFor(() => expect(status()).toContain('Label placed'));
    expect(status()).toContain('It covers pads of J1');
    await vi.waitFor(() => expect(sent('keep_draft').at(-1)).toEqual({ path: 'a/a.kicad_pcb', draft: null }));
  });

  it('forgets the label when it is discarded', async () => {
    await vi.waitFor(() => expect(button('Discard it')).toBeTruthy());
    button('Discard it').click();
    await vi.waitFor(() => expect(sent('keep_draft')).toEqual([{ path: 'a/a.kicad_pcb', draft: null }]));
  });

  it('saves a template for all projects', async () => {
    await vi.waitFor(() => expect(button('Restore it')).toBeTruthy());
    button('Restore it').click();
    await vi.waitFor(() => expect(page.querySelector('.save')).toBeTruthy());
    [...page.querySelectorAll('label')].find((l) => l.textContent!.trim() === 'All projects')!.click();
    const name = page.querySelector<HTMLInputElement>('.save input')!;
    name.value = 'Two pins';
    name.dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(button('Save').disabled).toBe(false));
    button('Save').click();
    await vi.waitFor(() => expect(page.querySelector('.templates')!.textContent).toContain('All projects'));
    expect(sent('share')[0].template).toMatchObject({ name: 'Two pins', items: [{ width: 5 }] });
    expect(sent('save')).toEqual([]);
  });
});
