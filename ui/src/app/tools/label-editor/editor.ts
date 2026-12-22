import { computed, effect, inject, Injectable, signal, untracked } from '@angular/core';

import { Bridge } from '../../core/bridge';
import { Point } from '../../core/geometry';
import { stepsOf } from './artwork';
import {
  addPoint, Around, Art, boundsOf, boundsOfAll, boxOf, Boxed, canRemovePoint, crowded, flip, followsHeight, groupOf, isBoxed, isOutline, Item, mirrorAll, move, newId, pointsOf, removePoint, resolve, rotateAll, round, Text,
} from './design';
import { History } from './history';
import { Letters } from './letters';
import { READY_SHAPES } from './ready-shapes';
import { SvgFile } from './svg-file';

export type ToolName = 'select' | 'poly' | 'rect' | 'ellipse' | 'line' | 'text' | 'shape';

/** Chosen corner or side. `at` is where a new point would go, in mm from where the side starts. */
export type Spot = { kind: 'corner'; index: number } | { kind: 'side'; index: number; at: number };

/** What is being edited. The positions of `items` are measured from `origin`, seen from the side being edited. */
export interface Design {
  /** Changes when another design starts; undo also goes back to the previous design. */
  key: string;
  items: readonly Item[];
  origin: Point;
  /** Footprint the origin came from, or ''. */
  reference: string;
  back: boolean;
  cut: Around;
}

/** What was copied. A whole label that was already on the board is pasted as another label. */
export interface Clip {
  items: readonly Item[];
  isLabel: boolean;
}

const FAVORITE_FONTS = ['Rajdhani', 'Bahnschrift', 'Arial'];
const RETRY_MS = 1000;
const NEW_CUT: Around = { pads: true, silk: true, loose: true, edge: true, clearance: 0.2 };

/** Editor state, shared by the canvas and the panel. */
@Injectable()
export class Editor {
  private readonly bridge = inject(Bridge);
  readonly letters = new Letters(this.bridge);
  private readonly history = new History<Design>({ key: newId(), items: [], origin: [0, 0], reference: '', back: false, cut: NEW_CUT });
  readonly design = this.history.state;
  readonly canUndo = this.history.canUndo;
  readonly canRedo = this.history.canRedo;

  readonly items = computed(() => resolve(this.design().items, this.letters.metricOf));
  readonly steps = computed(() => stepsOf(this.items(), this.letters.metricOf));
  readonly texts = computed(() => this.items().filter((item): item is Text => item.kind === 'text'));
  readonly crowded = computed(() => crowded(this.items(), this.letters.metricOf));

  private readonly selectedIds = signal<ReadonlySet<string>>(new Set());
  readonly selected = computed(() => this.items().filter((item) => this.selectedIds().has(item.id)));
  readonly single = computed(() => (this.selected().length === 1 ? this.selected()[0] : null));
  readonly spot = signal<Spot | null>(null);
  /** Group entered with a double click: its items are chosen one by one. */
  private readonly entered = signal('');
  readonly tool = signal<ToolName>('select');
  /** What the 'shape' tool draws. */
  readonly readyShape = signal(READY_SHAPES[0]);
  readonly step = signal(0.5);
  /** Grid steps added by the user. */
  readonly ownSteps = signal<readonly number[]>([]);
  /** When dragging, the center lines up with the pads, the footprints and the other labels. */
  readonly aligns = signal(true);
  /** How each design was the last time it matched the board. */
  private readonly settled = signal<ReadonlyMap<string, string>>(new Map());
  private readonly content = computed(() => {
    const { items, origin, back, cut } = this.design();
    return JSON.stringify([items, origin, back, cut]);
  });
  /** It has something the board does not have. */
  readonly pending = computed(() => !!this.items().length && this.settled().get(this.design().key) !== this.content());
  private untouched = '';
  /** Design that had everything deleted: its label must be deleted too. */
  readonly emptied = signal('');
  /** What new labels start with. */
  readonly newCut = signal(NEW_CUT);
  readonly fonts = signal<string[]>([]);
  readonly clip = signal<Clip | null>(null);
  private lastText: Pick<Text, 'font' | 'size' | 'bold'> | null = null;

  constructor() {
    const retries = signal(0);
    effect((onCleanup) => {
      retries();
      const texts = this.design().items.filter((item): item is Text => item.kind === 'text');
      // Dragging changes the positions, not the letters: asking for them again costs nothing.
      let timer: ReturnType<typeof setTimeout> | undefined;
      untracked(() => this.letters.load(texts)).catch(() => {
        timer = setTimeout(() => retries.update((n) => n + 1), RETRY_MS);
      });
      onCleanup(() => clearTimeout(timer));
    });
  }

