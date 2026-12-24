import { afterNextRender, Component, computed, ElementRef, inject, Injector, input, linkedSignal, output, signal } from '@angular/core';

import { Adding, addingOf, combined } from '../../core/board-picker';
import { areaOf, distance, distanceToPath, Point, toPath } from '../../core/geometry';
import { toDrawing, ZoomView } from '../../core/zoom-view';
import { elementSize } from '../../shared/element-size';
import { ZoomControls } from '../../shared/zoom-controls';
import { CutPath, inkOf, stepsOf } from './artwork';
import { BoardDrawing } from './board-drawing';
import { ContextMenu, MenuEntry } from '../../shared/context-menu';
import {
  alongSide, arcInside, Around, Art, boundsOf, boundsOfAll, Box, Boxed, boxOf, bulgeOf, constrain, cornerDepth, cornerLimit, CornerShape, cornerWay, curveOf, Ellipse, ellipse, Fill,
  groupOf, insertPoint, isBoxed, isByCurve, isInside, isOutline, Item, LARGEST_BULGE, line, Look, middle, move, Outline, overlap, pathOf, pointsOf, Poly, poly, Rect, rect,
  resizeArt, resolve, resizeText, rotateAll, round, Shape, sideAngle, sideLength, SMALLEST_MM, SMALLEST_TEXT_MM, spanning, Text, text, textBox, touches, turn, withCornerSize,
  withCurve, withSide,
} from './design';
import { Editor, Spot, ToolName } from './editor';
import { Cut, Inside, LabelArt } from './label-art';
import { Piece, toStored } from './pieces';
import { align, Snap, snap } from './snap';
import { SpotCard } from './spot-card';
import { SpotEdit } from './spot-edit';
import { SvgFile } from './svg-file';
import { Sync } from './sync';

type BoxTool = 'rect' | 'ellipse' | 'shape';
/** The ones in a box go from corner to corner; the rest, point by point. */
type Draft = { kind: 'poly' | 'line'; points: Point[] } | { kind: BoxTool; points: [Point] };

const isBoxTool = (kind: ToolName): kind is BoxTool => kind === 'rect' || kind === 'ellipse' || kind === 'shape';

/** An SVG to add. */
export interface Importing {
  /** Where its center goes, from the design 0 point. */
  at: Point | null;
  /** What was pasted. Without it, the user chooses a file. */
  file?: Promise<SvgFile | null>;
}

/** What the pointer does while it is pressed. */
interface Drag {
  from: Point;
  moved: boolean;
  to: (point: Point, event: PointerEvent) => void;
  /** Turns what is being dragged without releasing it. */
  turn?: (angle: number) => void;
  /** If it is released after moving it. */
  drop?: () => void;
  /** If it is released without moving it. */
  click?: () => void;
}

interface Dimension {
  key: string;
  left: number;
  top: number;
  label: string;
  value: number;
  /** What it is and what unit it is measured in, for someone who cannot see the drawing. */
  name: string;
  min: number;
  max: number;
  /** null if it only informs. */
  set: ((value: number) => void) | null;
}

interface Menu {
  label: string;
  at: Point;
  groups: MenuEntry[][];
}

/** Turn in progress: around what, and where the handle goes. */
interface Turning {
  centre: Point;
  handle: Point;
}

const CLICK_PX = 3;
const SNAP_PX = 7;
const CLOSE_PX = 10;
const SIDE_PX = 6;
/** Farther than this, lining up with the pads of a footprint would be a coincidence. */
const NEARBY_MM = 5;
const SHORTEST_LABELLED_PX = 46;
/** From the shape to the rotate handle: the top dimension fits between the two. */
const TURN_PX = 50;
const TURN_STEP = 15;
/** From the corner or the arc to its handle. */
const ROUND_PX = 18;
const ROUND_STEP_MM = 0.1;
const TEXT_STEP_MM = 0.1;
const CURVE_STEP_MM = 0.1;
/** On a shorter side, the middle handle covers the corner handles. */
const SHORTEST_WITH_MIDDLE_PX = 60;
const SHORTEST_ROUNDED_PX = 56;
const FILLS: [Fill, string][] = [['solid', 'Filled'], ['hatch', 'Hatched'], ['outline', 'Outline'], ['cut', 'Cut out']];
const LOOKS: [Look, string][] = [['boxed', 'In a box'], ['cut', 'Cut out'], ['plain', 'Plain']];
const CORNERS: [CornerShape, string][] = [['square', 'Square'], ['round', 'Fillet'], ['cut', 'Chamfer']];
const KEYS: Record<string, ToolName> = { v: 'select', p: 'poly', b: 'rect', c: 'ellipse', l: 'line', t: 'text' };
const ARROWS: Record<string, Point> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

@Component({
  selector: 'app-label-canvas',
  imports: [BoardDrawing, ContextMenu, LabelArt, SpotCard, ZoomControls],
  templateUrl: './label-canvas.html',
  styleUrl: './label-canvas.css',
  host: { '(document:keydown)': 'press($event)', '(document:pointerdown)': 'leaveKeyboard()' },
})
export class LabelCanvas {
  readonly zoom = input.required<ZoomView>();
  /** Where what is selected runs into something, as path data. */
  readonly clash = input('');
  readonly importSvg = output<Importing>();
  readonly merge = output<void>();

