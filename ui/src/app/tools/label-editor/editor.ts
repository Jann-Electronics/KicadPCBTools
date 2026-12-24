import { computed, effect, inject, Injectable, signal, untracked } from '@angular/core';

import { Bridge } from '../../core/bridge';
import { Point } from '../../core/geometry';
import {
  addPoint, Around, Art, art, boundsOf, boundsOfAll, Boxed, boxOf, canRemovePoint, crowded, followsHeight, groupOf, isBoxed, isOutline, Item, mirrorAll, move, newId, overlap, pathOf, pointsOf, removePoint, resolve, ringsOf, rotateAll, round, Shape, Text,
} from './design';
import { History } from '../../core/history';
import { Letters } from './letters';
import {
  contentOf, grouped, isInk, joinedTo, keyFor, keyOf, measuredFrom, moveOver, partsOf, piecesOf, put, Scene, turnedOver, withCutsJoined, withFreshIds, withInk, without,
} from './pieces';
import { READY_SHAPES } from './ready-shapes';
import { SvgFile } from './svg-file';

export type ToolName = 'select' | 'poly' | 'rect' | 'ellipse' | 'line' | 'text' | 'shape';

/** Chosen corner or side. `at` is where a new point would go, in mm from where the side starts. */
export type Spot = { kind: 'corner'; index: number } | { kind: 'side'; index: number; at: number };

/** What was copied. Part of a group is pasted into it while it is entered, and otherwise on its own. */
export interface Clip {
  items: readonly Item[];
  about: Scene['about'];
  /** The groups that were not copied whole. */
  parts: readonly string[];
}

const FAVORITE_FONTS = ['Rajdhani', 'Bahnschrift', 'Arial'];
const RETRY_MS = 1000;
const EMPTY: Scene = { back: false, origin: [0, 0], reference: '', items: [], other: [], about: {} };
const NEW_CUT: Around = { pads: true, silk: true, loose: true, edge: true, clearance: 0.2 };

/** Editor state, shared by the canvas and the panel. */
@Injectable()
export class Editor {
  private readonly bridge = inject(Bridge);
  readonly letters = new Letters(this.bridge);
  private readonly history = new History<Scene>(EMPTY);
  readonly design = this.history.state;
  readonly canUndo = this.history.canUndo;
  readonly canRedo = this.history.canRedo;

  readonly items = computed(() => resolve(this.design().items, this.letters.metricOf));
  /** Those of both sides. */
  readonly pieces = computed(() => piecesOf(this.design()));
  readonly texts = computed(() => this.items().filter((item): item is Text => item.kind === 'text'));
  readonly crowded = computed(() => new Set(this.selectedPieces().flatMap(({ items }) => [...crowded(resolve(items, this.letters.metricOf), this.letters.metricOf)])));

  private readonly selectedIds = signal<ReadonlySet<string>>(new Set());
  readonly selected = computed(() => this.items().filter((item) => this.selectedIds().has(item.id)));
  readonly single = computed(() => (this.selected().length === 1 ? this.selected()[0] : null));
  readonly selectedKeys = computed((): ReadonlySet<string> => new Set(this.selected().map(keyOf)));
  readonly selectedPieces = computed(() => {
    const { back } = this.design();
    return this.pieces().filter((piece) => piece.back === back && this.selectedKeys().has(piece.key));
  });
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
  /** The last piece that came ready made, as it came. */
  private suggested = { key: '', content: '' };
  /** What new drawings start with. */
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

  /** Changes it in what is selected, and the next drawings start with it. */
  setCut(values: Partial<Around>): void {
    const pieces = this.selectedPieces();
    if (!pieces.length) return;
    const cut = { ...pieces[0].cut, ...values };
    this.newCut.set(cut);
    const about = pieces.map(({ key, zero, cut: own }) => [key, { zero, cut: { ...own, ...values } }]);
    this.change({ about: { ...this.design().about, ...Object.fromEntries(about) } }, 'clearance' in values ? 'clearance' : '');
    void this.bridge.call('label-editor', 'set_cut', { cut }).catch(() => undefined);
  }