  /** Font for a new text: the last one used or the first known one that is installed. */
  readonly textStyle = () =>
    this.lastText ?? { font: FAVORITE_FONTS.find((f) => this.fonts().includes(f)) ?? '', size: 1.8, bold: true };

  /** The grid is saved for next time. */
  useGrid(step: number, ownSteps = this.ownSteps()): void {
    this.step.set(step);
    this.ownSteps.set(ownSteps);
    void this.bridge.call('label-editor', 'set_grid', { step, own: ownSteps }).catch(() => undefined);
  }

  /** Changes it in this label, and the next ones start with it. */
  setCut(values: Partial<Around>): void {
    const cut = { ...this.design().cut, ...values };
    this.newCut.set(cut);
    this.change({ cut }, 'clearance' in values ? 'clearance' : '');
    void this.bridge.call('label-editor', 'set_cut', { cut }).catch(() => undefined);
  }

  load(items: readonly Item[], origin: Point, reference: string, back: boolean, cut = this.newCut()): void {
    this.change({ key: newId(), items, origin, reference, back, cut });
    this.select();
    this.tool.set('select');
  }

  /** Records that the design is on the board as it looks now. Returns how to record it later. */
  settle(): void {
    this.settleLater()();
  }

  settleLater(): () => void {
    const { key } = this.design();
    const content = this.content();
    return () => this.settled.update((settled) => new Map([...settled, [key, content]]));
  }

  /** Like `load`, for a design that comes ready made: while it is not touched, another automatic one replaces it. */
  suggest(items: readonly Item[], origin: Point, reference: string, back: boolean): void {
    this.load(items, origin, reference, back);
    this.selectAll();
    this.untouched = this.content();
  }

  /** The label of these designs was deleted from the board: if it is undone, it must be added again. */
  forget(keys: readonly string[]): void {
    this.settled.update((settled) => new Map([...settled].filter(([key]) => !keys.includes(key))));
  }

  isUntouched(): boolean {
    return this.pending() && this.untouched === this.content();
  }

  /** With another board, the same drawing starts again in another place and with nothing to undo. */
  restart(origin: Point): void {
    const cut = this.design().items.length ? this.design().cut : this.newCut();
    this.history.reset({ ...this.design(), key: newId(), origin, reference: '', cut });
    // It comes from another board: it only moves to this one if asked.
    this.settle();
    this.select();
  }

  clear(): void {
    this.load([], this.design().origin, '', this.design().back);
  }

  change(values: Partial<Design>, key = '', patience?: number): void {
    this.history.change({ ...this.design(), ...values }, key, patience);
  }

  /** The same drawing, measured from another point. */
  measureFrom(origin: Point, reference: string): void {
    const [x, y] = this.design().origin;
    const items = this.design().items.map((item) => move(item, x - origin[0], y - origin[1]));
    this.change({ origin, reference, items });
  }

  /** Moves the label to the other side. From there the board is seen mirrored: each item stays in place, next to its pad. */
  flip(back = !this.design().back): void {
    const { origin: [x, y], items } = this.design();
    if (back === this.design().back) return;
    this.change({ back, origin: [round(-x), y], items: items.map(flip) });
    this.spot.set(null);
  }

  add(item: Item): void {
    const { items, origin, reference } = this.design();
    if (items.length || reference) {
      this.change({ items: [...items, item] });
    } else {
      // Without a footprint, the dimensions start from the center of the first thing drawn.
      const [x0, y0, x1, y1] = boxOf(pointsOf(item));
      const toGrid = (value: number) => round(Math.round(value / this.step()) * this.step());
      const [x, y] = [toGrid((x0 + x1) / 2), toGrid((y0 + y1) / 2)];
      this.change({ items: [move(item, -x, -y)], origin: [round(origin[0] + x), round(origin[1] + y)] });
    }
    this.select(item.id);
    this.tool.set('select');
  }

  /** Over ink it is only visible if it cuts. */
  addImported(item: Art, at: Point): void {
    const toGrid = (value: number) => round(Math.round(value / this.step()) * this.step());
    const placed = { ...item, x: toGrid(at[0]), y: toGrid(at[1]) };
    this.add({ ...placed, fill: this.isOverInk(pointsOf(placed)) ? 'cut' : 'solid' });
  }

  /** `merge` joins consecutive changes of the same value into a single undo step. */
  set(id: string, values: object, merge = Object.keys(values).join(), patience?: number): void {
    this.replace([id], (item) => ({ ...item, ...values }) as Item, `${id}:${merge}`, patience);
    const item = this.design().items.find((i) => i.id === id);
    if (item?.kind === 'text') this.lastText = { font: item.font, size: item.size, bold: item.bold };
  }