  protected readonly editor = inject(Editor);
  protected readonly edit = inject(SpotEdit);
  private readonly sync = inject(Sync);
  protected readonly board = this.sync.board;
  private readonly element: HTMLElement = inject(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  protected readonly size = elementSize();
  protected readonly metricOf = this.editor.letters.metricOf;

  /** What is being drawn. It is discarded when switching tool or side. */
  protected readonly draft = linkedSignal<string, Draft | null>({
    source: () => `${this.editor.tool()}|${this.editor.design().back}`,
    computation: () => null,
  });
  protected readonly cursor = signal<Snap | null>(null);
  /** Shift while a box is drawn. */
  private readonly isShifted = signal(false);
  protected readonly guides = signal<Snap | null>(null);
  protected readonly editing = signal('');
  protected readonly panning = signal(false);
  /** Selection box. Toward the left, touching the items is enough, as in KiCad. */
  protected readonly marquee = signal<{ path: string; touching: boolean } | null>(null);
  protected readonly menu = signal<Menu | null>(null);
  protected readonly turning = signal<Turning | null>(null);
  /** First key of a dimension that started being typed without clicking on it. */
  protected readonly firstKey = signal('');
  /** The text being typed on the drawing. */
  protected readonly writing = signal('');
  /** Typed dimensions of what is being drawn. Empty ones follow the pointer. */
  protected readonly typed = linkedSignal<Draft | null, readonly [string, string]>({
    source: () => this.draft(),
    computation: () => ['', ''],
  });
  protected readonly cardIsOpen = linkedSignal({
    source: () => `${this.editor.single()?.id} ${this.editor.spot() !== null}`,
    computation: () => false,
  });
  /** After turning, a typed number is the angle. */
  private readonly turnedLast = linkedSignal({
    source: () => JSON.stringify([this.editor.selected().map((item) => item.id), this.editor.spot()]),
    computation: () => false,
  });
  private drag: Drag | null = null;
  private readonly paths = new WeakMap<Item, readonly Point[]>();
  /** Did the keyboard get here with Tab? */
  protected isTabbed = false;
  /** The item where the last click landed: with the pointer captured, the double click does not say which one it is. */
  private pressed = '';

  /** Millimeters per pixel. */
  protected readonly scale = computed(() => {
    const { width, height } = this.size();
    const view = this.zoom().view();
    return width && height ? Math.max(view.width / width, view.height / height) : 0.1;
  });
  /** What is really visible: the drawing is centered in the canvas. */
  private readonly visible = computed(() => {
    const view = this.zoom().view();
    const { width, height } = this.size();
    const mm = this.scale();
    return {
      x: view.x - (width * mm - view.width) / 2,
      y: view.y - (height * mm - view.height) / 2,
      width: width * mm,
      height: height * mm,
    };
  });
  protected readonly grid = computed(() => {
    const [x, y] = this.editor.design().origin;
    const { width, height, ...corner } = this.visible();
    // Up close every step is visible; from far away, one in every 5 or every 25.
    const step = [1, 5, 25].map((n) => n * this.editor.step()).find((s) => s / this.scale() >= 7);
    return { x: corner.x - x, y: corner.y - y, width, height, step: step ?? 0 };
  });

  private readonly onThisSide = computed(() => {
    const { back } = this.editor.design();
    return this.editor.pieces().filter((piece) => piece.back === back);
  });
  /** What is drawn here because KiCad does not have it like this yet, or because it is selected. */
  protected readonly live = computed(() => {
    const [keys, shown] = [this.editor.selectedKeys(), this.sync.shown()];
    const isLive = ({ key }: Piece) => keys.has(key) || !shown.has(key);
    const still = new Set(this.onThisSide().filter((piece) => !isLive(piece)).map(({ key }) => shown.get(key)!));
    const drawn = this.onThisSide().filter(isLive).map((piece) => {
      const { items, origin, back, cut } = toStored(piece, this.metricOf);
      return { piece, origin, back, cut, steps: stepsOf(items, this.metricOf), bounds: boundsOfAll(items, this.metricOf)! };
    });
    return drawn.map(({ piece, origin, back, cut, steps, bounds }, i) => {
      // The same order as in Python: collisions.py.
      const first = cut.drawings ? drawn.filter((other, j) => j !== i && (!other.cut.drawings || j < i)) : [];
      const beside = first.flatMap((other) => inkOf(other.steps, this.metricOf, other.origin));
      return {
        key: piece.key,
        transform: `translate(${piece.zero[0]} ${piece.zero[1]})`,
        steps,
        bounds,
        cut: this.cutAround(bounds, origin, back, cut, still, beside),
        inside: this.insideOf(origin, back, cut),
      };
    });
  });
  /** The drawings of the board that are already drawn here, or that are no longer there. */
  protected readonly hidden = computed((): ReadonlySet<string> => {
    const live = new Set(this.live().map(({ key }) => key));
    const seen = new Set([...this.sync.shown()].filter(([key]) => !live.has(key)).map(([, id]) => id));
    return new Set(this.board().parts.filter(({ id, label }) => label && !seen.has(id)).map(({ id }) => id));
  });
  /** What a click takes. The smallest goes on top: under a larger one it could not be reached. */
  protected readonly shapes = computed(() =>
    this.onThisSide()
      .flatMap(({ items }) => resolve(items, this.metricOf))
      .map((item) => ({
        id: item.id,
        d: this.shapeOf(item),
        area: item.kind === 'line' ? 0 : areaOf(this.pathOf(item)),
        isLine: item.kind === 'line',
        isHollow: 'fill' in item && item.fill === 'outline',
        selected: this.editor.isSelected(item.id),
        crowded: this.editor.crowded().has(item.id),
      }))
      .sort((a, b) => b.area - a.area),
  );
  private readonly over = signal('');
  /** What a click here would select: the whole piece, except in a group that was entered. */
  protected readonly reached = computed(() => new Set(this.over() ? this.editor.wholeOf(this.over()) : []));
  protected readonly groupBoxes = computed(() =>
    this.editor.groups().map((members) => {
      const [x0, y0, x1, y1] = boundsOfAll(members, this.metricOf)!;
      const away = 5 * this.scale();
      return toPath([[x0 - away, y0 - away], [x1 + away, y0 - away], [x1 + away, y1 + away], [x0 - away, y1 + away]], true);
    }),
  );
  /** Points that can be dragged: the ones of the item and the middle of each side. */
  protected readonly handles = computed(() => {
    const item = this.editor.single();
    if (!item || this.draft() || this.writing()) return null;
    const points = item.kind === 'text' ? textBox(item, this.metricOf(item)) : pointsOf(item);
    const sides = item.kind === 'line' ? points.slice(1) : points;
    const middles = sides.map((_, index) => ({ index, at: this.middleOf(item, points, index) }));
    const fits = (index: number) => sideLength(points[index], points[(index + 1) % 4]) / this.scale() >= SHORTEST_WITH_MIDDLE_PX;
    return {
      points,
      middles: item.kind === 'art' ? [] : item.kind === 'text' || item.kind === 'ellipse' ? middles.filter(({ index }) => fits(index)) : middles,
      rounds: item.kind !== 'rect' && item.kind !== 'poly' ? [] : points.map((_, i) => this.roundHandle(item, i)),
    };
  });
  /** The rotate handle, above the chosen items, or below if it does not fit. */
  protected readonly turner = computed((): { from: Point; at: Point } | null => {
    const turning = this.turning();
    if (turning) return { from: turning.centre, at: turning.handle };
    const selected = this.editor.selected();
    if (!selected.length || this.draft() || this.editor.tool() !== 'select' || this.writing()) return null;
    const [x0, y0, x1, y1] = boundsOfAll(selected, this.metricOf)!;
    const away = TURN_PX * this.scale();
    const x = (x0 + x1) / 2;
    const fitsAbove = this.toPixels([x, y0 - away])[1] > 14;
    return fitsAbove ? { from: [x, y0], at: [x, y0 - away] } : { from: [x, y1], at: [x, y1 + away] };
  });
  /** The chosen corner or side, and where it is on the canvas. */
  protected readonly chosen = computed(() => {
    const item = this.editor.single();
    const spot = this.editor.spot();
    if (!spot || !item || !isOutline(item) || this.editor.tool() !== 'select') return null;
    const points = pointsOf(item);
    if (spot.index >= points.length) return null;
    const a = points[spot.index];
    const b = points[(spot.index + 1) % points.length];
    const isSide = spot.kind === 'side';
    const bulge = isSide ? bulgeOf(item, spot.index) : 0;
    const at = isSide ? alongSide(a, b, bulge, spot.at / (sideLength(a, b) || 1)) : a;
    const [x0, y0, x1, y1] = boundsOf(item, this.metricOf);
    const [left, top] = this.toPixels([x0, y0]);
    const [right, bottom] = this.toPixels([x1, y1]);
    return { at, side: isSide ? toPath([a, ...arcInside(a, b, bulge), b]) : '', anchor: this.toPixels(at), box: [left, top, right, bottom] as const };
  });

  /** Handle to curve the chosen side: it takes the place of the one that adds a point. */
  protected readonly curver = computed((): Point | null => {
    const item = this.editor.single();
    const spot = this.editor.spot();
    if (!this.chosen()?.side || !item || !isOutline(item)) return null;
    return this.middleOf(item, pointsOf(item), spot!.index);
  });

  /** Where what is being drawn ends now, with whatever was typed. */
  private readonly draftEnd = computed((): Point | null => {
    const draft = this.draft();
    if (!draft) return null;
    const from = draft.points.at(-1)!;
    const free = this.cursor()?.point ?? [from[0] + 5, from[1] + (isBoxTool(draft.kind) ? 3 : 0)];
    const [first, second] = this.typed().map((value, i) => {
      const number = value.trim() ? Number(value.replace(',', '.')) : NaN;
      const isLength = i === 0 || isBoxTool(draft.kind);
      return Number.isFinite(number) && (!isLength || number >= SMALLEST_MM) ? number : null;
    });
    if (first === null && second === null) return isBoxTool(draft.kind) ? this.evenEnd(from, free) : free;
    return constrain(from, free, isBoxTool(draft.kind), [first, second]);
  });
  protected readonly draftPath = computed(() => {
    const draft = this.draft();
    const end = this.draftEnd();
    if (!draft || !end) return '';
    if (isBoxTool(draft.kind)) return toPath(pathOf(this.boxItem(draft.kind, spanning(draft.points[0], end))), true);
    return toPath([...draft.points, end]);
  });
  /** The two dimensions of what is being drawn, next to the pointer. */
  protected readonly draftSizes = computed(() => {
    const draft = this.draft();
    const end = this.draftEnd();
    if (!draft || !end) return null;
    const from = draft.points.at(-1)!;
    const isRect = isBoxTool(draft.kind);
    const values = isRect
      ? [Math.abs(end[0] - from[0]), Math.abs(end[1] - from[1])]
      : [sideLength(from, end), Math.round(sideAngle(from, end) * 10) / 10];
    const names = isRect ? ['Width in mm', 'Height in mm'] : ['Length in mm', 'Angle in degrees'];
    const [x, y] = this.toPixels(end);
    const { width, height } = this.size();
    return {
      left: Math.max(8, Math.min(x + 18, width - 190)),
      top: Math.max(8, Math.min(y + 18, height - 60)),
      fields: values.map((value, i) => ({
        // Each new point starts with new fields, without what was typed for the previous one.
        key: `${draft.points.length}:${i}`,
        name: names[i],
        unit: i && !isRect ? '°' : 'mm',
        live: `${+value.toFixed(3)}`,
        typed: this.typed()[i],
      })),
    };
  });
  protected readonly dimensions = computed((): Dimension[] => {
    if (this.draft() || this.editor.tool() !== 'select' || this.writing()) return [];
    const item = this.editor.single();
    const sides = !item ? [] : item.kind === 'text' ? this.textMeasure(item) : this.measures(item, (side) => (value) => this.setSide(item, side, value));
    const spot = this.editor.spot();
    // The dimension of the chosen item goes first: it is the one that changes when typing a number.
    const chosen = spot?.kind === 'side' ? sides.filter((d) => d.key === `${item!.id}:${this.sideKey(item!, spot.index)}`) : [];
    return [...chosen, ...this.spotMeasures(), ...sides.filter((d) => !chosen.includes(d)), ...this.turnMeasure()];
  });
  /** Where and how the text being typed looks, to type over it. */
  protected readonly writer = computed(() => {
    const item = this.editor.texts().find((text) => text.id === this.writing());
    if (!item) return null;
    const [left, top] = this.toPixels([item.x, item.y]);
    const { cap } = this.metricOf(item);
    return { item, left, top, size: Math.max(13, (cap || item.size) / 0.72 / this.scale()) };
  });

  protected readonly help = computed(() => {
    const draft = this.draft();
    switch (this.editor.tool()) {
      case 'poly':
        if (!draft) return 'Click where the first corner goes.';
        return draft.points.length > 2
          ? 'Click the first corner or press Enter to close the shape.'
          : 'Click the next corner, or type its length. Tab goes to the angle.';
      case 'line':
        return draft ? 'Click the next point, or type its length. Enter finishes.' : 'Click where the line starts.';
      case 'rect':
        return draft ? 'Click the opposite corner, or type the width. Tab goes to the height.' : 'Drag from corner to corner.';
      case 'ellipse':
        return draft ? 'Click the opposite corner, or type the width. Shift makes a circle.' : 'Drag from corner to corner. Hold Shift for a circle.';
      case 'shape':
        return draft ? 'Click the opposite corner, or type the width.' : `Drag to draw the ${this.editor.readyShape().name.toLowerCase()}, or press Enter.`;
      case 'text':
        return 'Click where the text goes.';
      default: {
        if (this.writing()) return 'Press Enter when the text is ready.';
        if (this.turning()) return 'It turns in steps of 15°. Hold Shift to turn freely.';
        const item = this.editor.single();
        if (!this.editor.selected().length) {
          const first = this.editor.items().length ? 'Click a drawing to change it, or drag to select several.' : '';
          return `${first} Right-click for options, or drag with it to move the view.`.trim();
        }
        if (this.curver()) return 'Drag the dot in the middle to curve the side. Type a number to change it, or right-click for options.';
        if (this.editor.spot()) return 'Type a number to change it, or right-click for options.';
        if (!item) return this.editor.canGroup() ? 'Ctrl+G groups them into one drawing. Right-click for options.' : 'Double-click an item to change it on its own. Right-click for options.';
        if (item.kind === 'text') return 'Drag a corner to resize it. Double-click to write. Space turns it.';
        if (item.kind === 'art') return 'Drag a corner to resize it. Hold Shift to stretch it. Space turns it.';
        if (item.kind === 'ellipse') return 'Drag a corner to resize it. Hold Shift for a circle. Space turns it.';
        return `${item.kind === 'line' ? '' : 'Drag a round dot to round its corner. '}Right-click for options. Space turns it.`;
      }
    }
  });

  /** The footprints on this side, measured from the origin, with the centers of their pads. */
  private readonly components = computed(() => {
    const { origin, back } = this.editor.design();
    return this.board().parts.flatMap((part) => {
      const pads = part.pads
        .filter((pad) => (back ? pad.back : pad.front))
        .map((pad): Point => [round((back ? -pad.x : pad.x) - origin[0]), round(pad.y - origin[1])]);
      return pads.length ? [{ reference: part.reference, pads, box: boxOf(pads) }] : [];
    });
  });
  /** Pad centers. The ones of the footprint being measured from also line up. */
  private readonly pads = computed(() => {
    const { reference } = this.editor.design();
    if (!this.editor.aligns()) return { all: [], own: [] };
    return {
      all: this.components().flatMap((part) => part.pads),
      own: this.components().filter((part) => part.reference === reference).flatMap((part) => part.pads),
    };
  });

  /** What a piece is cut around. Only what is near: there can be thousands of pads. */
  private cutAround(
    bounds: Box, [x, y]: Point, back: boolean, { pads, silk, loose, drawings, clearance }: Around, still: ReadonlySet<string>, beside: readonly CutPath[],
  ): Cut | null {
    const box: Box = [bounds[0] + x - clearance, bounds[1] + y - clearance, bounds[2] + x + clearance, bounds[3] + y + clearance];
    const side = back ? 'back' : 'front';
    const { exposed, componentSilk, looseSilk, labelSilk } = this.board();
    const around = [...(pads ? exposed[side] : []), ...(silk ? componentSilk[side] : []), ...(loose ? looseSilk[side] : []), ...(drawings ? labelSilk[side].filter(({ id }) => still.has(id)) : [])];
    const near = around.filter((opening) => overlap(box, opening.box));
    const paths = [...near.map(({ d }) => ({ d })), ...beside];
    return paths.length ? { paths, transform: `translate(${-x} ${-y})`, clearance } : null;
  }

  /** Where it is printed, if it is cut at the edge of the board. */
  private insideOf([x, y]: Point, back: boolean, { edge, clearance }: Around): Inside | null {
    const { area } = this.board();
    return edge && area ? { d: area, transform: `translate(${-x} ${-y})${back ? ' scale(-1 1)' : ''}`, clearance } : null;
  }

  /** Stops drawing without adding anything. */
  protected cancel(): void {
    this.draft.set(null);
    this.focusDrawing();
  }

  protected down(event: PointerEvent): void {
    const svg = event.currentTarget as SVGSVGElement;
    svg.focus({ preventScroll: true });
    const at = this.at(event);
    if (event.button === 1 || event.button === 2) {
      event.preventDefault();
      const target = event.target as Element;
      this.pan(event, () => event.button === 2 && this.openMenu(target, at, event));
      return;
    }
    if (event.button !== 0) return;
    if (this.editor.tool() !== 'select') {
      svg.setPointerCapture(event.pointerId);
      this.draw(at);
      return;
    }
    const target = event.target as Element;
    const handle = target.getAttribute('data-handle');
    const id = target.getAttribute('data-item');
    const adding = addingOf(event);
    // Two quick clicks that add are not a double click.
    this.pressed = (!adding && id) || '';
    if (handle === 'turn') this.grabTurner(at);
    else if (handle === 'curve') this.grabCurve(at);
    else if (handle?.startsWith('r')) this.grabRound(Number(handle.slice(1)), at);
    else if (handle) this.grabHandle(handle, at);
    else if (id && !adding) this.grabItem(id, at);
    else this.startMarquee(at, adding, id);
    if (this.drag) this.editor.hold();
    svg.setPointerCapture(event.pointerId);
  }

  protected doubleClick(): void {
    const { editor } = this;
    if (editor.tool() !== 'select') return;
    const entered = editor.enter(this.pressed);
    if (editor.texts().some((item) => item.id === this.pressed)) this.write(this.pressed);
    else if (!entered) editor.addPointHere();
  }

  /** Writes a text in its place. */
  protected write(id: string): void {
    this.editor.select(id);
    this.writing.set(id);
    afterNextRender(() => this.element.querySelector<HTMLInputElement>('.writer')?.select(), { injector: this.injector });
  }

  protected stopWriting(refocus = false): void {
    const item = this.writer()?.item;
    if (!item) return;
    this.writing.set('');
    // Without letters it is not visible and cannot be chosen.
    if (!item.text.trim()) {
      this.editor.select(item.id);
      this.editor.remove();
    }
    if (refocus) this.focusDrawing();
  }

  protected closeMenu(): void {
    if (!this.menu()) return;
    this.menu.set(null);
    this.focusDrawing();
  }

  /** Closes the card and gives the keyboard back to the drawing. */
  protected closeCard(event: Event): void {
    event.preventDefault();
    this.cardIsOpen.set(false);
    this.focusDrawing();
  }

  protected hover(event: PointerEvent): void {
    if (this.panning()) {
      this.zoom().pan(event);
      this.drag!.moved ||= distance(this.drag!.from, [event.clientX, event.clientY]) > CLICK_PX;
      return;
    }
    const at = this.at(event);
    this.over.set((event.target as Element).getAttribute('data-item') ?? '');
    this.isShifted.set(event.shiftKey);
    this.cursor.set(this.snap(at));
    const { drag } = this;
    if (!drag) return;
    drag.moved ||= distance(drag.from, at) > CLICK_PX * this.scale();
    if (drag.moved) drag.to(at, event);
  }

  protected leave(): void {
    this.cursor.set(null);
    this.over.set('');
  }

  protected up(event: PointerEvent): void {
    const { drag } = this;
    this.drag = null;
    this.guides.set(null);
    this.marquee.set(null);
    this.turning.set(null);
    if (this.panning()) {
      this.panning.set(false);
      this.zoom().endPan();
    }
    if (drag?.moved) drag.drop?.();
    else if (drag && event.type === 'pointerup') drag.click?.();
    this.editor.release();
    // A box can be made by dragging or with two clicks.
    const draft = this.draft();
    if (draft && isBoxTool(draft.kind) && event.type === 'pointerup') {
      const at = this.at(event);
      if (distance(draft.points[0], at) > CLOSE_PX * this.scale()) this.finish(this.evenEnd(draft.points[0], this.snap(at).point));
    }
  }

  /** Returns nothing: with a false, Angular cancels the click and the dropdown menus do not open. */
  protected leaveKeyboard(): void {
    this.isTabbed = false;
  }

  protected press(event: KeyboardEvent): void {
    const target = event.target as HTMLElement;
    if (!this.element.isConnected || event.defaultPrevented) return;
    if (event.key === 'Tab') this.isTabbed = true;
    // A button or an option uses its keys if it was reached with the keyboard; after a click, they belong to the drawing.
    const { isTabbed } = this;
    const isChoice = target.matches('[type=radio], [type=checkbox]');
    if (isChoice ? isTabbed && (event.key === ' ' || event.key in ARROWS) : target.matches('input, select, textarea')) return;
    const { editor } = this;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    const run = (action: () => void) => {
      event.preventDefault();
      action();
    };
    if (event.ctrlKey || event.metaKey) {
      if (key === 'z') run(() => (this.draft() ? this.dropPoint() : event.shiftKey ? editor.redo() : editor.undo()));
      else if (key === 'y') run(() => editor.redo());
      else if (key === 'c' && editor.selected().length && !getSelection()?.toString()) run(() => editor.copy());
      else if (key === 'x' && editor.selected().length) run(() => editor.cut());
      else if (key === 'v' && !this.draft()) run(() => void this.pasteLast(this.cursor()?.point ?? null));
      else if (key === 'd' && editor.selected().length) run(() => editor.duplicate());
      else if (key === 'a') run(() => editor.selectAll());
      else if (key === 'g') run(() => (event.shiftKey ? editor.ungroup() : editor.group()));
      return;
    }
    if (event.altKey) return;
    if (key === 'r' || (key === ' ' && !(isTabbed && target.matches('button, a')))) run(() => this.turn(event.shiftKey ? -90 : 90));
    else if (key === 'ContextMenu' || (key === 'F10' && event.shiftKey)) run(() => this.openMenuHere());
    else if (event.shiftKey && (key === 'h' || key === 'v')) run(() => this.isIdle() && editor.mirror(key === 'h' ? 'x' : 'y'));
    else if (key === 'f') run(() => this.isIdle() && editor.flip());
    else if (key in KEYS) run(() => editor.tool.set(KEYS[key]));
    else if (key === 'Escape') run(() => this.back());
    else if (key === 'Enter' && !(isTabbed && target.matches('button, a'))) run(() => this.confirm());
    else if ((key === 'Backspace' || key === 'Delete') && this.draft()) run(() => this.dropPoint());
    else if (key === 'Delete' || key === 'Backspace') editor.selected().length && run(() => editor.removePointHere() || editor.remove());
    else if (key in ARROWS && editor.selected().length) {
      const [x, y] = ARROWS[key];
      const step = editor.step();
      run(() => editor.moveSelected(x * step, y * step));
    } else if (key === 'Tab' && this.draft()) run(() => this.typeSize(event.shiftKey ? 1 : 0));
    else if (/^[\d.,]$/.test(key)) {
      // Typing a number is typing a dimension: the one of what is being drawn, of the chosen item, or the angle.
      if (this.draft()) run(() => this.typeSize(0, key));
      else {
        const all = this.dimensions().filter((dimension) => dimension.set);
        const first = this.turnedLast() ? all.at(-1) : all[0];
        if (first) run(() => this.beginEdit(first, key));
      }
    }
  }

  /** Moves the keyboard to one of the two dimensions of what is being drawn. */
  private typeSize(index: number, key = ''): void {
    const field = this.element.querySelectorAll<HTMLInputElement>('.draft-sizes input')[index];
    if (!field) return;
    if (key) {
      this.setTyped(index, key);
      field.value = key;
    }
    field.focus();
    if (!key) field.select();
  }

  protected setTyped(index: number, value: string): void {
    this.typed.update(([first, second]) => (index ? [first, value] : [value, second]));
  }

  protected pressSize(event: KeyboardEvent, index: number): void {
    if (!['Tab', 'Enter', 'Escape'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Tab') {
      this.typeSize(1 - index);
      return;
    }
    const end = this.draftEnd()!;
    this.focusDrawing();
    if (event.key === 'Escape') this.typed.set(['', '']);
    else if (isBoxTool(this.draft()!.kind)) this.finish(end);
    else this.draw(end, true);
  }

  /** Finishes what is being drawn. With nothing started, it places something at the center of the dimensions. */
  protected confirm(): void {
    const draft = this.draft();
    const tool = this.editor.tool();
    if (!draft) {
      if (tool === 'rect') this.addShape(rect({ width: 6, height: 3 }));
      else if (tool === 'ellipse') this.addShape(ellipse({ width: 3, height: 3 }));
      else if (tool === 'shape') this.addShape(this.boxItem('shape', rect({ width: this.editor.readyShape().size, height: this.editor.readyShape().size })));
      else if (tool !== 'select') this.draw([0, 0], true);
      else if (this.editor.single()?.kind === 'text') this.write(this.editor.single()!.id);
      else this.openCard();
    } else if (isBoxTool(draft.kind)) this.finish(this.draftEnd()!);
    else this.finish();
  }

  protected beginEdit(dimension: Dimension, key = ''): void {
    this.firstKey.set(key);
    this.editing.set(dimension.key);
    const focus = () => {
      const field = this.element.querySelector<HTMLInputElement>('.dimension input');
      field?.focus();
      if (!key) field?.select();
    };
    afterNextRender(focus, { injector: this.injector });
  }

  protected pressEdit(event: KeyboardEvent, dimension: Dimension): void {
    if (!['Tab', 'Enter', 'Escape'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Escape') this.editing.set('');
    else this.endEdit(dimension, event);
    if (event.key !== 'Tab') {
      this.focusDrawing();
      return;
    }
    const all = this.dimensions().filter((other) => other.set);
    const now = all.findIndex((other) => other.key === dimension.key);
    this.beginEdit(all.at((now + (event.shiftKey ? -1 : 1)) % all.length)!);
  }

  protected endEdit(dimension: Dimension, event: Event): void {
    if (this.editing() !== dimension.key) return;
    this.editing.set('');
    const value = Number((event.target as HTMLInputElement).value.replace(',', '.'));
    if (value >= dimension.min && value <= dimension.max && value !== dimension.value) dimension.set!(value);
  }

  private back(): void {
    if (this.draft()) this.cancel();
    else if (this.editor.tool() !== 'select') this.editor.tool.set('select');
    else if (this.editor.spot()) this.editor.spot.set(null);
    else this.editor.select();
  }

  /** With the keyboard: chooses the first corner if nothing is chosen, and moves to the card. */
  private openCard(): void {
    const item = this.editor.single();
    if (!item || !isOutline(item)) return;
    if (!this.editor.spot()) this.editor.spot.set({ kind: 'corner', index: 0 });
    this.cardIsOpen.set(true);
    afterNextRender(() => this.element.querySelector<HTMLElement>('app-spot-card button')?.focus(), { injector: this.injector });
  }

  private dropPoint(): void {
    const draft = this.draft()!;
    const points = draft.points.slice(0, -1);
    this.draft.set(isBoxTool(draft.kind) || !points.length ? null : { kind: draft.kind as 'poly' | 'line', points });
  }

  private draw(at: Point, exact = false): void {
    const { editor } = this;
    const draft = this.draft();
    const isTyped = this.typed().some((value) => value);
    const point = exact ? at : isTyped ? this.draftEnd()! : this.snap(at).point;
    const tool = editor.tool();
    if (tool === 'text') {
      const item = text({ x: point[0], y: point[1], ...editor.textStyle(), look: editor.isOverInk([point]) ? 'cut' : 'boxed' });
      editor.add(item);
      this.write(item.id);
    } else if (!draft) {
      this.draft.set(isBoxTool(tool) ? { kind: tool, points: [point] } : { kind: tool as 'poly' | 'line', points: [point] });
    } else if (isBoxTool(draft.kind)) {
      this.finish(isTyped ? point : this.evenEnd(draft.points[0], point));
    } else {
      const reach = exact ? SMALLEST_MM / 2 : CLOSE_PX * this.scale();
      const closes = draft.kind === 'poly' && draft.points.length > 2 && distance(draft.points[0], exact || isTyped ? point : at) < reach;
      // The second click of a double click lands on the last point.
      if (closes || distance(draft.points.at(-1)!, point) < SMALLEST_MM / 2) this.finish();
      else this.draft.set({ kind: draft.kind as 'poly' | 'line', points: [...draft.points, point] });
    }
  }

  private finish(corner?: Point): void {
    const draft = this.draft()!;
    if (isBoxTool(draft.kind)) {
      const box = spanning(draft.points[0], corner!);
      if (Math.min(box.width, box.height) < SMALLEST_MM) return;
      const shape = this.boxItem(draft.kind, box);
      this.cancel();
      this.addShape(shape);
    } else if (draft.kind === 'poly' && draft.points.length > 2) {
      this.cancel();
      this.editor.add({ ...poly(draft.points), fill: this.editor.isOverInk(draft.points) ? 'cut' : 'solid' });
    } else if (draft.kind === 'line' && draft.points.length > 1) {
      this.cancel();
      this.editor.add(line(draft.points));
    }
  }

  private addShape(shape: Item): void {
    this.editor.add({ ...shape, fill: this.editor.isOverInk(pointsOf(shape)) ? 'cut' : 'solid' } as Item);
  }

  private boxItem(kind: BoxTool, box: Rect): Shape {
    if (kind === 'rect') return box;
    const { x, y, width, height } = box;
    return kind === 'ellipse' ? ellipse({ x, y, width, height }) : (this.editor.readyShape().make(box) as Shape);
  }

  /** The corner of a box with equal sides: with Shift, or without it in the shapes that keep their proportions. */
  private evenEnd(from: Point, to: Point): Point {
    const isEven = this.editor.tool() === 'shape' && this.editor.readyShape().isEven;
    return isEven === this.isShifted() ? to : evened(from, to);
  }

  private pan(event: PointerEvent, click: () => void): void {
    this.panning.set(true);
    this.zoom().startPan(event);
    this.drag = { from: [event.clientX, event.clientY], moved: false, to: () => undefined, click };
  }

  /** From an item only while adding: a click is then for that item. */
  private startMarquee(from: Point, adding: Adding, id: string | null): void {
    const { editor } = this;
    const kept = new Set(editor.selected().map((item) => item.id));
    const wholes = new Map(editor.items().map((item) => [item.id, adding ? editor.wholeOf(item.id) : groupOf(item.id, editor.items())]));
    this.drag = {
      from,
      moved: false,
      to: (point) => {
        const touching = point[0] < from[0];
        const box = boxOf([from, point]);
        this.marquee.set({ path: toPath([from, [point[0], from[1]], point, [from[0], point[1]]], true), touching });
        const found = editor.items().filter((item) => this.isWithin(item, box, touching));
        editor.select(...combined(kept, found.map((item) => wholes.get(item.id)!), adding));
      },
      click: () => {
        if (id) editor.select(...combined(kept, [wholes.get(id)!], adding));
        else if (!adding) editor.select();
      },
    };
  }

  private isWithin(item: Item, box: Box, touching: boolean): boolean {
    const points = this.pathOf(item);
    return touching ? touches(points, item.kind !== 'line', box) : isInside(points, box);
  }

  private grabItem(id: string, from: Point): void {
    const { editor } = this;
    const whole = editor.wholeOf(id);
    const wasSelected = whole.every((other) => editor.isSelected(other));
    if (!wasSelected) editor.select(...whole);
    let ids = editor.selected().map((i) => i.id);
    let base: readonly Item[] = editor.selected();
    let box = boundsOfAll(base, this.metricOf)!;
    let centre = middle([box[0], box[1]], [box[2], box[3]]);
    // The item point closest to where it was grabbed snaps to the grid.
    let anchor = nearest(from, anchorsOf(base.find((i) => i.id === id)!));
    const centres = this.centresOfOthers();
    const merge = `drag:${performance.now()}`;
    let last = from;
    let started = false;
    const to = (point: Point) => {
      last = point;
      const [freeX, freeY] = [point[0] - from[0], point[1] - from[1]];
      const found = this.snap([anchor[0] + freeX, anchor[1] + freeY], ids);
      const targets = [...centres, ...this.targetsNear([box[0] + freeX, box[1] + freeY, box[2] + freeX, box[3] + freeY])];
      const { x, y } = align([centre[0] + freeX, centre[1] + freeY], targets, SNAP_PX * this.scale());
      this.guides.set({
        ...found,
        guideX: x ? x[0] : found.guideX,
        guideY: y ? y[1] : found.guideY,
        marks: [x, y].filter((mark) => mark !== null),
      });
      const dx = x ? x[0] - centre[0] : found.point[0] - anchor[0];
      const dy = y ? y[1] - centre[1] : found.point[1] - anchor[1];
      editor.swap(base.map((i) => move(i, dx, dy)), merge, Infinity);
    };
    this.drag = {
      from,
      moved: false,
      to: (point, event) => {
        if (event.altKey && !started) {
          // With Alt a copy is dragged.
          editor.duplicate(0, 0);
          ids = editor.selected().map((i) => i.id);
          base = editor.selected();
        }
        started = true;
        to(point);
      },
      turn: (angle) => {
        base = rotateAll(base, ids, angle, this.metricOf);
        anchor = turn(anchor, angle, centre);
        box = boundsOfAll(base, this.metricOf)!;
        centre = middle([box[0], box[1]], [box[2], box[3]]);
        to(last);
      },
      drop: () => editor.land(merge),
      click: () => wasSelected && !this.chooseSide(from) && editor.select(...whole),
    };
  }

  private grabTurner(from: Point): void {
    const { editor } = this;
    const ids = editor.selected().map((item) => item.id);
    const base = editor.selected();
    const [x0, y0, x1, y1] = boundsOfAll(base, this.metricOf)!;
    const centre = middle([x0, y0], [x1, y1]);
    const before = editor.tilt();
    const start = sideAngle(centre, from);
    const handle = this.turner()!.at;
    const merge = `turn:${performance.now()}`;
    this.turning.set({ centre, handle });
    this.drag = {
      from,
      moved: false,
      to: (point, event) => {
        const step = event.shiftKey ? 1 : TURN_STEP;
        const tilt = Math.round((before + sideAngle(centre, point) - start) / step) * step;
        const angle = tilt - before;
        this.turning.set({ centre, handle: turn(handle, angle, centre) });
        editor.swap(rotateAll(base, ids, angle, this.metricOf), merge, Infinity);
        editor.spot.set(null);
        this.turnedLast.set(true);
      },
    };
  }

  /** Middle of a side as if it were straight, and which way it curves with a positive curve. */
  private curveWay(item: Outline, side: number): { half: Point; normal: Point; length: number } {
    const points = pointsOf(item);
    const [a, b] = [points[side], points[(side + 1) % points.length]];
    const length = sideLength(a, b) || 1;
    return { half: middle(a, b), normal: [(b[1] - a[1]) / length, (a[0] - b[0]) / length], length };
  }

  /** The curve stops at straight and at half a circle on each side. */
  private grabCurve(from: Point): void {
    const item = this.editor.single();
    const spot = this.editor.spot();
    if (!item || !isOutline(item) || spot?.kind !== 'side') return;
    const { normal, length } = this.curveWay(item, spot.index);
    const before = curveOf(item, spot.index);
    const merge = `curve:${performance.now()}`;
    this.drag = {
      from,
      moved: false,
      to: (point) => {
        const free = before + (point[0] - from[0]) * normal[0] + (point[1] - from[1]) * normal[1];
        const stop = [0, length / 2, -length / 2].find((s) => Math.abs(s - free) < SNAP_PX * this.scale());
        const curve = stop ?? Math.round(free / CURVE_STEP_MM) * CURVE_STEP_MM;
        this.editor.replace([item.id], () => withCurve(item, spot.index, curve), merge, Infinity);
        this.editor.spot.set(spot);
      },
    };
  }

  /** Middle of a side, on its arc if it is curved. */
  private middleOf(item: Item, points: readonly Point[], side: number): Point {
    return alongSide(points[side], points[(side + 1) % points.length], isOutline(item) ? bulgeOf(item, side) : 0, 0.5);
  }

  /** Dragging inward rounds the corner; with Shift, all of them. */
  private grabRound(index: number, from: Point): void {
    const item = this.editor.single();
    if (!item || (item.kind !== 'rect' && item.kind !== 'poly')) return;
    const way = cornerWay(pointsOf(item), index);
    if (!way) return;
    const { shape, size } = item.corners[index];
    const depth = cornerDepth(way.half, shape);
    const merge = `round:${performance.now()}`;
    const choose = () => this.editor.spot.set({ kind: 'corner', index });
    this.drag = {
      from,
      moved: false,
      to: (point, event) => {
        const inwards = (point[0] - from[0]) * way.x + (point[1] - from[1]) * way.y;
        const next = Math.round(((shape === 'square' ? 0 : size) + inwards / depth) / ROUND_STEP_MM) * ROUND_STEP_MM;
        const corners = event.shiftKey ? item.corners.map((_, i) => i) : [index];
        this.editor.replace([item.id], () => withCornerSize(item, corners, next), merge, Infinity);
        choose();
      },
      click: choose,
    };
  }

  /** Inside the shape, next to the corner or its arc. null if there is no room. */
  private roundHandle(item: Rect | Poly, index: number): Point | null {
    const points = pointsOf(item);
    const way = cornerWay(points, index);
    const count = points.length;
    const before = sideLength(points[index], points[(index + count - 1) % count]);
    const after = sideLength(points[index], points[(index + 1) % count]);
    if (!way || isByCurve(item, index) || Math.min(before, after) / this.scale() < SHORTEST_ROUNDED_PX) return null;
    const { shape, size } = item.corners[index];
    const fits = Math.min(size, cornerLimit(points, index, item.corners[index]));
    const reach = (shape === 'square' ? 0 : fits * cornerDepth(way.half, shape)) + ROUND_PX * this.scale();
    return [points[index][0] + way.x * reach, points[index][1] + way.y * reach];
  }

  private isIdle(): boolean {
    return !this.drag && !this.draft();
  }

  private turn(angle: number): void {
    if (this.drag && !this.drag.turn) return;
    if (this.drag) {
      this.drag.moved = true;
      this.drag.turn!(angle);
    } else this.editor.turn(angle);
    this.turnedLast.set(true);
  }

  /** What was copied last, here or in another program. */
  private async pasteLast(at: Point | null): Promise<void> {
    const file = this.editor.copiedSvg();
    const isOutside = await file.then(Boolean, () => true);
    if (!isOutside && this.editor.clip()) this.editor.paste(at);
    else this.importSvg.emit({ at, file });
  }

  /** With the keyboard, or from a dimension, the menu opens next to the chosen item. */
  protected openMenuHere(event?: Event): void {
    event?.preventDefault();
    const chosen = this.chosen();
    const bounds = boundsOfAll(this.editor.selected(), this.metricOf);
    const { width, height } = this.size();
    const at: Point = chosen?.anchor ?? (bounds ? this.toPixels([bounds[2], bounds[1]]) : [width / 2, height / 2]);
    const groups = chosen ? this.spotMenu() : bounds ? this.itemMenu() : this.emptyMenu(null);
    this.menu.set({ label: 'Options', at, groups: groups.filter((group) => group.length) });
  }

  private openMenu(target: Element, at: Point, event: PointerEvent): void {
    const { editor } = this;
    const { left, top } = this.element.getBoundingClientRect();
    const place: Point = [event.clientX - left, event.clientY - top];
    const show = (label: string, groups: MenuEntry[][]) =>
      this.menu.set({ label, at: place, groups: groups.filter((group) => group.length) });
    if (this.draft()) {
      show('Drawing', [this.draftMenu()]);
      return;
    }
    const handle = target.getAttribute('data-handle');
    const id = target.getAttribute('data-item');
    if (editor.tool() !== 'select') editor.tool.set('select');
    const single = editor.single();
    if (handle === 'turn' || (handle && single && !isOutline(single))) editor.spot.set(null);
    else if (handle?.startsWith('m')) this.chooseSide(at);
    else if (handle && handle !== 'curve') editor.spot.set({ kind: 'corner', index: Number(handle.slice(1)) });
    else if (id) this.pointAtItem(id, at);
    else if (!handle) {
      show('Drawing', this.emptyMenu(at));
      return;
    }
    if (editor.spot()) show(this.edit.name(), this.spotMenu());
    else show('Options', this.itemMenu());
  }

  /** Chooses what is under the right click: a corner or a side if it lands on them, even inside a group. Several selected stay so. */
  private pointAtItem(id: string, at: Point): void {
    const { editor } = this;
    const item = editor.items().find((i) => i.id === id)!;
    const isOneOfSeveral = editor.isSelected(id) && editor.selected().length > editor.wholeOf(id).length;
    if (isOutline(item) && !isOneOfSeveral) {
      const points = pointsOf(item);
      const index = points.indexOf(nearest(at, points));
      const isCorner = distance(points[index], at) < 2 * CLOSE_PX * this.scale();
      const side = isCorner ? null : this.sideAt(item, at);
      if (isCorner || side) {
        if (editor.single()?.id !== id && !editor.enter(id)) editor.select(id);
        editor.spot.set(side ?? { kind: 'corner', index });
        return;
      }
    }
    editor.spot.set(null);
    if (!editor.isSelected(id)) editor.select(...editor.wholeOf(id));
  }

  private draftMenu(): MenuEntry[] {
    const { kind, points } = this.draft()!;
    return [
      {
        label: kind === 'poly' ? 'Close shape' : 'Finish',
        hint: 'Enter',
        disabled: points.length < (kind === 'poly' ? 3 : kind === 'line' ? 2 : 1),
        run: () => this.confirm(),
      },
      { label: 'Undo last point', hint: 'Backspace', run: () => this.dropPoint() },
      { label: 'Cancel', hint: 'Esc', run: () => this.cancel() },
    ];
  }

  private spotMenu(): MenuEntry[][] {
    const { edit, editor } = this;
    const { kind, index } = edit.spot();
    const begin = (key: string) => {
      const dimension = this.dimensions().find((d) => d.key === key && d.set);
      // A very short side does not show its dimension.
      if (dimension) this.beginEdit(dimension);
      else this.openCard();
    };
    const more: MenuEntry = { label: 'All its values...', hint: 'Enter', run: () => this.openCard() };
    if (kind === 'side') {
      const side = `${edit.item().id}:${this.sideKey(edit.item(), index)}`;
      return [
        [{ label: 'Add a point here', hint: 'Double-click', run: () => editor.addPointHere() }],
        [
          { label: 'Length...', disabled: edit.isFittedLength(), run: () => begin(side) },
          { label: 'Side angle...', run: () => begin('tilt') },
          { label: 'Curve...', run: () => begin('curve') },
          ...(edit.curve() ? [{ label: 'Make it straight', run: () => edit.setCurve(0) }] : []),
          more,
        ],
        // Fill and order are left to the click inside and the panel: everything together does not fit.
        ...this.itemMenu(true),
      ];
    }
    const corner = edit.corner();
    return [
      corner ? CORNERS.map(([shape, label]) => ({ label, checked: corner.shape === shape, run: () => edit.setShape(shape) })) : [],
      [
        ...(corner ? [{ label: corner.shape === 'cut' ? 'Chamfer size...' : 'Radius...', run: () => begin('size') }] : []),
        ...(edit.angle() === null ? [] : [{ label: 'Corner angle...', run: () => begin('angle') }]),
        more,
      ],
      edit.matches() ? [] : [{ label: 'Same on all corners', run: () => edit.useOnAll() }],
      edit.canRemove()
        ? [{ label: `Delete ${corner ? 'corner' : 'point'}`, hint: 'Del', danger: true, run: () => void editor.removePointHere() }]
        : [],
    ];
  }

  private itemMenu(isShort = false): MenuEntry[][] {
    const { editor } = this;
    const item = editor.single();
    let look: MenuEntry[] = [];
    if (!isShort && item?.kind === 'text') {
      look = [
        { label: 'Edit text', hint: 'Double-click', run: () => this.write(item.id) },
        ...LOOKS.map(([value, label]) => ({ label, checked: item.look === value, run: () => editor.set(item.id, { look: value }) })),
      ];
    } else if (!isShort && item && 'fill' in item) {
      look = FILLS.map(([value, label]) => ({ label, checked: item.fill === value, run: () => editor.set(item.id, { fill: value }) }));
    }
    const order: MenuEntry[] = [
      { label: 'Bring forward', run: () => editor.reorder(1) },
      { label: 'Send backward', run: () => editor.reorder(-1) },
    ];
    return [
      look,
      [
        { label: 'Rotate left', hint: 'Space', run: () => this.turn(90) },
        { label: 'Rotate right', hint: 'Shift+Space', run: () => this.turn(-90) },
        { label: 'Rotation angle...', run: () => this.beginEdit(this.turnMeasure()[0]) },
      ],
      [
        { label: 'Mirror horizontally', hint: 'Shift+H', disabled: !editor.canMirror(), run: () => editor.mirror('x') },
        { label: 'Mirror vertically', hint: 'Shift+V', disabled: !editor.canMirror(), run: () => editor.mirror('y') },
      ],
      [
        ...this.joinMenu(),
        { label: 'Copy', hint: 'Ctrl+C', run: () => editor.copy() },
        { label: 'Duplicate', hint: 'Ctrl+D', run: () => editor.duplicate() },
        ...(editor.canReorder() && !isShort ? order : []),
        { label: `Move to the ${editor.design().back ? 'front' : 'back'}`, hint: 'F', run: () => editor.flip() },
      ],
      [{ label: 'Delete', hint: 'Del', danger: true, run: () => editor.remove() }],
    ];
  }

  private joinMenu(): MenuEntry[] {
    const { editor } = this;
    return [
      ...(editor.canGroup() ? [{ label: 'Group', hint: 'Ctrl+G', run: () => editor.group() }] : []),
      ...(editor.canUngroup() ? [{ label: 'Ungroup', hint: 'Ctrl+Shift+G', run: () => editor.ungroup() }] : []),
      ...(editor.canMerge() ? [{ label: 'Merge into one shape', run: () => this.merge.emit() }] : []),
    ];
  }

  private emptyMenu(at: Point | null): MenuEntry[][] {
    const { editor } = this;
    const add = (tool: ToolName) => () => {
      editor.tool.set(tool);
      if (at) this.draw(at);
    };
    return [
      // A click between thin lines misses them.
      this.joinMenu(),
      [{ label: 'Paste', hint: 'Ctrl+V', run: () => void this.pasteLast(at) }],
      [
        { label: 'Text here', hint: 'T', run: add('text') },
        { label: 'Rectangle from here', hint: 'B', run: add('rect') },
        { label: 'Circle or ellipse from here', hint: 'C', run: add('ellipse') },
        { label: 'Polygon from here', hint: 'P', run: add('poly') },
        { label: 'Line from here', hint: 'L', run: add('line') },
        { label: 'SVG file here...', run: () => this.importSvg.emit({ at }) },
      ],
      [
        { label: `See the ${editor.design().back ? 'front' : 'back'}`, hint: 'F', run: () => editor.view(!editor.design().back) },
        { label: 'Select all', hint: 'Ctrl+A', disabled: !editor.items().length, run: () => editor.selectAll() },
        { label: 'Fit the board', run: () => this.zoom().fit() },
      ],
    ];
  }

  /** The dimensions of the chosen corner or side, next to it. */
  private spotMeasures(): Dimension[] {
    const { edit } = this;
    const item = edit.target();
    if (!item) return [];
    const points = edit.points();
    const { kind, index } = edit.spot();
    const beside = (from: Point, [x, y]: Point, px: number) => {
      const [left, top] = this.toPixels(from);
      return { left: left + x * px, top: top + y * px };
    };
    if (kind === 'side') {
      const [a, b] = edit.ends();
      const length = edit.length() || 1;
      const half = middle(a, b);
      const [x0, y0, x1, y1] = boxOf(points);
      const inner = middle([x0, y0], [x1, y1]);
      const normal: Point = [(a[1] - b[1]) / length, (b[0] - a[0]) / length];
      const isOutwards = normal[0] * (inner[0] - half[0]) + normal[1] * (inner[1] - half[1]) < 0;
      const value = round(edit.tilt());
      const curve = edit.curve();
      const inwards: Point = isOutwards ? [-normal[0], -normal[1]] : normal;
      const largest = (LARGEST_BULGE * length) / 2;
      return [...(edit.length() / this.scale() > SHORTEST_LABELLED_PX ? [{
        key: 'curve',
        name: 'How far the side curves, in mm',
        label: `Curve ${+curve.toFixed(2)}`,
        value: curve,
        min: -largest,
        max: largest,
        ...beside(half, inwards, 54 + 40 * Math.abs(inwards[0])),
        set: (value: number) => edit.setCurve(value),
      }] : []), {
        key: 'tilt',
        name: 'Angle of the side in degrees',
        label: `${+value.toFixed(2)}°`,
        value,
        min: -360,
        max: 360,
        ...beside(half, inwards, 28),
        set: (tilt) => edit.setTilt(tilt),
      }];
    }
    const way = cornerWay(points, index);
    const corner = edit.corner();
    const angle = edit.angle();
    const all: Dimension[] = [];
    if (corner && way) {
      const isCut = corner.shape === 'cut';
      const value = corner.shape === 'square' ? 0 : Math.min(corner.size, edit.limit());
      all.push({
        key: 'size',
        name: isCut ? 'Chamfer in mm' : 'Radius in mm',
        label: `${isCut ? 'C' : 'R'} ${+value.toFixed(2)}`,
        value,
        min: 0,
        max: 1000,
        ...beside(this.roundHandle(item as Rect | Poly, index) ?? points[index], [way.x, way.y], 30),
        set: (size) => edit.setSize(size),
      });
    }
    if (angle !== null) {
      all.push({
        key: 'angle',
        name: 'Corner angle in degrees',
        label: `${+angle.toFixed(2)}°`,
        value: angle,
        min: 1,
        max: item.kind === 'line' ? 180 : 359,
        ...beside(points[index], way ? [-way.x, -way.y] : [0, -1], 32),
        set: (value) => edit.setAngle(value),
      });
    }
    return all;
  }

  /** The letter height, to the right of the text: above or below it would cover the rotate handle. */
  private textMeasure(item: Text): Dimension[] {
    const [, y0, x1, y1] = boundsOf(item, this.metricOf);
    const [left, top] = this.toPixels([x1, (y0 + y1) / 2]);
    return [{
      key: `${item.id}:height`,
      left: left + 32,
      top,
      label: `${+item.size.toFixed(3)}`,
      value: item.size,
      name: 'Text height in mm',
      min: SMALLEST_TEXT_MM,
      max: 1000,
      set: (size) => this.editor.set(item.id, { size }),
    }];
  }

  private turnMeasure(): Dimension[] {
    const turner = this.turner();
    if (!turner) return [];
    const [left, top] = this.toPixels(turner.at);
    const value = this.editor.tilt();
    return [{
      key: 'turn',
      name: 'Rotation in degrees',
      label: `${+value.toFixed(2)}°`,
      value,
      min: -360,
      max: 360,
      left: left + 38,
      top,
      set: (angle) => {
        this.editor.turn(angle - value);
        this.turnedLast.set(true);
      },
    }];
  }

  /** Chooses the side under the pointer, if there is one. */
  private chooseSide(at: Point): boolean {
    const item = this.editor.single();
    const spot = item && isOutline(item) && this.sideAt(item, at);
    if (spot) this.editor.spot.set(spot);
    return !!spot;
  }

  private sideAt(item: Outline, at: Point): Spot | null {
    const points = pointsOf(item);
    const end = (i: number) => points[(i + 1) % points.length];
    const arcs = points.slice(0, item.kind === 'line' ? -1 : undefined).map((p, i) => [p, ...arcInside(p, end(i), bulgeOf(item, i)), end(i)]);
    const away = arcs.map((arc) => distanceToPath(at, arc));
    const index = away.indexOf(Math.min(...away));
    const reach = item.kind === 'line' ? Infinity : SIDE_PX * this.scale();
    if (away[index] > reach) return null;
    const length = sideLength(points[index], end(index));
    const arc = arcs[index];
    const near = arc.indexOf(nearest(at, arc));
    const along = arc.length > 2 ? (length * near) / (arc.length - 1) : Math.sqrt(Math.max(0, distance(points[index], at) ** 2 - away[index] ** 2));
    const step = this.editor.step();
    const snapped = round(Math.round(along / step) * step);
    return { kind: 'side', index, at: snapped > 0 && snapped < length ? snapped : round(length / 2) };
  }

  private grabHandle(handle: string, from: Point): void {
    const item = this.editor.single();
    if (!item) return;
    const index = Number(handle.slice(1));
    const isMiddle = handle.startsWith('m');
    if (item.kind === 'text') {
      this.grabText(item, index, isMiddle, from);
      return;
    }
    if (item.kind === 'ellipse' || item.kind === 'art') {
      this.grabTurned(item, index, isMiddle, from);
      return;
    }
    const merge = `drag:${performance.now()}`;
    const points = pointsOf(item);
    const edit = (change: (point: Point) => Item) => (point: Point) => {
      const own = item.kind === 'rect' ? [] : points.filter((_, i) => isMiddle || i !== index);
      const found = this.snap(point, [item.id], own);
      this.guides.set(found);
      this.editor.replace([item.id], () => change(found.point), merge, Infinity);
    };
    const click = () => {
      const spot = this.editor.spot();
      if (isMiddle) this.chooseSide(this.middleOf(item, points, index));
      else this.editor.spot.set(spot?.kind === 'corner' && spot.index === index ? null : { kind: 'corner', index });
    };
    let change: (point: Point) => Item;
    if (item.kind === 'rect') {
      const opposite = points[(index + 2) % 4];
      change = (point) => {
        const next = spanning(opposite, isMiddle ? slideSide(points, index, point) : point);
        return this.resized(item, next);
      };
    } else if (isMiddle) {
      change = (point) => {
        this.editor.spot.set(null);
        return insertPoint(item, index, point);
      };
    } else {
      change = (point) => ({ ...item, points: points.map((p, i) => (i === index ? point : p)) });
    }
    this.drag = { from, moved: false, to: edit(change), click };
  }

  /** Changes the height in steps of 0.1 mm; with Shift, 0.01. */
  private grabText(item: Text, index: number, isMiddle: boolean, from: Point): void {
    const metric = this.metricOf(item);
    const box = textBox(item, metric);
    const grip = isMiddle ? middle(box[index], box[(index + 1) % 4]) : box[index];
    const merge = `resize:${performance.now()}`;
    this.drag = {
      from,
      moved: false,
      to: (point, event) => {
        const to: Point = [grip[0] + point[0] - from[0], grip[1] + point[1] - from[1]];
        const { size, x, y } = resizeText(item, metric, index, isMiddle, to, event.shiftKey ? TEXT_STEP_MM / 10 : TEXT_STEP_MM);
        this.editor.set(item.id, { size, x, y }, merge, Infinity);
      },
    };
  }

  /**
   * The opposite corner or side stays in place, also when it is turned. With Shift an ellipse becomes a circle,
   * and an imported drawing stops keeping its proportions.
   */
  private grabTurned(item: Ellipse | Art, index: number, isMiddle: boolean, from: Point): void {
    const points = pointsOf(item);
    const angle = item.turned ?? 0;
    const opposite = points[(index + 2) % 4];
    const level = points.map((p) => turn(p, -angle, opposite));
    const merge = `drag:${performance.now()}`;
    this.drag = {
      from,
      moved: false,
      to: (point, event) => {
        const found = this.snap(point, [item.id]);
        this.guides.set(found);
        const to = turn(found.point, -angle, opposite);
        const isEven = event.shiftKey === (item.kind === 'ellipse');
        const ratio = item.kind === 'art' ? item.height / item.width : 1;
        const next = spanning(opposite, isMiddle ? slideSide(level, index, to) : isEven ? evened(opposite, to, ratio) : to);
        const [x, y] = turn([next.x, next.y], angle, opposite);
        this.editor.replace([item.id], () => this.resized(item, { x, y, width: next.width, height: next.height }), merge, Infinity);
      },
    };
  }

  /** A shape that follows a text only changes in the other direction. */
  private resized<T extends Boxed>(item: T, { x, y, width, height }: { x: number; y: number; width: number; height: number }): T {
    const fitted = this.editor.fittedSide(item);
    const sizes = { width: Math.max(SMALLEST_MM, width), height: Math.max(SMALLEST_MM, height) };
    if (fitted === null) return { ...item, x, y, ...sizes };
    if (item.kind === 'ellipse') return { ...item, ...(fitted ? { width: sizes.width } : { height: sizes.height }) };
    return fitted ? { ...item, x, width: sizes.width } : { ...item, y, height: sizes.height };
  }

  private setSide(item: Shape, side: number, value: number): void {
    if (item.kind === 'art') this.editor.replace([item.id], () => resizeArt(item, side % 2 ? 1 : 0, value));
    else if (isBoxed(item)) this.editor.set(item.id, side % 2 ? { height: value } : { width: value });
    else this.editor.set(item.id, { points: withSide(item.points, side, value) });
  }

  /** Side dimensions, outside the shape. */
  private measures(item: Shape, setter: (side: number) => Dimension['set']): Dimension[] {
    const points = pointsOf(item);
    const mm = this.scale();
    const centre = points.reduce<Point>((sum, p) => [sum[0] + p[0] / points.length, sum[1] + p[1] / points.length], [0, 0]);
    const count = isBoxed(item) ? 2 : item.kind === 'line' ? points.length - 1 : points.length;
    return Array.from({ length: count }, (_, side) => side).flatMap((side): Dimension[] => {
      const [a, b] = [points[side], points[(side + 1) % points.length]];
      const length = sideLength(a, b);
      if (length / mm < SHORTEST_LABELLED_PX && !isBoxed(item)) return [];
      const [mx, my] = this.middleOf(item, points, side);
      let normal: Point = length ? [(b[1] - a[1]) / length, (a[0] - b[0]) / length] : [0, -1];
      if (normal[0] * (mx - centre[0]) + normal[1] * (my - centre[1]) < 0) normal = [-normal[0], -normal[1]];
      const away = [18 + 14 * Math.abs(normal[0]), 18];
      const isFitted = isBoxed(item) && side === this.editor.fittedSide(item);
      const [left, top] = this.toPixels([mx, my]);
      return [{
        key: `${item.id}:${side}`,
        left: left + normal[0] * away[0],
        top: top + normal[1] * away[1],
        label: `${+length.toFixed(3)}`,
        value: round(length),
        name: 'Length in mm',
        min: SMALLEST_MM,
        max: 1000,
        set: isFitted ? null : setter(side),
      }];
    });
  }

  /** A box only shows its width and height. */
  private sideKey(item: Item, side: number): number {
    return isBoxed(item) ? side % 2 : side;
  }

  private focusDrawing(): void {
    this.element.querySelector('svg')!.focus({ preventScroll: true });
  }

  private toPixels([px, py]: Point): Point {
    const [ox, oy] = this.editor.design().origin;
    const { x, y } = this.visible();
    return [(px + ox - x) / this.scale(), (py + oy - y) / this.scale()];
  }

  private shapeOf(item: Item): string {
    return toPath(this.pathOf(item), item.kind !== 'line');
  }

  private pathOf(item: Item): readonly Point[] {
    if (item.kind === 'text') return textBox(item, this.metricOf(item));
    const path = this.paths.get(item) ?? pathOf(item);
    this.paths.set(item, path);
    return path;
  }

  /** The centers of the drawings that are not selected. */
  private centresOfOthers(): Point[] {
    if (!this.editor.aligns()) return [];
    return this.onThisSide().filter(({ key }) => !this.editor.selectedKeys().has(key)).map(({ items }) => {
      const [x0, y0, x1, y1] = boundsOfAll(resolve(items, this.metricOf), this.metricOf)!;
      return [round((x0 + x1) / 2), round((y0 + y1) / 2)];
    });
  }

  /** What the center of the dragged item lines up with. */
  private targetsNear([x0, y0, x1, y1]: Box): Point[] {
    if (!this.editor.aligns()) return [];
    const nearby = this.components().filter(
      ({ box: [a, b, c, d] }) => Math.max(a - x1, x0 - c, b - y1, y0 - d) <= NEARBY_MM,
    );
    const centres = nearby.map(({ box: [a, b, c, d] }): Point => [round((a + c) / 2), round((b + d) / 2)]);
    return [...centres, ...nearby.flatMap((part) => part.pads)];
  }

  private at(event: MouseEvent): Point {
    const [x, y] = toDrawing(event);
    const [ox, oy] = this.editor.design().origin;
    return [x - ox, y - oy];
  }

  private snap(at: Point, moving: readonly string[] = [], own: readonly Point[] = []): Snap {
    const pads = this.pads();
    const others = this.editor.items().filter((item) => !moving.includes(item.id)).flatMap(anchorsOf);
    const drawn = this.draft()?.points ?? [];
    return snap(at, this.editor.step(), [...pads.own, ...others, ...own, ...drawn], pads.all, SNAP_PX * this.scale());
  }
}

/** Opposite corner that keeps the rectangle the same, except for the side being dragged. */
function slideSide(points: readonly Point[], side: number, to: Point): Point {
  const corner = points[side];
  return side % 2 ? [to[0], corner[1]] : [corner[0], to[1]];
}

/** Corner that gives the box those proportions, height over width, as large as the farthest side. */
function evened([x, y]: Point, to: Point, ratio = 1): Point {
  const width = Math.max(Math.abs(to[0] - x), Math.abs(to[1] - y) / ratio);
  const height = width * ratio;
  return [round(x + (to[0] < x ? -width : width)), round(y + (to[1] < y ? -height : height))];
}

function anchorsOf(item: Item): Point[] {
  if (item.kind === 'ellipse' || item.kind === 'art') {
    const points = pointsOf(item);
    return [[item.x, item.y], ...points.map((p, i) => middle(p, points[(i + 1) % 4]))];
  }
  return item.kind === 'rect' ? [[item.x, item.y], ...pointsOf(item)] : pointsOf(item);
}

function nearest(to: Point, points: readonly Point[]): Point {
  return points.reduce((best, p) => (distance(p, to) < distance(best, to) ? p : best));
}