  /** Adds a drawing that comes ready made, with its 0 at that place of the board. `replaces` removes the previous one. */
  suggest(stored: readonly Item[], at: Point, reference: string, replaces: boolean, cut = this.newCut()): void {
    let scene = this.design();
    if (replaces) scene = without(scene, this.suggested.key);
    if (reference) scene = measuredFrom(scene, [round(at[0]), round(at[1])], reference);
    const items = withFreshIds(stored, new Set([...scene.items, ...scene.other].map((item) => item.id)));
    const key = keyFor(items);
    this.change(put(scene, key, { items, origin: at, back: scene.back, cut }));
    this.tool.set('select');
    this.selectPieces([key]);
    this.suggested = { key, content: contentOf(this.selectedPieces()[0]) };
  }

  /** The key of the ready made drawing that is still selected and as it came, or ''. */
  untouched(): string {
    const [piece, ...others] = this.selectedPieces();
    return piece && !others.length && piece.key === this.suggested.key && contentOf(piece) === this.suggested.content ? piece.key : '';
  }

  /** Another board: nothing to undo. */
  restart(origin: Point): void {
    this.history.reset({ ...EMPTY, back: this.design().back, origin });
    this.select();
  }

  /** What there is now is where undo ends. */
  forgetSteps(): void {
    this.history.reset(this.design());
  }

  change(values: Partial<Scene>, key = '', patience?: number): void {
    this.history.change({ ...this.design(), ...values }, key, patience);
  }

  /** The same drawings, measured from another point. */
  measureFrom([x, y]: Point, reference: string): void {
    this.change(measuredFrom(this.design(), [round(x), round(y)], reference));
  }

  /** Looks at one side of the board. */
  view(back: boolean): void {
    if (back === this.design().back) return;
    this.select();
    this.history.amend(turnedOver(this.design()));
  }

  /** Moves what is selected to the other side. With nothing selected, it only looks at it. */
  flip(): void {
    const keys = this.selectedKeys();
    if (!keys.size) {
      this.view(!this.design().back);
      return;
    }
    this.change(moveOver(this.design(), keys));
    this.selectPieces([...keys]);
  }

  /** Each one is a drawing of its own, unless it cuts what is behind it. */
  add(item: Item): void {
    const [x0, y0, x1, y1] = boxOf(pointsOf(item));
    const { items, about } = this.design();
    const zero: Point = [this.toGrid((x0 + x1) / 2), this.toGrid((y0 + y1) / 2)];
    this.change(this.joined({ ...this.design(), items: [...items, item], about: { ...about, [item.id]: { zero, cut: this.newCut() } } }));
    this.select(item.id);
    this.enterSelected();
    this.tool.set('select');
  }

  /** Over ink it is only visible if it cuts. */
  addImported(item: Art, at: Point): void {
    const placed = { ...item, x: this.toGrid(at[0]), y: this.toGrid(at[1]) };
    this.add({ ...placed, fill: this.isOverInk(pointsOf(placed)) ? 'cut' : 'solid' });
  }

  private toGrid(value: number): number {
    return round(Math.round(value / this.step()) * this.step());
  }

  private joined(scene: Scene): Scene {
    return withCutsJoined(scene, this.letters.metricOf);
  }

  private held: Promise<void> | null = null;
  private free = () => {};

  /** While something is dragged, what changed in KiCad waits: the drag would write over it. */
  hold(): void {
    this.held ??= new Promise((free) => (this.free = free));
  }

  release(): void {
    this.held = null;
    this.free();
  }

  async released(): Promise<void> {
    while (this.held) await this.held;
  }

  /** What was dropped over a shape to cut it joins it, in the same undo step. */
  land(merge: string): void {
    const scene = this.joined(this.design());
    if (scene === this.design()) return;
    this.change(scene, merge, Infinity);
    this.enterSelected();
  }

  /** An item that has just joined a group is still changed on its own. */
  private enterSelected(): void {
    const item = this.single();
    if (item?.group && groupOf(item.id, this.items()).length > 1) this.entered.set(item.group);
  }

  /** `merge` joins consecutive changes of the same value into a single undo step. */
  set(id: string, values: object, merge = Object.keys(values).join(), patience?: number): void {
    const items = this.design().items.map((item) => (item.id === id ? ({ ...item, ...values } as Item) : item));
    const scene = { ...this.design(), items };
    const canJoin = 'look' in values || 'fill' in values;
    this.change(canJoin ? this.joined(scene) : scene, `${id}:${merge}`, patience);
    if (canJoin) this.enterSelected();
    const item = this.design().items.find((i) => i.id === id);
    if (item?.kind === 'text') this.lastText = { font: item.font, size: item.size, bold: item.bold };
  }