  replace(ids: readonly string[], change: (item: Item) => Item, merge = '', patience?: number): void {
    const items = this.design().items.map((item) => (ids.includes(item.id) ? change(item) : item));
    this.change({ items }, merge, patience);
  }

  moveSelected(dx: number, dy: number): void {
    const ids = [...this.selectedIds()];
    this.replace(ids, (item) => move(item, dx, dy), `move:${ids}`);
  }

  /** How much the chosen items are turned. If there is a text, it decides. */
  readonly tilt = computed(() => {
    const selected = this.selected();
    const inside = selected.find((item): item is Text => item.kind === 'text');
    return inside?.angle ?? selected[0]?.turned ?? 0;
  });

  /** Turns the chosen items counterclockwise, or the whole label if nothing is chosen. */
  turn(angle: number): void {
    const turning = this.chosenOrAll();
    if (!turning.length || !angle) return;
    this.change({ items: rotateAll(this.items(), turning.map((item) => item.id), angle, this.letters.metricOf) });
    this.spot.set(null);
  }

  /** A lone text does not change: it must stay readable. */
  readonly canMirror = computed(() => {
    const items = this.chosenOrAll();
    return items.length > 1 || items.some((item) => item.kind !== 'text');
  });

  /** Mirrors the chosen items, or the whole label if nothing is chosen. */
  mirror(axis: 'x' | 'y'): void {
    if (!this.canMirror()) return;
    const ids = this.chosenOrAll().map((item) => item.id);
    this.change({ items: mirrorAll(this.items(), ids, axis, this.letters.metricOf) });
    this.spot.set(null);
  }

  private chosenOrAll(): readonly Item[] {
    return this.selected().length ? this.selected() : this.items();
  }

  remove(): void {
    const gone = this.selectedIds();
    const items = this.items()
      .filter((item) => !gone.has(item.id))
      // Without its text, the rectangle keeps the size it had.
      .map((item) => (isBoxed(item) && item.fit && gone.has(item.fit.text) ? { ...item, fit: null } : item));
    this.change({ items });
    this.select();
    if (!items.length) this.emptied.set(this.design().key);
  }

  addPointHere(): void {
    const item = this.single();
    const spot = this.spot();
    if (!item || !isOutline(item) || spot?.kind !== 'side') return;
    this.replace([item.id], () => addPoint(item, spot.index, spot.at));
    this.spot.set({ kind: 'corner', index: spot.index + 1 });
  }

  /** Removes the chosen corner. Returns false if there is none, or if the shape needs it. */
  removePointHere(): boolean {
    const item = this.single();
    const spot = this.spot();
    if (!item || !isOutline(item) || spot?.kind !== 'corner' || !canRemovePoint(item)) return false;
    this.replace([item.id], () => removePoint(item, spot.index));
    this.spot.set(null);
    return true;
  }

  /** The side that follows the length of a text: 0 the width, 1 the height. */
  fittedSide(item: Boxed): 0 | 1 | null {
    const inside = item.fit && this.texts().find((t) => t.id === item.fit!.text);
    return !inside ? null : followsHeight(item, inside) ? 1 : 0;
  }

  duplicate(dx = 1, dy = 1): void {
    this.insert(this.selected(), dx, dy);
  }

  /** The SVG that another program copied, if it is newer than what was copied here. */
  copiedSvg(): Promise<SvgFile | null> {
    return this.bridge.call('label-editor', 'copied_svg');
  }

  /** Keeps it to be pasted here. */
  hold(clip: Clip): void {
    this.clip.set(clip);
    void this.bridge.call('label-editor', 'note_copy').catch(() => undefined);
  }

  /** `isPlaced`: what is being edited is already a label on the board. */
  copy(isPlaced: boolean): void {
    const items = this.selected();
    if (!items.length) return;
    const ids = items.map((item) => item.id);
    this.hold({
      // Without its text, the rectangle is copied with the size it has.
      items: items.map((item) => (isBoxed(item) && item.fit && !ids.includes(item.fit.text) ? { ...item, fit: null } : item)),
      isLabel: isPlaced && items.length === this.items().length,
    });
  }

  cut(isPlaced: boolean): void {
    this.copy(isPlaced);
    this.remove();
  }

  /** Pastes into the current design, centered at `at`, or shifted if there is no room. Keeps the place on the grid. */
  paste(at: Point | null): void {
    const clip = this.clip();
    if (!clip) return;
    const [dx, dy] = at ? this.wayTo(clip.items, at) : [0, 0];
    // Right on top of what was copied it would not be visible.
    const [x, y] = dx || dy ? [dx, dy] : [this.step(), this.step()];
    this.insert(clip.items, x, y);
    this.tool.set('select');
    this.clip.set({ ...clip, items: clip.items.map((item) => move(item, x, y)) });
  }

