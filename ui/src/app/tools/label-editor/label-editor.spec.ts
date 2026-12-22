import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';

import { Bridge } from '../../core/bridge';
import { rect } from './design';
import { LabelEditor } from './label-editor';

const DRAFT = { items: [rect({ width: 5 })], origin: [3, 4], back: false, reference: '', cut: { pads: true, silk: false, loose: false, edge: false, clearance: 0.3 }, label: null };
const FREE = { pads: [], bare: false, cut: false, empty: false, fine: false, silk: [], label: false, loose: false, outside: false, openEdge: false, mark: '' };

describe('LabelEditor', () => {
  let calls: [string, any][];
  let page: HTMLElement;
  let answers: Record<string, any>;
  const sent = (command: string) => calls.filter(([name]) => name === command).map(([, args]) => args);
  const button = (text: string) => [...page.querySelectorAll('button')].find((b) => b.textContent!.trim() === text)!;
  const status = () => page.querySelector('.status')!.textContent!;

  beforeEach(() => {
    calls = [];
    Element.prototype.scrollIntoView = () => undefined;
    answers = {
      board: { file: 'a.kicad_pcb', project: 'a', kicad: '10' },
      open: { folder: 'a', fonts: [], templates: [], shared: [], grid: { step: 0.5, own: [] }, cut: { pads: true, silk: true, loose: false, edge: false, clearance: 0.2 }, path: 'a/a.kicad_pcb', draft: DRAFT },
      drawing: { parts: [], loose: { front: [], back: [] }, exposed: { front: [{ d: 'M3 4h1v1Z', box: [3, 4, 4, 5] }, { d: 'M90 90h1v1Z', box: [90, 90, 91, 91] }], back: [] }, componentSilk: { front: [{ d: 'M5 4h1v1Z', box: [5, 4, 6, 5] }], back: [] }, looseSilk: { front: [{ d: 'M5.5 4h1v1Z', box: [5.5, 4, 6.5, 5] }], back: [] }, outline: '', area: 'M0 0H10V10H0Z', bounds: [0, 0, 10, 10] },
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

    button('Place drawing').click();
    await vi.waitFor(() => expect(status()).toContain('Drawing placed'));
    expect(status()).toContain('It covers pads of J1');
    await vi.waitFor(() => expect(sent('keep_draft').at(-1)).toEqual({ path: 'a/a.kicad_pcb', draft: null }));
  });

  it('forgets the label when it is discarded', async () => {
    await vi.waitFor(() => expect(button('Discard it')).toBeTruthy());
    button('Discard it').click();
    await vi.waitFor(() => expect(sent('keep_draft')).toEqual([{ path: 'a/a.kicad_pcb', draft: null }]));
  });

  it('cuts the label around the pads and the silkscreen near it, as chosen', async () => {
    await vi.waitFor(() => expect(button('Restore it')).toBeTruthy());
    button('Restore it').click();
    const cuts = () => [...page.querySelectorAll('mask g[stroke-linejoin=round] path')].map((path) => path.getAttribute('d'));
    const toggle = (text: string) => [...page.querySelectorAll('label')].find((l) => l.textContent!.includes(text))!.click();
    await vi.waitFor(() => expect(cuts()).toEqual(['M3 4h1v1Z']));
    expect(page.querySelector('mask g[stroke-linejoin=round]')!.getAttribute('stroke-width')).toBe('0.6');
    toggle('Silkscreen of components');
    await vi.waitFor(() => expect(cuts()).toEqual(['M3 4h1v1Z', 'M5 4h1v1Z']));
    toggle('Silkscreen drawn on the board');
    await vi.waitFor(() => expect(cuts()).toEqual(['M3 4h1v1Z', 'M5 4h1v1Z', 'M5.5 4h1v1Z']));
    toggle('Silkscreen drawn on the board');
    toggle('Pads and exposed copper');
    await vi.waitFor(() => expect(cuts()).toEqual(['M5 4h1v1Z']));
    expect(page.querySelector('.outside')).toBeNull();
    toggle('Edge of the board');
    await vi.waitFor(() => expect(page.querySelector('.outside')).toBeTruthy());
    toggle('Edge of the board');
    await vi.waitFor(() => expect(page.querySelector('.outside')).toBeNull());
    const cut = { pads: false, silk: true, loose: false, edge: false, clearance: 0.3 };
    expect(sent('set_cut').at(-1)).toEqual({ cut });
    await vi.waitFor(() => expect(sent('check').at(-1).cut).toEqual(cut));
  });

  it('selects a label from the list, and edits it only when asked', async () => {
    const label = { items: DRAFT.items, anchor: [0, 0], cut: { pads: false, silk: false, loose: false, edge: false, clearance: 0.2 }, x: 3, y: 4, angle: 0, back: false };
    answers['drawing'] = { ...answers['drawing'], parts: [{ id: 'x', reference: '', value: '', back: false, pads: [], silk: { front: [], back: [] }, silkBounds: [0, 0, 5, 1], label }] };
    await vi.waitFor(() => expect(page.querySelector('.labels button')).toBeTruthy());
    const row = page.querySelector<HTMLElement>('.labels button')!;
    expect(button('Edit')).toBeUndefined();
    row.click();
    await vi.waitFor(() => expect(button('Edit')).toBeTruthy());
    expect(sent('select')).toEqual([{ label: 'x' }]);
    expect(page.querySelector('.placed.chosen')).toBeTruthy();
    expect(page.querySelector('.shape')).toBeNull();
    button('Edit').click();
    await vi.waitFor(() => expect(row.textContent).toContain('Editing'));
    expect(page.querySelector('.shape')).toBeTruthy();
    button('Delete').click();
    await vi.waitFor(() => expect(sent('remove')).toEqual([{ label: 'x' }]));
    await vi.waitFor(() => expect(page.querySelector('.shape')).toBeNull());
  });

  it('pastes what was copied last, here or in another program', async () => {
    const paste = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true }));
    await vi.waitFor(() => expect(button('Restore it')).toBeTruthy());
    answers['copied_svg'] = null;
    paste();
    await vi.waitFor(() => expect(status()).toContain('There is no SVG to paste'));
    button('Restore it').click();
    await vi.waitFor(() => expect(page.querySelectorAll('.shape').length).toBe(1));
    for (const key of ['a', 'c']) document.body.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true }));
    expect(sent('note_copy').length).toBe(1);
    paste();
    await vi.waitFor(() => expect(page.querySelectorAll('.shape').length).toBe(2));
    answers['copied_svg'] = { name: 'x', content: 'not a drawing' };
    paste();
    await vi.waitFor(() => expect(status()).toContain('not a valid SVG'));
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