  replace(ids: readonly string[], change: (item: Item) => Item, merge = '', patience?: number): void {
    const items = this.design().items.map((item) => (ids.includes(item.id) ? change(item) : item));
    this.change({ items }, merge, patience);
  }

  /** Takes these items as they are now, and leaves the rest. */
  swap(changed: readonly Item[], merge = '', patience?: number): void {
    const known = new Map(changed.map((item) => [item.id, item]));
    this.change({ items: this.design().items.map((item) => known.get(item.id) ?? item) }, merge, patience);
  }

  moveSelected(dx: number, dy: number): void {
    const ids = [...this.selectedIds()];
    this.replace(ids, (item) => move(item, dx, dy), `move:${ids}`);
    this.land(`move:${ids}`);
  }

  /** How much the chosen items are turned. If there is a text, it decides. */
  readonly tilt = computed(() => {
    const selected = this.selected();
    const inside = selected.find((item): item is Text => item.kind === 'text');
    return inside?.angle ?? selected[0]?.turned ?? 0;
  });

  /** Turns the chosen items counterclockwise. */
  turn(angle: number): void {
    const ids = [...this.selectedIds()];
    if (!this.selected().length || !angle) return;
    this.swap(rotateAll(this.items(), ids, angle, this.letters.metricOf).filter((item) => ids.includes(item.id)));
    this.spot.set(null);
  }

  /** A lone text does not change: it must stay readable. */
  readonly canMirror = computed(() => this.selected().length > 1 || this.selected().some((item) => item.kind !== 'text'));

  mirror(axis: 'x' | 'y'): void {
    if (!this.canMirror()) return;
    const ids = [...this.selectedIds()];
    this.swap(mirrorAll(this.items(), ids, axis, this.letters.metricOf).filter((item) => ids.includes(item.id)));
    this.spot.set(null);
  }