  /** How far to move the items so their center ends up at `at`, in grid steps. */
  wayTo(items: readonly Item[], at: Point): Point {
    const [x0, y0, x1, y1] = boundsOfAll(items, this.letters.metricOf)!;
    const toGrid = (value: number) => round(Math.round(value / this.step()) * this.step());
    return [toGrid(at[0] - (x0 + x1) / 2), toGrid(at[1] - (y0 + y1) / 2)];
  }

  private insert(items: readonly Item[], dx: number, dy: number): void {
    const ids = new Map(items.map((item) => [item.id, newId()]));
    const groups = new Map(items.map((item) => [item.group, newId()]));
    const copies = items.map((item): Item => {
      const copy = { ...move(item, dx, dy), id: ids.get(item.id)!, group: item.group && groups.get(item.group) };
      const fit = isBoxed(copy) && copy.fit;
      return fit ? { ...copy, fit: { ...fit, text: ids.get(fit.text) ?? fit.text } } : copy;
    });
    this.change({ items: [...this.design().items, ...copies] });
    this.select(...ids.values());
  }

  /** Front is drawn later: a cut only removes what is behind it. */
  reorder(direction: 1 | -1): void {
    const items = [...this.design().items];
    const order = direction > 0 ? items.length - 1 : 0;
    const chosen = this.selectedIds();
    for (let i = order - direction; i >= 0 && i < items.length; i -= direction) {
      const next = i + direction;
      if (chosen.has(items[i].id) && !chosen.has(items[next].id)) [items[i], items[next]] = [items[next], items[i]];
    }
    this.change({ items });
  }

  /** The groups with something chosen. One left with a single item no longer counts. */
  readonly groups = computed(() => {
    const groups = new Map<string, Item[]>();
    for (const item of this.items()) if (item.group) groups.set(item.group, [...(groups.get(item.group) ?? []), item]);
    return [...groups.values()].filter((members) => members.length > 1 && members.some((item) => this.isSelected(item.id)));
  });
  readonly canGroup = computed(() => this.selected().length > 1 && this.groups()[0]?.length !== this.selected().length);

  group(): void {
    if (!this.canGroup()) return;
    const group = newId();
    const ids = this.selected().map((item) => item.id);
    this.replace(ids, (item) => ({ ...item, group }));
  }

  ungroup(): void {
    const ids = this.groups().flat().map((item) => item.id);
    if (ids.length) this.replace(ids, (item) => ({ ...item, group: undefined }));
  }

  /** What is taken when clicking an item: its group, or itself alone if the group was entered. */
  wholeOf(id: string): string[] {
    const group = this.items().find((item) => item.id === id)?.group;
    return group && group === this.entered() ? [id] : groupOf(id, this.items());
  }

  /** Chooses a single item of a group. Returns false if it is not in one, or if the group was already entered. */
  enter(id: string): boolean {
    if (this.wholeOf(id).length < 2) return false;
    this.entered.set(this.items().find((item) => item.id === id)!.group!);
    this.select(id);
    return true;
  }

  select(...ids: string[]): void {
    const isOutside = (id: string) => this.items().find((item) => item.id === id)?.group !== this.entered();
    if (!ids.length || ids.some(isOutside)) this.entered.set('');
    this.selectedIds.set(new Set(ids));
    this.spot.set(null);
  }

  toggle(id: string): void {
    const ids = new Set(this.selectedIds());
    const isOn = ids.has(id);
    for (const other of this.wholeOf(id)) isOn ? ids.delete(other) : ids.add(other);
    this.select(...ids);
  }

  selectAll(): void {
    this.select(...this.items().map((item) => item.id));
  }

  isSelected(id: string): boolean {
    return this.selectedIds().has(id);
  }

  undo(): void {
    this.history.undo();
    this.spot.set(null);
  }

  redo(): void {
    this.history.redo();
    this.spot.set(null);
  }

  /** Is there ink under these points? There, something new is only visible if it cuts. */
  isOverInk(points: readonly Point[]): boolean {
    const solid = this.items().filter(
      (item) => item.kind === 'text' ? item.look === 'boxed' : item.kind !== 'line' && item.kind !== 'art' && item.fill === 'solid',
    );
    return points.every((p) =>
      solid.some((item) => {
        const [x0, y0, x1, y1] = boundsOf(item, this.letters.metricOf);
        return p[0] >= x0 && p[0] <= x1 && p[1] >= y0 && p[1] <= y1;
      }),
    );
  }
}
