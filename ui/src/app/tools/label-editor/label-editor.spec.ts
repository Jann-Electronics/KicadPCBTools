import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';

import { Bridge } from '../../core/bridge';
import { line, rect, text } from './design';
import { LabelEditor } from './label-editor';
import { review } from './review';

const DRAWING = { items: [rect({ width: 5 })], origin: [3, 4], back: false, cut: { pads: true, silk: false, loose: false, drawings: false, edge: false, clearance: 0.3 }, label: null };
const DRAFT = { drawings: [DRAWING], removed: [] };
const FREE = { pads: [], bare: false, cut: false, empty: false, fine: false, silk: [], label: [], loose: false, outside: false, openEdge: false, mark: '' };

const LABEL = {
  id: 'x', reference: '', value: '', back: false, pads: [], silk: { front: [{ d: 'M0 0H1V1Z', width: 0, filled: true }], back: [] }, silkBounds: [0, 0, 5, 1],
  label: { items: DRAWING.items, anchor: [0, 0], cut: DRAWING.cut, x: 3, y: 4, angle: 0, back: false },
};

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
      open: { folder: 'a', fonts: [], templates: [], shared: [], grid: { step: 0.5, own: [] }, cut: { pads: true, silk: true, loose: false, drawings: false, edge: false, clearance: 0.2 }, path: 'a/a.kicad_pcb', draft: DRAFT },
      drawing: { parts: [], loose: { front: [], back: [] }, exposed: { front: [{ d: 'M3 4h1v1Z', box: [3, 4, 4, 5] }, { d: 'M90 90h1v1Z', box: [90, 90, 91, 91] }], back: [] }, componentSilk: { front: [{ d: 'M5 4h1v1Z', box: [5, 4, 6, 5] }], back: [] }, looseSilk: { front: [{ d: 'M5.5 4h1v1Z', box: [5.5, 4, 6.5, 5] }], back: [] }, labelSilk: { front: [], back: [] }, overlaps: [], outline: '', area: 'M0 0H10V10H0Z', bounds: [0, 0, 10, 10] },
      selection: [], measure: [], check: { ...FREE, pads: ['J1'], mark: 'M0 0Z' }, write: { ids: ['x'], refused: {} },
      outdated: [],
      keep_template: [{ id: 's', name: 'Two pins', items: DRAWING.items }],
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

  it('offers what did not reach the board, warns about its place, and saves it when it is left', async () => {
    await vi.waitFor(() => expect(button('Restore it')).toBeTruthy());
    expect(sent('keep_draft')).toEqual([]);
    button('Restore it').click();
    await vi.waitFor(() => expect(status()).toContain('It covers pads of J1'));
    expect(page.querySelector('.clash')!.getAttribute('d')).toBe('M0 0Z');
    expect(button('Restore it')).toBeUndefined();
    expect(sent('check')[0]).toMatchObject({ drawings: [{ origin: [3, 4], back: false }], own: [] });
    expect(status()).toContain('Not on the board yet');
    expect(sent('write')).toEqual([]);

    answers['drawing'] = { ...answers['drawing'], parts: [LABEL] };
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await vi.waitFor(() => expect(status()).toContain('Everything is on the board'));
    expect(sent('write')).toMatchObject([{ path: 'a/a.kicad_pcb', drawings: [{ replace: '', origin: [3, 4] }], remove: [] }]);
    await vi.waitFor(() => expect(sent('keep_draft').at(-1)).toEqual({ path: 'a/a.kicad_pcb', draft: null }));
  });

  it('saves what is selected when going back to KiCad, and says if it could not', async () => {
    await vi.waitFor(() => expect(button('Restore it')).toBeTruthy());
    button('Restore it').click();
    await vi.waitFor(() => expect(page.querySelector('.shape')).toBeTruthy());
    answers['write'] = Promise.reject(new Error('KiCad is busy'));
    window.dispatchEvent(new Event('blur'));
    await vi.waitFor(() => expect(status()).toContain('KiCad is busy'));
    answers['write'] = { ids: ['x'], refused: {} };
    answers['drawing'] = { ...answers['drawing'], parts: [LABEL] };
    button('Try again').click();
    await vi.waitFor(() => expect(button('Reload board')).toBeTruthy());
    expect(status()).toContain('On the board.');
  });

  it('forgets it when it is discarded', async () => {
    await vi.waitFor(() => expect(button('Discard it')).toBeTruthy());
    button('Discard it').click();
    await vi.waitFor(() => expect(sent('keep_draft')).toEqual([{ path: 'a/a.kicad_pcb', draft: null }]));
  });

  it('cuts the drawing around the pads and the silkscreen near it, as chosen', async () => {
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
    const cut = { pads: false, silk: true, loose: false, drawings: false, edge: false, clearance: 0.3 };
    expect(sent('set_cut').at(-1)).toEqual({ cut });
    await vi.waitFor(() => expect(sent('check').at(-1).drawings[0].cut).toEqual(cut));
  });

  it('cuts it around the other drawings if asked, and only one of two gives way', async () => {
    answers['drawing'] = { ...answers['drawing'], parts: [LABEL], labelSilk: { front: [{ id: 'x', d: 'M3 4h5v1Z', box: [3, 4, 8, 5] }], back: [] } };
    await vi.waitFor(() => expect(button('Restore it')).toBeTruthy());
    button('Restore it').click();
    const cuts = () => [...page.querySelectorAll('app-label-canvas mask')].map((mask) => [...mask.querySelectorAll('g[stroke-linejoin=round] path')].map((path) => path.getAttribute('d')));
    const pads = 'M3 4h1v1Z';
    await vi.waitFor(() => expect(cuts()).toEqual([[pads]]));
    const box = () => [...page.querySelectorAll('label')].find((l) => l.textContent!.includes('Other drawings made here'))!;
    box().click();
    await vi.waitFor(() => expect(cuts()).toEqual([[pads, 'M3 4h5v1Z']]));
    await vi.waitFor(() => expect(sent('check').at(-1).drawings[0].cut.drawings).toBe(true));
    // With both selected, each one is cut around what the other will be, and not around what is on the board.
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true }));
    await vi.waitFor(() => expect(cuts().length).toBe(2));
    expect(cuts().flat()).not.toContain('M3 4h5v1Z');
    expect(cuts().map((paths) => paths.length).sort()).toEqual([1, 2]);
  });

  it('selects a drawing from the list, here and in KiCad, and changes it right there', async () => {
    answers['drawing'] = { ...answers['drawing'], parts: [LABEL] };
    await vi.waitFor(() => expect(page.querySelector('.labels button')).toBeTruthy());
    const row = page.querySelector<HTMLElement>('.labels button')!;
    expect(row.textContent).toContain('Rectangle');
    expect(page.querySelector('path.art')).toBeTruthy();
    expect(page.querySelector('.mark.selected')).toBeNull();
    row.click();
    await vi.waitFor(() => expect(page.querySelector('.mark.selected')).toBeTruthy());
    expect(row.getAttribute('aria-pressed')).toBe('true');
    expect(sent('select')).toEqual([{ labels: ['x'] }]);
    // While it is selected it is drawn as it is being changed.
    expect(page.querySelector('path.art')).toBeNull();
    answers['drawing'] = { ...answers['drawing'], parts: [] };
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    await vi.waitFor(() => expect(sent('write')).toMatchObject([{ drawings: [], remove: ['x'] }]));
    expect(page.querySelector('.shape')).toBeNull();
  });

  it('selects several as KiCad does, and keeps them with a right click on one', async () => {
    vi.stubGlobal('DOMPoint', class { constructor(readonly x: number, readonly y: number) {} matrixTransform() { return this; } });
    SVGElement.prototype.setPointerCapture = () => undefined;
    const items = [0, 20, 40].map((x) => rect({ id: `r${x}`, x, y: 0, width: 5, height: 5 }));
    answers['open'].draft = { drawings: items.map((item) => ({ ...DRAWING, origin: [0, 0], items: [item] })), removed: [] };
    await vi.waitFor(() => expect(button('Restore it')).toBeTruthy());
    button('Restore it').click();
    await vi.waitFor(() => expect(page.querySelectorAll('.shape').length).toBe(3));
    const svg = page.querySelector<SVGSVGElement>('app-label-canvas svg.canvas')!;
    Object.assign(svg, { getScreenCTM: () => ({ inverse: () => ({}) }) });
    const send = (type: string, target: Element, x: number, y: number, keys: object) =>
      target.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, bubbles: true, ...keys }));
    const shape = (id: string) => page.querySelector(`[data-item="${id}"]`)!;
    const drag = (target: Element, from: [number, number], to: [number, number], keys = {}) => {
      send('pointerdown', target, ...from, keys);
      if (from !== to) send('pointermove', svg, ...to, keys);
      send('pointerup', svg, ...to, keys);
    };
    const click = (x: number, keys = {}) => {
      const place: [number, number] = [x, 0];
      drag(shape(`r${x}`), place, place, keys);
    };
    const expectSelected = (...ids: string[]) =>
      vi.waitFor(() => expect([...page.querySelectorAll('.shape.selected')].map((s) => s.getAttribute('data-item')).sort()).toEqual(ids));

    click(0);
    await expectSelected('r0');
    click(20, { shiftKey: true });
    await expectSelected('r0', 'r20');
    click(20, { shiftKey: true });
    await expectSelected('r0', 'r20');
    click(20, { ctrlKey: true });
    await expectSelected('r0');
    click(20, { ctrlKey: true });
    await expectSelected('r0', 'r20');
    drag(svg, [10, -10], [50, 10], { ctrlKey: true });
    await expectSelected('r0', 'r40');
    drag(svg, [10, -10], [50, 10], { shiftKey: true });
    await expectSelected('r0', 'r20', 'r40');
    drag(svg, [70, 70], [70, 70], { ctrlKey: true });
    await expectSelected('r0', 'r20', 'r40');

    // On a corner, which alone would be chosen.
    const corner: [number, number] = [2.5, 2.5];
    drag(shape('r0'), corner, corner, { button: 2 });
    await vi.waitFor(() => expect(page.querySelector('app-context-menu')?.textContent).toContain('Group'));
    await expectSelected('r0', 'r20', 'r40');
  });

  it('leaves a small drawing within reach under a larger one made later', async () => {
    const items = [text({ id: 'small', text: 'CR1220', angle: 45 }), line([[0, 0], [9, 0]]), rect({ id: 'large', width: 50, height: 50 })];
    answers['open'].draft = { drawings: items.map((item) => ({ ...DRAWING, origin: [0, 0], items: [item] })), removed: [] };
    await vi.waitFor(() => expect(button('Restore it')).toBeTruthy());
    button('Restore it').click();
    await vi.waitFor(() => expect(page.querySelectorAll('.shape').length).toBe(3));
    expect([...page.querySelectorAll('.shape')].map((s) => s.getAttribute('data-item'))).toEqual(['large', 'small', items[1].id]);
  });

  it('says which drawings overlap, and groups them with a click', async () => {
    const other = { ...LABEL, id: 'y', label: { ...LABEL.label, x: 5, items: [rect({ width: 5 })] } };
    answers['drawing'] = { ...answers['drawing'], parts: [LABEL, other], overlaps: [['x', 'y']] };
    await vi.waitFor(() => expect(status()).toContain('2 drawings overlap'));
    expect(page.querySelector('.labels')!.textContent).toContain('Overlaps');
    answers['drawing'] = { ...answers['drawing'], parts: [], overlaps: [] };
    answers['write'] = { ids: ['z'], refused: {} };
    button('Group them').click();
    await vi.waitFor(() => expect(sent('write')).toMatchObject([{ drawings: [{ items: [{}, {}] }], remove: ['x', 'y'] }]));
  });

  it('marks the drawings with an old cut, and cuts them again as they are', async () => {
    answers['open'] = { ...answers['open'], draft: null };
    answers['drawing'] = { ...answers['drawing'], parts: [LABEL] };
    answers['outdated'] = ['x'];
    await vi.waitFor(() => expect(status()).toContain('1 drawing is not cut as the board is now'));
    expect(page.querySelector('.labels')!.textContent).toContain('Old cut');
    expect(sent('outdated')[0]).toMatchObject({ drawings: [{ replace: 'x', origin: [3, 4], cut: DRAWING.cut }] });
    answers['outdated'] = [];
    // KiCad gives it another center.
    answers['drawing'] = { ...answers['drawing'], parts: [{ ...LABEL, label: { ...LABEL.label, anchor: [1, 0], x: 4 } }] };
    button('Cut again').click();
    await vi.waitFor(() => expect(status()).toBe('Everything is on the board.'));
    expect(sent('write')).toMatchObject([{ drawings: [{ replace: 'x', items: [{ width: 5 }] }], remove: [] }]);
    expect(page.querySelector<HTMLButtonElement>('[aria-label^="Undo"]')!.disabled).toBe(true);
    // Refused, it says why.
    answers['outdated'] = ['x'];
    answers['write'] = { ids: [null], refused: { 0: 'Nothing is left.' } };
    answers['drawing'] = { ...answers['drawing'] };
    window.dispatchEvent(new Event('focus'));
    await vi.waitFor(() => expect(button('Cut again')).toBeTruthy());
    button('Cut again').click();
    await vi.waitFor(() => expect(status()).toContain('Rectangle: Nothing is left.'));
  });

  it('finds the same from the home page as inside the editor', async () => {
    const label = { ...LABEL.label, anchor: [1, 2] as const, angle: 90, items: [rect({ width: 5, fill: 'hatch', stroke: 0.2 }), text({ text: 'A' })] };
    answers['open'] = { ...answers['open'], draft: null };
    answers['measure'] = [{ path: '', bounds: [-1, -1, 1, 1], cap: 1 }];
    answers['drawing'] = { ...answers['drawing'], parts: [{ ...LABEL, label }] };
    await vi.waitFor(() => expect(sent('outdated').length).toBe(1));
    const asked: any[] = [];
    const call = async (_: string, command: string, args: unknown) => {
      asked.push(args);
      return ({ placed: { labels: [{ id: 'x', label }], overlaps: [['x', 'y', 'm'], ['y', 'z', 'n']] }, measure: answers['measure'], placed_outdated: { x: 'm' } } as Record<string, unknown>)[command];
    };
    expect((await review({ call } as never)).map((found) => found.text)).toEqual(['1 drawing has an old cut: something moved since then.', '3 drawings overlap.']);
    expect((await review({ call } as never)).map(({ key }) => key)).toEqual(['cut x=m', 'overlap x+y+m y+z+n']);
    const [inside] = sent('outdated')[0].drawings;
    const bare = (drawing: any) => ({ ...drawing, items: undefined, steps: drawing.steps.map((step: object) => ({ ...step, item: '' })) });
    expect(bare(asked.at(-1).drawings[0])).toEqual(bare(inside));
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
    expect(sent('keep_template')).toMatchObject([{ folder: '', template: { name: 'Two pins', items: [{ width: 5 }], cut: DRAWING.cut } }]);
  });

  it('places a template with its own cuts, and changes its name', async () => {
    const template = { id: 't', name: 'Logo', items: DRAWING.items, cut: { ...DRAWING.cut, pads: false, clearance: 0.7 } };
    answers['open'] = { ...answers['open'], templates: [template], draft: null };
    answers['rename_template'] = [{ ...template, name: 'Brand' }];
    await vi.waitFor(() => expect(page.querySelector('.use')).toBeTruthy());
    page.querySelector<HTMLButtonElement>('.use')!.click();
    await vi.waitFor(() => expect(sent('check')[0]).toMatchObject({ drawings: [{ cut: template.cut }] }));
    expect(page.querySelector('.labels svg')!.getAttribute('viewBox')).toContain('5.4');
    page.querySelector<HTMLButtonElement>('[aria-label="Rename Logo"]')!.click();
    await vi.waitFor(() => expect(page.querySelector('.rename')).toBeTruthy());
    page.querySelector<HTMLInputElement>('.rename input')!.value = ' Brand ';
    button('Rename').click();
    await vi.waitFor(() => expect(page.querySelector('.use')!.textContent).toContain('Brand'));
    expect(sent('rename_template')).toEqual([{ folder: 'a', template: 't', name: 'Brand' }]);
  });
});