  remove(): void {
    const gone = this.selectedIds();
    const sized = new Map(this.items().map((item) => [item.id, item]));
    const items = this.design().items
      .filter((item) => !gone.has(item.id))
      // Without its text, the rectangle keeps the size it had.
      .map((item) => (isBoxed(item) && item.fit && gone.has(item.fit.text) ? { ...(sized.get(item.id) as Boxed), fit: null } : item));
    this.change(withInk({ ...this.design(), items }, this.selectedKeys()));
    this.select();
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

  /** Of a part of a group, the copy stays in it. */
  duplicate(dx = 1, dy = 1): void {
    this.insert(this.toClip(), dx, dy, true);
  }

  /** The SVG that another program copied, if it is newer than what was copied here. */
  copiedSvg(): Promise<SvgFile | null> {
    return this.bridge.call('label-editor', 'copied_svg');
  }

  copy(): void {
    if (!this.selected().length) return;
    this.clip.set(this.toClip());
    void this.bridge.call('label-editor', 'note_copy').catch(() => undefined);
  }

  cut(): void {
    this.copy();
    this.remove();
  }

  private toClip(): Clip {
    const items = this.selected();
    const ids = items.map((item) => item.id);
    const parts = [...this.selectedKeys()].filter((key) => this.items().some((item) => keyOf(item) === key && !ids.includes(item.id)));
    return {
      // Without its text, the rectangle is copied with the size it has.
      items: items.map((item) => (isBoxed(item) && item.fit && !ids.includes(item.fit.text) ? { ...item, fit: null } : item)),
      about: this.design().about,
      parts,
    };
  }

  /** Centered at `at`, or shifted if there is no room. Keeps the place on the grid. */
  paste(at: Point | null): void {
    const clip = this.clip();
    if (!clip) return;
    const [dx, dy] = at ? this.wayTo(clip.items, at) : [0, 0];
    // Right on top of what was copied it would not be visible.
    const [x, y] = dx || dy ? [dx, dy] : [this.step(), this.step()];
    this.insert(clip, x, y, clip.parts.includes(this.entered()));
    this.tool.set('select');
    const about = Object.entries(clip.about).map(([key, { zero, cut }]) => [key, { zero: [round(zero[0] + x), round(zero[1] + y)], cut }]);
    this.clip.set({ ...clip, items: clip.items.map((item) => move(item, x, y)), about: Object.fromEntries(about) });
  }

  /** How far to move the items so their center ends up at `at`, in grid steps. */
  wayTo(items: readonly Item[], at: Point): Point {
    const [x0, y0, x1, y1] = boundsOfAll(items, this.letters.metricOf)!;
    return [this.toGrid(at[0] - (x0 + x1) / 2), this.toGrid(at[1] - (y0 + y1) / 2)];
  }

  private insert({ items, about: known, parts }: Clip, dx: number, dy: number, staysInside: boolean): void {
    const ids = new Map(items.map((item) => [item.id, newId()]));
    const groups = new Map(items.map((item) => [item.group, newId()]));
    const about = { ...this.design().about };
    const copies = items.map((item): Item => {
      const isPart = !!item.group && parts.includes(item.group);
      const group = !item.group || (isPart && !staysInside) ? undefined : isPart ? item.group : groups.get(item.group);
      const copy = { ...move(item, dx, dy), id: ids.get(item.id)!, group, inner: group && item.inner };
      const { zero, cut } = known[keyOf(item)];
      about[keyOf(copy)] ??= { zero: [round(zero[0] + dx), round(zero[1] + dy)], cut };
      const fit = isBoxed(copy) && copy.fit;
      return fit ? { ...copy, fit: { ...fit, text: ids.get(fit.text) ?? fit.text } } : copy;
    });
    const inside = this.entered();
    const scene = this.joined({ ...this.design(), items: [...this.design().items, ...copies], about });
    this.change(withInk(scene, new Set(copies.map(keyOf))));
    this.select(...ids.values());
    if (staysInside && parts.includes(inside)) this.entered.set(inside);
  }

  /** Front is drawn later: a cut only removes what is behind it, in its own group. */
  reorder(direction: 1 | -1): void {
    const items = [...this.design().items];
    const chosen = this.selectedIds();
    for (const key of this.selectedKeys()) {
      const places = items.flatMap((item, i) => (keyOf(item) === key ? [i] : []));
      if (direction > 0) places.reverse();
      for (let n = 1; n < places.length; n++) {
        const [from, to] = [places[n], places[n - 1]];
        if (chosen.has(items[from].id) && !chosen.has(items[to].id)) [items[from], items[to]] = [items[to], items[from]];
      }
    }
    this.change({ items });
  }
  readonly canReorder = computed(() => {
    const item = this.single();
    return !!item && groupOf(item.id, this.items()).length > 1;
  });

  /** The groups with something chosen. One left with a single item no longer counts. */
  readonly groups = computed(() => this.selectedPieces().filter(({ items }) => items.length > 1).map(({ items }) => resolve(items, this.letters.metricOf)));
  readonly canGroup = computed(() => this.selectedKeys().size > 1);

  group(): void {
    if (!this.canGroup()) return;
    const ids = this.selectedPieces().flatMap(({ items }) => items.map((item) => item.id));
    this.change(grouped(this.design(), this.selectedKeys()));
    this.select(...ids);
  }

  /** Groups each of these sets of pieces, on any side. */
  groupAll(sets: readonly ReadonlySet<string>[]): void {
    const ids = [...this.selectedIds()];
    this.change(sets.reduce(grouped, this.design()));
    this.select(...ids.flatMap((id) => groupOf(id, this.items())));
  }

  /** The shapes of each piece that would be merged. Of a part of a group, not what cuts: it also cuts the rest. */
  private readonly merging = computed(() => {
    const pieces = this.selectedPieces();
    const chosen = this.selectedIds();
    const isWhole = pieces.length > 1 || !!pieces[0]?.items.every((item) => chosen.has(item.id));
    return pieces.map(({ items }) =>
      resolve(items, this.letters.metricOf).filter((item): item is Shape => item.kind !== 'text' && (isWhole || (chosen.has(item.id) && isInk(item)))),
    );
  });
  readonly canMerge = computed(() => {
    const shapes = this.merging().flat();
    return shapes.length > 1 && shapes.some(isInk);
  });

  /** Makes one shape of several, with the fill of the one behind. Texts stay over it. Says if it has too much detail. */
  async merge(): Promise<boolean> {
    if (!this.canMerge()) return false;
    const before = this.design();
    const [pieces, parts] = [this.selectedPieces(), this.merging()];
    const outlines = parts.filter((shapes) => shapes.length).map((shapes) =>
      shapes.map((item) => ({
        rings: item.kind === 'art' ? ringsOf(item) : [pathOf(item)],
        width: item.kind === 'line' ? item.width : null,
        add: isInk(item),
      })),
    );
    const { heavy, ...outline } = await this.bridge.call<Pick<Art, 'rings' | 'width' | 'height' | 'x' | 'y'> & { heavy: boolean }>('label-editor', 'merge', { pieces: outlines });
    await this.released();
    if (this.design() !== before) throw new Error('The drawing changed while it was being merged. Try again.');
    const behind = parts.flat().find(isInk)!;
    const look = behind.kind === 'line' ? {} : { fill: behind.fill, stroke: behind.stroke, hatch: behind.hatch };
    const gone = new Set(parts.flat().map((item) => item.id));
    // What cuts a text is still needed there.
    for (const { items } of pieces) {
      const sized = resolve(items, this.letters.metricOf);
      sized.forEach((item, i) => {
        const cuts = (other: Item) => !gone.has(other.id) && isInk(other) && overlap(boundsOf(item, this.letters.metricOf), boundsOf(other, this.letters.metricOf));
        if (!isInk(item) && sized.slice(0, i).some(cuts)) gone.delete(item.id);
      });
    }
    const scene = pieces.length > 1 ? grouped(before, this.selectedKeys()) : before;
    const [first, ...others] = scene.items.filter((item) => gone.has(item.id));
    const key = keyOf(first);
    const isAlone = scene.items.every((item) => keyOf(item) !== key || gone.has(item.id));
    const inner = others.every((item) => item.inner === first.inner) ? first.inner : undefined;
    const merged: Item = { ...art({ ...outline, name: 'Merged shape', ...look }), ...(isAlone ? {} : { group: key, inner }) };
    const items = scene.items.flatMap((item) => (item === first ? [merged] : gone.has(item.id) ? [] : [item]));
    this.change({ ...scene, items, about: { ...scene.about, [keyOf(merged)]: scene.about[key] } });
    this.select(...groupOf(merged.id, this.items()));
    return heavy;
  }

  private readonly parts = computed(() => new Map(this.selectedPieces().map(({ key, items }) => [key, partsOf(items, this.letters.metricOf)])));
  readonly canUngroup = computed(() => [...this.parts().values()].some((parts) => parts.length > 1));

  /** Each part stays where it is, as a drawing of its own. */
  ungroup(): void {
    if (!this.canUngroup()) return;
    const about = { ...this.design().about };
    const changed: Item[] = [];
    for (const [key, parts] of this.parts()) {
      if (parts.length < 2) continue;
      for (const part of parts) about[keyOf(part[0])] = about[key];
      changed.push(...parts.flat());
    }
    const ids = [...this.selectedPieces()].flatMap(({ items }) => items.map((item) => item.id));
    const known = new Map(changed.map((item) => [item.id, item]));
    this.change({ items: this.design().items.map((item) => known.get(item.id) ?? item), about });
    this.select(...ids);
  }

  /** The texts a shape can follow: those of its group and those inside it. */
  textsFor(item: Boxed): Text[] {
    const [x0, y0, x1, y1] = boundsOf(item, this.letters.metricOf);
    const isInside = ({ x, y }: Text) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
    return this.texts().filter((inside) => keyOf(inside) === keyOf(item) || isInside(inside));
  }

  /** They become one drawing: apart, the shape would lose its text. */
  followText(item: Boxed, text: string): void {
    const inside = this.texts().find(({ id }) => id === text);
    if (!inside) return;
    let scene = this.design();
    if (keyOf(inside) !== keyOf(item)) scene = joinedTo(scene, keyOf(inside), keyOf(item));
    const fit = { text, margin: item.fit?.margin ?? 0.5 };
    this.change({ ...scene, items: scene.items.map((other) => (other.id === item.id ? { ...other, fit } : other) as Item) });
    this.select(item.id);
    this.enterSelected();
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

  /** Selects whole pieces, on the side where the first one is. */
  selectPieces(keys: readonly string[]): void {
    const first = this.pieces().find(({ key }) => keys.includes(key));
    if (first) this.view(first.back);
    this.select(...this.items().filter((item) => keys.includes(keyOf(item))).map((item) => item.id));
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

  isEntered(key: string): boolean {
    return this.entered() === key;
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
