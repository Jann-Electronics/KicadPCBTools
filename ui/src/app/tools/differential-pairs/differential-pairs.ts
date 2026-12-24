import { Component, computed, DestroyRef, effect, ElementRef, inject, signal, untracked } from '@angular/core';

import { Bridge, messageOf } from '../../core/bridge';
import { distance, distanceToPath, Point, toPath } from '../../core/geometry';
import { Job } from '../../core/job';
import { boardLoader } from '../../core/loader';
import { pollWhileVisible } from '../../core/poll';
import { Refill } from '../../core/refill';
import { toDrawing, ZoomView } from '../../core/zoom-view';
import { BOARD_STYLES, BoardCopper, BoardDrawing, Side } from '../../shared/board-copper';
import { ContextMenu, MenuEntry } from '../../shared/context-menu';
import { Glyph } from '../../shared/glyph';
import { RefillChoice } from '../../shared/refill-choice';
import { JobStatus } from '../../shared/job-status';
import { NumberField } from '../../shared/number-field';
import { Option, Segmented } from '../../shared/segmented';
import { Split } from '../../shared/split';
import { ToolPage } from '../../shared/tool-page';
import { ZoomControls } from '../../shared/zoom-controls';
import { Checker } from './checker';
import { placeAt } from './draw';
import { Drawn, keyOf, Target } from './frame';
import { Obstacle } from './grip';
import { lengthOf, minus } from './lines';
import { BoardPair, isOnRoute, linkAt, nameOf, orderOf } from './pairs';
import { allLinksOf, Row, rowsOf } from './rows';
import { BoardSection, TAKEN } from './sections';
import { Held, Sketch, State } from './sketch';
import { Changes, describe, detailOf, lengthsOf, Result, smallOf, textOf, Way } from './texts';
import { layersOf, measuresOf, Sizes, Trace } from './trace';

interface Pair {
  width: number;
  layer: number;
  layers: { id: number; name: string }[];
  problem: string;
}

interface Preview {
  pair: Pair | null;
  ways: Way[];
  /** Why there is no pair. */
  hint: string;
  problem: string;
  /** The closest the pair gets, without a way. */
  at: Point | null;
  /** The ends selected in KiCad. */
  picked: string[] | null;
  /** The routed pair selected in KiCad. */
  section: string;
  /** The points of the route, moved to where the pair fits. */
  through: Point[];
}

interface Board {
  drawing: BoardDrawing;
  zones: boolean;
  /** The net of the ground vias, if there is one. */
  ground: string;
  layers: { id: number; name: string }[];
  pairs: BoardPair[];
  sections: BoardSection[];
}

/** What is dragged: a corner or vias of a trace, the trace itself, or a point of a suggested route. */
interface Drag {
  kind: 'stop' | 'body' | 'piece' | 'point';
  id: number;
  leg: number;
  index: number;
  /** The routed pair it belongs to. */
  section?: string;
  from: Point;
  /** The same on the board. */
  at: Point;
  /** The corner under the pointer: a click chooses it, and a drag moves the whole piece. */
  corner?: number;
  /** The straight piece that moves. */
  held?: Held;
  /** From the pointer to the middle of the vias, if they were taken by one of them. */
  aside?: Point;
  moved: boolean;
}

type Size = 'width' | 'gap' | 'via' | 'drill';

const ID = 'differential-pairs';
const NOTHING: Preview = { pair: null, ways: [], hint: '', problem: '', at: null, through: [], picked: null, section: '' };
const SIDES: Record<number, Side | undefined> = { 3: 'front', 34: 'back' };
const NAMES: Record<Way['id'], string> = { even: 'Even lengths', beside: 'Side by side', apart: 'Separate tracks' };
const PAUSE_MS = 150;
const SAVE_MS = 600;
const SAVE_AGAIN_MS = 5000;
/** Different from any draft. */
const NOT_SAVED = 'not saved';
/** How close the pointer has to be, and how much it has to move to drag. */
const REACH_PX = 9;
const DRAG_PX = 4;
/** The size of a corner, in marks. */
const HANDLE = 0.6;
/** How much wider than the vias their mark is. */
const VIA_MARK = 1.35;
const KEY_STEP_MM = 0.1;
const KEYS: Record<string, Point> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const FRAME_MARGIN_MM = 2;
/** With more layers they go in a list. */
const MAX_BUTTONS = 6;
// A board that takes longer is read again only with the button: while it reads, KiCad does nothing else.
const SLOW_READ_MS = 1500;
let nextId = 0;

@Component({
  selector: 'app-differential-pairs',
  imports: [BoardCopper, ContextMenu, Glyph, JobStatus, NumberField, RefillChoice, Segmented, Split, ToolPage, ZoomControls],
  templateUrl: './differential-pairs.html',
  host: { '(document:keydown)': 'pressKey($event)' },
  styles: [BOARD_STYLES, `
    .ways, .list { display: grid; gap: 6px; margin: 0; padding: 0; border: 0; list-style: none; }
    .way { position: relative; display: grid; gap: 2px; padding: 8px 10px; border: 1px solid var(--line-strong); border-radius: var(--radius); cursor: pointer; }
    .way:hover { background: var(--accent-soft); }
    .way.on { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
    .way:has(:focus-visible) { outline: 2px solid var(--accent); outline-offset: 2px; }
    .way input { position: absolute; inset: 0; margin: 0; opacity: 0; cursor: pointer; }
    h3 { margin: 4px 0 0; font-size: 14px; font-weight: 600; }
    .nets { overflow-wrap: anywhere; }
    .sizes { display: grid; grid-template-columns: auto 1fr 1fr; align-items: center; gap: 6px 10px; }
    .sizes .hint { margin-bottom: -4px; }
    .warn { color: var(--warn); }
    .item { display: flex; justify-content: space-between; gap: 10px; width: 100%; padding: 8px 10px; border: 1px solid var(--line-strong); border-radius: var(--radius); background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
    .item:is(:hover, .on) { background: var(--accent-soft); }
    .item.chosen { border-color: var(--accent); }
    .item:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .state { flex: none; color: var(--muted); font-size: 13px; }
    .state.done { color: var(--accent); }
    .preview { display: grid; grid-template-rows: minmax(0, 1fr) auto; min-width: 0; min-height: 0; overflow: hidden; background: var(--kc-bg); }
    .stage { position: relative; min-height: 0; overflow: hidden; }
    .canvas { position: absolute; inset: 0; touch-action: none; cursor: grab; }
    .canvas.over { cursor: move; }
    .canvas:active { cursor: grabbing; }
    .drawing .canvas { cursor: crosshair; }
    .n { stroke: #ff9ec7; }
    .p { stroke: #6dffe0; }
    .g { stroke: #b9c4d1; }
    .trace.other { opacity: 0.6; }
    .trace.away { opacity: 0.4; }
    .hole { stroke: var(--kc-bg); }
    .routed { opacity: 0.75; }
    .routed.over { opacity: 1; }
    .link { fill: none; stroke: #ffe08a; stroke-width: 1.5px; stroke-dasharray: 5 4; vector-effect: non-scaling-stroke; }
    .link.on { stroke: #fff; stroke-width: 3px; }
    .piece { opacity: 0.35; }
    .split { stroke: #001023; stroke-width: 3px; vector-effect: non-scaling-stroke; }
    .handle { fill: #fff; stroke: #001023; stroke-width: 1.5px; vector-effect: non-scaling-stroke; cursor: move; }
    .handle.on { fill: #ffe08a; }
    .handle.via { fill: none; stroke: #fff; stroke-width: 2px; }
    .handle.via.on { stroke: #ffe08a; stroke-width: 3px; }
    .handle:focus-visible { outline: none; stroke: var(--accent); stroke-width: 4px; }
    .clash { fill: none; stroke: #ff3b3b; stroke-linecap: round; stroke-linejoin: round; }
    .clash.spot { stroke-width: 3px; vector-effect: non-scaling-stroke; }
    .target { fill: none; stroke: #ffe08a; stroke-width: 2px; vector-effect: non-scaling-stroke; }
    .target.on { stroke: #fff; stroke-width: 4px; }
    .target.away { stroke-dasharray: 3 3; opacity: 0.7; }
    .end, .stuck { fill: none; stroke: #fff; stroke-width: 1.5px; vector-effect: non-scaling-stroke; }
    .stuck { stroke: #ff6b6b; stroke-width: 3px; }
    .bar { position: absolute; top: 12px; left: 12px; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; max-width: calc(100% - 170px); }
    .bar .btn { border-color: #52677f; background: #0c2036; color: #e3ebf5; }
    .bar .btn:hover:not(:disabled) { background: #1b3552; }
    .bar .icon { width: 32px; padding: 0; }
    /* Three lines, always: what comes and goes there would move the drawing under the pointer. */
    app-job-status { height: 66px; overflow-y: auto; }
    /* Always as tall, so that the drawing does not move while it is made. */
    .guide { min-height: 74px; padding: 8px 14px; background: var(--surface); border-top: 1px solid var(--line); }
    kbd { padding: 1px 5px; border: 1px solid var(--line-strong); border-radius: 4px; font: inherit; font-size: 12px; }
    .canvas-note { position: absolute; bottom: 10px; left: 14px; display: flex; align-items: center; gap: 6px; pointer-events: none; }
    .key { width: 16px; height: 5px; border-radius: 3px; background: #ff9ec7; }
    .key.positive { margin-left: 8px; background: #6dffe0; }
    .updating { margin-left: 8px; color: #e3ebf5; }
  `],
})
export class DifferentialPairs {
  private readonly bridge = inject(Bridge);
  private readonly element: HTMLElement = inject(ElementRef).nativeElement;
  protected readonly job = new Job(this.bridge);
  protected readonly zoom = new ZoomView();
  protected readonly sketch = new Sketch();
  protected readonly board = signal<Board | null>(null);
  protected readonly preview = signal<Preview>(NOTHING);
  protected readonly updating = signal(false);
  protected readonly refill = inject(Refill);
  protected readonly checker = new Checker(this.bridge, ID, this.sketch, {
    ground: () => this.board()?.ground ?? '', isRead: () => !!this.board(), isValid: () => this.isValid(), isWaiting: () => this.clicks > 0, settle: () => this.settle(),
  });
  /** What a key could not do. */
  private readonly note = signal('');
  /** Why what is drawn is not saved in the project. */
  protected readonly unsaved = signal('');
  private saveAgain = 0;

  /** Of the trace that is drawn or selected. */
  protected readonly current = computed(() => (this.ends() ? null : this.sketch.selected()));
  /** A routed pair keeps its own when it is changed. */
  private readonly currentKey = computed(() => this.current()?.trace.replaces ?? this.current()?.trace.id);
  /** The routed pair that is selected. */
  protected readonly section = computed(() => (this.ends() ? null : this.sketch.section()));
  protected readonly isGone = computed(() => this.sketch.gone().includes(this.section()?.id ?? ''));
  protected readonly isDrawing = computed(() => !this.ends() && !!this.sketch.drawing());
  /** The corner or vias chosen in the selected trace. */
  protected readonly stop = signal<number | null>(null);
  protected readonly hovered = signal('');
  /** The straight piece or the vias that a drag would move, in N and P. */
  private readonly piece = signal<{ lines: [Point[], Point[]]; width: number; state: State; section: BoardSection | null } | null>(null);
  protected readonly pieceLines = computed(() => {
    const piece = this.piece();
    // What it was part of can change without the pointer moving.
    const isThere = piece && !this.ends() && !this.isDrawing() && piece.state === this.sketch.state() && piece.section === this.section();
    return isThere ? piece.lines.map((line) => ({ d: toPath(line), width: piece.width })) : [];
  });
  /** The link chosen in the list. */
  protected readonly focused = signal('');

  /** The ends of the route that is suggested, by the keys of their places; null while drawing by hand. */
  protected readonly ends = signal<[string, string] | null>(null);
  private readonly suggestedLayer = signal<number | null>(null);
  /** The one of the route: the first that both ends have, unless another one was chosen. */
  private readonly wayLayer = computed(() => {
    const [first, second] = (this.ends() ?? []).map((key) => this.sketch.places().get(key)?.layers ?? []);
    const common = first?.filter((layer) => second?.includes(layer)) ?? [];
    return common.find((layer) => layer === this.suggestedLayer()) ?? common.at(0) ?? null;
  });
  private readonly picked = signal<Way['id'] | ''>('');
  /** Points the route goes through. */
  protected readonly through = signal<Point[]>([]);

  protected readonly pair = computed(() => (this.ends() ? this.sketch.places().get(this.ends()![0])?.pair : this.current()?.pair) ?? null);
  protected readonly nets = computed(() => this.pair()?.nets ?? this.section()?.nets ?? null);
  protected readonly title = computed(() => nameOf(this.nets() ?? ['', '']));
  private readonly sizes = computed<Sizes>(() => this.current()?.trace.base ?? this.sketch.state().sizes[this.pair()?.nets.join() ?? ''] ?? { layers: {} });
  protected readonly measures = computed(() => this.current()?.measures ?? (this.pair() ? measuresOf(this.pair()!.rules, this.sizes()) : null));
  protected readonly classes = computed(() => {
    const names = this.pair()?.rules.net_classes ?? [];
    return `the net class${names.length > 1 ? 'es' : ''} ${names.join(', ')}`;
  });
  /** One block of sizes for each layer in use. */
  protected readonly sizedLayers = computed(() => {
    const layers = this.ends() ? [this.wayLayer() ?? 3] : this.current() ? layersOf(this.current()!.trace) : [];
    return layers.map((id) => ({ id, name: this.nameOfLayer(id), width: this.measures()!.width(id), gap: this.measures()!.gap(id) }));
  });
  protected readonly hasVias = computed(() => !!this.current()?.shape.vias.length);
  protected readonly isTyped = computed(() => {
    const { layers, via, drill } = this.sizes();
    const { trace, pair } = this.current() ?? {};
    if (trace?.base) {
      const isOther = (value: number, usual: number) => Math.abs(value - usual) > 1e-6;
      return this.sizedLayers().some(({ width, gap }) => isOther(width, pair!.rules.width) || isOther(gap, pair!.rules.gap))
        || (this.hasVias() && (isOther(this.measures()!.via, pair!.rules.via) || isOther(this.measures()!.drill, pair!.rules.drill)));
    }
    return via !== undefined || drill !== undefined || this.sizedLayers().some(({ id }) => layers[id] && Object.keys(layers[id]).length);
  });
  protected readonly wantsGround = computed(() => !!this.sizes().ground);
  protected readonly tooSmall = computed(() => this.sketch.drawn().map(smallOf).find(Boolean) ?? '');
  protected readonly isValid = computed(() => [
    ...[...Object.values(this.sketch.state().sizes), ...this.sketch.state().traces.flatMap(({ base }) => base ?? [])].flatMap(({ layers, via, drill }) => [via, drill, ...Object.values(layers).flatMap(({ width, gap }) => [width, gap])]),
  ].every((value) => value === undefined || Number.isFinite(value)));
  protected readonly busy = computed(() => this.job.state().kind === 'running');

  protected readonly traces = computed(() => {
    const [current, layer] = [this.current(), this.sketch.viaTo() ?? this.sketch.layer()];
    return this.sketch.drawn().map((drawn) => {
      const isCurrent = drawn === current;
      const { trace, shape, paths, measures, seen } = drawn;
      return {
        id: trace.id,
        isCurrent,
        legs: shape.legs.flatMap((leg, i) => (paths[i] ? [{ width: leg.width, away: isCurrent && layer !== null && leg.layer !== layer, n: toPath(paths[i]![0]), p: toPath(paths[i]![1]) }] : [])),
        vias: shape.vias.map(({ points }) => points.map(disc)),
        grounds: (seen?.grounds ?? []).map(disc),
        via: measures.via,
        drill: measures.drill,
        clashes: (seen?.clashes ?? []).flatMap(({ parts }) => parts.map((part) => toPath(part))),
        spots: [...new Map((seen?.clashes ?? []).flatMap(({ spots }) => spots).map((spot) => [spot.join(), spot])).values()],
        width: Math.max(...shape.legs.map((leg) => leg.width)) * 1.6,
      };
    });
  });
  /** The routed pairs, as they are in KiCad. Those that will be deleted are only in the list. */
  protected readonly routed = computed(() => {
    const [current, layer] = [this.section(), this.sketch.layer()];
    return this.sketch.routed().filter(({ isGone }) => !isGone).map(({ section }) => {
      const isCurrent = section === current;
      const lines = new Map<string, { net: number; layer: number; width: number; d: string }>();
      for (const { net, layer, width, path } of section.tracks) {
        const key = `${net} ${layer} ${width}`;
        const line = lines.get(key) ?? { net, layer, width, d: '' };
        lines.set(key, { ...line, d: line.d + toPath(path) });
      }
      return {
        id: section.id, isCurrent, isOther: !isCurrent && !!(current || this.current()),
        lines: [...lines.values()].map((line) => ({ ...line, away: isCurrent && layer !== null && line.layer !== layer })),
        vias: section.vias.map(({ net, at, diameter, drill }) => ({ net, diameter, drill, d: disc(at) })),
      };
    });
  });
  protected readonly stops = computed(() => {
    const drawn = this.current();
    if (!drawn || this.ends()) return [];
    if (drawn.trace.id === TAKEN) return drawn.trace.stops;
    return this.sketch.state().traces.find(({ id }) => id === drawn.trace.id)?.stops ?? [];
  });
  protected readonly marks = computed(() => this.stops().map(({ at, layer }, i) => ({ at, isVia: layer !== undefined, isOn: i === this.stop() })).filter((_, i) => this.isMark(i)));
  private readonly clashes = computed(() => {
    const [current, all] = [this.current(), this.sketch.drawn()];
    const names = [...(current ? [current] : []), ...all.filter((one) => one !== current)].flatMap(({ seen }) => seen?.clashes.map(({ what }) => what) ?? []);
    return [...new Set(names)];
  });
  protected readonly clashText = computed(() => {
    const names = this.clashes();
    return names.length ? `Too close to ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}.` : this.tooSmall();
  });
  protected readonly lengths = computed(() => {
    const [drawn, section] = [this.current(), this.section()];
    if (section) return lengthsOf(this.title(), section.lengths);
    if (!drawn?.paths.some((path) => path)) return '';
    return lengthsOf(this.title(), [0, 1].map((net) => drawn.paths.reduce((sum, paths) => sum + (paths ? lengthOf(paths[net]) : 0), 0)));
  });
  /** What to know before a routed pair is changed or deleted. */
  protected readonly warnings = computed(() => {
    const section = this.section();
    if (!section) return [];
    return [
      this.isGone() ? '' : section.reason ? `${section.reason}, so it can be deleted here but not dragged.` : '',
      ...(this.sketch.taken()?.losses ?? []),
      section.locked ? 'It is locked in KiCad.' : '',
      section.grounds ? `The ${section.grounds > 1 ? `${section.grounds} ground vias` : 'ground via'} beside it will stay where ${section.grounds > 1 ? 'they are' : 'it is'}.` : '',
    ].filter(Boolean);
  });
  protected readonly changes = computed((): Changes => {
    const [ready, deleted] = [this.sketch.ready(), this.sketch.gone().length];
    const changed = ready.filter(({ trace }) => this.sketch.isChange(trace)).length;
    return { added: ready.length - changed, changed, deleted };
  });
  protected readonly total = computed(() => this.sketch.ready().length + this.sketch.gone().length);
  protected readonly summary = computed(() => {
    const [changes, hidden, without] = [this.changes(), this.sketch.hidden(), this.sketch.drawn().reduce((sum, { seen }) => sum + (seen?.without_ground ?? 0), 0)];
    return [
      this.note(),
      changes.changed + changes.deleted ? `${textOf(changes)}, not in KiCad yet.` : changes.added > 1 ? `${changes.added} drawn, not in KiCad yet.` : '',
      this.current()?.seen?.is_far ? 'No short way to those pads from here: this is as close as it gets. Click to go on from there with your own corners.' : '',
      this.current()?.seen?.is_apart || this.current()?.trace.isApart ? 'N and P go on separate tracks. Right-click one of them to bring them together.' : '',
      without ? `${without} ground via${without > 1 ? 's do' : ' does'} not fit and will not be placed.` : '',
      hidden ? `${hidden} drawn before ${hidden > 1 ? 'are' : 'is'} not shown: the pads are gone.` : '',
    ].filter(Boolean).join(' ');
  });
  protected readonly placeLabel = computed(() => {
    const count = this.sketch.ready().length;
    if (this.sketch.removed().length) return this.clashText() ? 'Apply anyway' : 'Apply to KiCad';
    const what = count > 1 ? `Place all ${count}` : 'Place';
    return this.clashText() ? `${what} anyway` : `${what} in KiCad`;
  });

  protected readonly layerOptions = computed<Option<number>[]>(() => this.sketch.choices().map((id) => ({ value: id, label: this.nameOfLayer(id) })));
  protected readonly layerNow = computed(() => this.sketch.viaTo() ?? this.sketch.layer() ?? 0);
  protected readonly maxButtons = MAX_BUTTONS;
  /** What to see best on the board. */
  protected readonly side = computed<Side | null>(() => (this.current() ? (SIDES[this.layerNow()] ?? 'inner') : null));
  protected readonly awayLayer = computed(() => {
    const layers = this.sketch.elsewhere()[0]?.layers;
    return layers && !this.sketch.targets().length ? this.nameOfLayer(layers[0]) : '';
  });
  protected readonly viaLayer = computed(() => (this.sketch.viaTo() === null ? '' : this.nameOfLayer(this.sketch.viaTo()!)));
  /** Radius of the marks, in mm. */
  protected readonly mark = computed(() => Math.max(0.25, (this.measures()?.width(this.layerNow()) ?? 0.15) * 1.5));

  protected readonly allLinks = computed(() => allLinksOf(this.sketch));
  protected readonly rows = computed(() => rowsOf(this.sketch, this.allLinks()));

  protected readonly suggested = computed(() => this.preview().ways.map((way) => ({ ...way, name: NAMES[way.id], detail: detailOf(way), drawn: way.paths.map((path) => toPath(path)) })));
  /** The one that was picked, if this pair has it. If not, the first. */
  protected readonly way = computed(() => this.suggested().find(({ id }) => id === this.picked()) ?? this.suggested().at(0) ?? null);
  protected readonly wayLayers = computed<Option<number>[]>(() => (this.preview().pair?.layers ?? []).map(({ id, name }) => ({ value: id, label: name })));
  protected readonly endPoints = computed(() => (this.ends() ?? []).flatMap((key) => this.sketch.places().get(key)?.points ?? []));
  private readonly drag = signal<Drag | null>(null);
  protected readonly menu = signal<{ at: Point; frame: { width: number; height: number }; groups: MenuEntry[][] } | null>(null);
  protected readonly splits = computed(() => {
    const current = this.current();
    return current && !this.isDrawing() && !this.ends() ? this.sketch.splitLines(current).map((line) => toPath(line)) : [];
  });
  /** Where the route really passes, except while a point is dragged. */
  protected readonly handles = computed(() => {
    const placed = this.preview().through;
    return this.through().map((point, i) => (this.drag()?.index === i || placed.length !== this.through().length || this.updating() ? point : placed[i]));
  });

  private readonly selection = signal<string | null>(null);
  /** The routed pairs that the places on screen do not count. */
  private pairsWithout = '';
  private wanted: 'board' | 'plan' | null = null;
  private previewId = '';
  private isSlow = false;
  /** The selection of KiCad changed, and the next request tells what it is. */
  private asksSelection = false;
  /** The clicks that wait for what they place to be measured. */
  private clicks = 0;
  private lastClick = Promise.resolve();
  /** What waited for the clicks is being done. */
  private isTurn = false;
  /** Null until what was left in the project is read; then, what is there. */
  private savedDraft: string | null = null;

  protected readonly loader = boardLoader(async () => {
    this.job.dismiss();
    this.savedDraft = null;
    this.checker.failure.set('');
    this.unsaved.set('');
    this.board.set(null);
    this.sketch.pairs.set([]);
    this.sketch.sections.set([]);
    this.sketch.reset();
    this.leaveSuggestion();
    this.menu.set(null);
    this.focused.set('');
    this.asksSelection = true;
    this.zoom.fit();
    const saved = await this.bridge.call<State | null>(ID, 'saved').then((draft) => ({ draft }), () => null);
    // If it cannot be read, it is not overwritten either.
    if (saved) {
      if (isState(saved.draft)) this.sketch.reset({ traces: saved.draft.traces, sizes: saved.draft.sizes, gone: saved.draft.gone ?? [], splits: saved.draft.splits ?? [] });
      this.savedDraft = this.draft();
    }
    this.refresh('board');
  });

  constructor() {
    const onFocus = () => this.refreshAfterEdit();
    window.addEventListener('focus', onFocus);
    this.element.addEventListener('click', (event) => this.holdButton(event), true);
    inject(DestroyRef).onDestroy(() => {
      window.removeEventListener('focus', onFocus);
      window.clearTimeout(this.saveAgain);
    });
    pollWhileVisible(
      async () => {
        if (this.busy()) return;
        this.selection.set((await this.bridge.call<string[]>(ID, 'selection')).join());
      },
      () => this.refreshAfterEdit(),
    );
    effect(() => {
      const selection = this.selection();
      if (selection === null) return;
      untracked(() => {
        // It does not take the view away from what is being drawn.
        if (!selection || this.sketch.drawing() || this.ends()) return;
        this.asksSelection = true;
        this.refresh('plan');
      });
    });
    effect(() => {
      if (this.loader.ready()) untracked(() => this.refresh('board'));
    });
    effect((onCleanup) => {
      this.sizes();
      this.suggestedLayer();
      this.through();
      if (!this.ends()) return;
      const timer = setTimeout(() => this.refresh('plan'), PAUSE_MS);
      onCleanup(() => clearTimeout(timer));
    });
    effect(() => {
      this.sketch.drawn();
      this.sketch.taken();
      this.sketch.over();
      untracked(() => void this.checker.check());
    });
    effect(() => {
      this.sketch.removed();
      untracked(() => void this.readPairs());
    });
    effect((onCleanup) => {
      const draft = this.draft();
      const timer = setTimeout(() => void this.save(draft), SAVE_MS);
      onCleanup(() => clearTimeout(timer));
    });
    // The chosen corner is of the trace that was selected.
    effect(() => {
      this.currentKey();
      untracked(() => this.stop.set(null));
    });
  }

  protected nameOfLayer(id: number): string {
    return this.board()?.layers.find((layer) => layer.id === id)?.name ?? '';
  }

  protected type(what: Size, value: number, layer = 0): void {
    const measures = this.measures();
    if (!measures) return;
    const now = what === 'via' || what === 'drill' ? measures[what] : measures[what](layer);
    if (value === now) return;
    this.sketch.size(this.pair()!.nets, (sizes) => (what === 'via' || what === 'drill'
      ? { ...sizes, [what]: value }
      : { ...sizes, layers: { ...sizes.layers, [layer]: { ...sizes.layers[layer], [what]: value } } }));
  }

  protected useClass(): void {
    if (this.current()?.trace.base) {
      const { width, gap, via, drill } = this.pair()!.rules;
      const layers = Object.fromEntries(this.sizedLayers().map(({ id }) => [id, { width, gap }]));
      return this.sketch.size(this.pair()!.nets, ({ ground }) => ({ layers, via, drill, ground }));
    }
    this.sketch.size(this.pair()!.nets, ({ ground }) => ({ layers: {}, ground }));
  }

  protected setGround(ground: boolean): void {
    this.sketch.size(this.pair()!.nets, (sizes) => ({ ...sizes, ground }));
  }

  protected chooseLayer(layer: number): void {
    this.job.dismiss();
    this.afterClicks(() => this.sketch.useLayer(layer));
  }

  /** From the list: goes to it, and to what is drawn or routed there. */
  protected goTo({ id, points, link, section, trace: own }: Row): void {
    this.job.dismiss();
    this.note.set('');
    this.leaveSuggestion();
    if (!this.sketch.drawing()) {
      const there = this.sketch.drawn().find(({ trace }) => trace.id === own || (link?.ends.includes(trace.start) && (!trace.end || link.ends.includes(trace.end))));
      this.sketch.select(there?.trace.id ?? null, there ? '' : section);
    }
    this.focused.set(id);
    this.zoom.go(viewOf(points));
  }

  protected suggest(ends: [string, string]): void {
    this.job.dismiss();
    if (this.sketch.drawing()) this.sketch.finish();
    this.leaveSuggestion();
    this.ends.set(ends);
    this.zoom.go(viewOf(this.endPoints()));
    this.refresh('plan');
  }

  protected leaveSuggestion(): void {
    this.ends.set(null);
    this.through.set([]);
    this.suggestedLayer.set(null);
    this.picked.set('');
    this.preview.set(NOTHING);
  }

  /** The route goes with the rest of what is drawn. */
  protected useRoute(): void {
    const [ends, way, pair] = [this.ends(), this.way(), this.preview().pair];
    if (!ends || !way || !pair) return;
    this.sketch.addRoute(ends[0], ends[1], pair.layer, pair.width, way.paths);
    this.leaveSuggestion();
  }

  protected placesOf(end: number): Target[] {
    const other = this.ends()![1 - end];
    return this.pair()!.places.map(keyOf).filter((key) => key !== other).map((key) => this.sketch.places().get(key)!);
  }

  protected moveEnd(end: number, key: string): void {
    const ends: [string, string] = [...this.ends()!];
    ends[end] = key;
    this.suggest(ends);
  }

  protected useWayLayer(layer: number): void {
    this.suggestedLayer.set(layer);
  }

  protected pressKey(event: KeyboardEvent): void {
    const target = event.target as Element;
    if (!this.element.isConnected || this.busy() || target.matches?.('input:not([type=radio], [type=checkbox]), select, textarea')) return;
    if (this.clicks) this.afterClicks(() => this.act(event));
    else if (!this.act(event)) return;
    event.preventDefault();
  }

  /** What is asked while a click on the board waits is for what that click places. */
  private afterClicks(action: () => unknown): void {
    if (!this.clicks || this.isTurn) return void action();
    this.lastClick = this.lastClick.then(() => {
      this.isTurn = true;
      try {
        action();
      } finally {
        this.isTurn = false;
      }
    });
  }

  private holdButton(event: Event): void {
    const button = (event.target as Element).closest<HTMLElement>('button, label, input');
    if (!button || !this.clicks || this.isTurn) return;
    event.preventDefault();
    event.stopPropagation();
    this.afterClicks(() => button.isConnected && button.click());
  }

  private act(event: KeyboardEvent): boolean {
    const key = event.key.toLowerCase();
    if (this.ends()) {
      if (key !== 'escape') return false;
      this.leaveSuggestion();
    } else if (event.ctrlKey || event.metaKey) {
      if (key === 'z') this.step(event.shiftKey ? 'redo' : 'undo');
      else if (key === 'y') this.step('redo');
      else return false;
    } else if (!this.pressPlain(key, event.key)) return false;
    this.job.dismiss();
    return true;
  }

  protected step(way: 'undo' | 'redo'): void {
    this.note.set('');
    this.sketch[way]();
  }

  private pressPlain(key: string, name: string): boolean {
    this.note.set('');
    const [sketch, stop, layer] = [this.sketch, this.stop(), this.board()?.layers[+key - 1]];
    const [id, section] = [sketch.selected()?.trace.id, this.section()];
    if (id === undefined && section) {
      if (key === 'escape') sketch.select(null);
      else if (key === 'delete') sketch.setGone(section.id, true);
      else return false;
      return true;
    }
    if (id === undefined) return false;
    if (key === 'escape') sketch.cancel();
    else if (key === '/') sketch.nextStyle();
    else if (key === 'backspace') sketch.back();
    else if (key === 'delete') this.deletePart(id, stop);
    else if (!sketch.drawing()) {
      const step = KEYS[name];
      if (!step || stop === null) return false;
      const [x, y] = this.stops()[stop].at;
      sketch.moveStop(id, stop, [x + step[0] * KEY_STEP_MM, y + step[1] * KEY_STEP_MM]);
    } else if (key === 'enter') sketch.finish();
    else if (key === 'v') sketch.toggleVia();
    else if (layer) sketch.useLayer(layer.id);
    else return false;
    return true;
  }

  /** The chosen corner or vias; without one, the whole trace. */
  protected deletePart(id: number, stop: number | null): void {
    if (stop === null || this.sketch.drawing()) return this.sketch.remove(id);
    if (!this.sketch.dropStop(id, stop)) this.note.set('The pads at the end are on another layer, so the pair needs those vias.');
    this.stop.set(null);
  }

  protected press(event: PointerEvent): void {
    if (event.button || this.sketch.drawing()) return this.zoom.startPan(event);
    const at = toDrawing(event);
    const reach = reachOf(event);
    const drag = this.ends() ? this.pointUnder(at, reach) : this.partUnder(at, reach);
    if (!drag) return this.zoom.startPan(event);
    (event.currentTarget as SVGSVGElement).setPointerCapture(event.pointerId);
    this.drag.set({ ...drag, from: [event.clientX, event.clientY], at, moved: false });
  }

  /** The point of the suggested route there, or a new one. */
  private pointUnder(at: Point, reach: number): Omit<Drag, 'from' | 'at' | 'moved'> | null {
    const index = nearest(this.handles(), at, Math.max(reach, this.mark()));
    if (index >= 0) return { kind: 'point', id: 0, leg: 0, index };
    const way = this.way();
    if (!way || way.id === 'apart' || !isOnRoute(way.paths, at, reach + this.preview().pair!.width / 2)) return null;
    return { kind: 'body', id: 0, leg: 0, index: orderOf(way.paths[0], this.handles(), at) };
  }

  private partUnder(at: Point, reach: number): Omit<Drag, 'from' | 'at' | 'moved'> | null {
    const current = this.current();
    const index = this.stopUnder(at, reach);
    const stop = current && index >= 0 ? { kind: 'stop' as const, id: current.trace.id, leg: 0, index, aside: asideOf(current, index, at) } : null;
    if (stop && this.isHandle(index)) return stop;
    const corner = stop ? index : undefined;
    const found = this.traceUnder(at, reach);
    if (found) return { kind: 'body', id: found.drawn.trace.id, leg: found.leg, index: -1, corner };
    const section = this.sectionUnder(at, reach);
    return section === null ? stop : { kind: 'body', id: TAKEN, leg: -1, index: -1, section, corner };
  }

  /** What is seen of the stops: also the chosen corner and those of what is being drawn. */
  private isMark(index: number): boolean {
    return this.isDrawing() || index === this.stop() || this.isHandle(index);
  }

  /** Whether a drag is for the stop and not for the track under it: vias, and the last one of a pair left half way. */
  private isHandle(index: number): boolean {
    const stops = this.stops();
    return stops[index].layer !== undefined || (index === stops.length - 1 && !this.current()?.trace.end);
  }

  private stopUnder(at: Point, reach: number): number {
    const current = this.current();
    const via = current ? viaStopAt(current, at) : -1;
    return via >= 0 ? via : nearest(this.stops().map((stop) => stop.at), at, Math.max(reach, this.mark() * HANDLE));
  }

  /** The pads to draw from. Over a track, only inside their marks. */
  private placeUnder(at: Point, reach: number): Target | null {
    const place = placeAt(this.sketch.targets(), at, reach * 1.5);
    const isMarked = place?.points.some((point) => distance(point, at) <= this.mark());
    return isMarked || (!this.traceUnder(at, reach) && this.sectionUnder(at, reach) === null) ? place : null;
  }

  /** What a drag from there would move. */
  private pieceUnder(at: Point, reach: number, isSingle: boolean): [Point[], Point[]] | null {
    const index = this.stopUnder(at, reach);
    if (index >= 0 && this.isHandle(index)) return null;
    const found = this.traceUnder(at, reach);
    if (found && viaStopAt(found.drawn, at) >= 0) return null;
    if (found) return this.sketch.pieceAt(found.drawn, found.leg, at, isSingle);
    const section = this.section();
    const current = this.current();
    if (!section || !current || this.sectionUnder(at, reach) !== section.id) return null;
    return this.sketch.pieceAt(current, this.legOf(section.id, at), at, isSingle);
  }

  /** The vias that a drag from there would move, as lines without length. */
  private viasUnder(at: Point, reach: number): { lines: [Point[], Point[]]; width: number } | null {
    const index = this.stopUnder(at, reach);
    const drawn = index >= 0 ? this.current()! : this.traceUnder(at, reach)?.drawn;
    const via = drawn && viaNumberOf(drawn, index >= 0 ? index : viaStopAt(drawn, at));
    const vias = via === undefined ? undefined : drawn!.shape.vias[via];
    return vias ? { lines: vias.points.map((point) => [point, point]) as [Point[], Point[]], width: drawn!.measures.via * VIA_MARK } : null;
  }

  private sectionUnder(at: Point, reach: number): string | null {
    const isThere = ({ tracks, vias }: BoardSection) => tracks.some(({ path, width }) => distanceToPath(at, path) <= reach / 2 + width / 2)
      || vias.some((via) => distance(at, via.at) <= via.diameter / 2);
    const current = this.section()?.id;
    return this.sketch.routed().filter(({ isGone }) => !isGone).sort((a, b) => +(b.section.id === current) - +(a.section.id === current)).find(({ section }) => isThere(section))?.section.id ?? null;
  }

  /** The leg under the pointer, if the routed pair can be dragged. What would be lost has to be seen first, so that one has to be selected. */
  private legOf(section: string, at: Point): number {
    const wasSelected = this.section()?.id === section;
    if (!wasSelected) this.sketch.select(null, section);
    const taken = this.sketch.taken();
    if (!taken || (taken.losses.length && !wasSelected)) return -1;
    const fars = taken.paths.map((paths) => Math.min(...paths.map((path) => distanceToPath(at, path))));
    return fars.indexOf(Math.min(...fars));
  }

  /** The selected one goes first: others can be under it. */
  private traceUnder(at: Point, reach: number): { drawn: Drawn; leg: number } | null {
    const current = this.current();
    for (const drawn of [...this.sketch.drawn()].sort((a, b) => +(b === current) - +(a === current))) {
      const leg = drawn.paths.findIndex((paths, i) => paths?.some((path) => distanceToPath(at, path) <= reach / 2 + drawn.shape.legs[i].width / 2));
      if (leg >= 0) return { drawn, leg };
      const via = viaUnder(drawn, at);
      if (via >= 0) return { drawn, leg: via };
    }
    return null;
  }

  protected move(event: PointerEvent): void {
    const drag = this.drag();
    const at = toDrawing(event);
    if (!drag) {
      this.zoom.pan(event);
      if (this.ends() || this.clicks || this.menu()) return;
      this.sketch.move(at, reachOf(event));
      if (!this.sketch.drawing()) {
        this.sketch.over.set(this.placeUnder(at, reachOf(event)));
        const vias = this.sketch.over() ? null : this.viasUnder(at, reachOf(event));
        this.showPiece(vias?.lines ?? (this.sketch.over() ? null : this.pieceUnder(at, reachOf(event), event.shiftKey)), vias?.width);
        this.hovered.set(this.sketch.over() ? '' : (this.sectionUnder(at, reachOf(event)) ?? linkAt(this.openLinks(), at, reachOf(event))?.keys.join() ?? ''));
      }
      return;
    }
    if (!drag.moved && distance(drag.from, [event.clientX, event.clientY]) < DRAG_PX) return;
    this.job.dismiss();
    if (this.ends()) {
      const points = [...this.handles()];
      points.splice(drag.index, drag.kind === 'body' && !drag.moved ? 0 : 1, at);
      this.through.set(points);
      this.drag.set({ ...drag, moved: true });
      return;
    }
    if (drag.kind === 'body') {
      if (drag.moved) return;
      const leg = drag.section ? this.legOf(drag.section, drag.at) : drag.leg;
      if (leg < 0) return this.drag.set({ ...drag, moved: true });
      const drawn = drag.section ? this.sketch.selected() : this.sketch.drawn().find(({ trace }) => trace.id === drag.id);
      if (!drawn || drawn.trace.fixed) return;
      if (!drag.section) this.sketch.select(drag.id);
      const via = viaStopAt(drawn, drag.at);
      if (via >= 0) return this.moveStop({ ...drag, index: via, aside: asideOf(drawn, via, drag.at) }, at);
      const held = this.sketch.grab(drawn, leg, drag.at, event.shiftKey);
      if (held) return this.movePiece({ ...drag, kind: 'piece', held }, at, event);
      // Where N and P go on their own there is no piece to move, only a corner.
      if (drag.corner !== undefined) return this.moveStop({ ...drag, index: drag.corner }, at);
      const order = orderOf(drawn.paths[leg]![0], this.sketch.cornersOf(drag.id, leg), at);
      const index = this.sketch.addStop(drag.id, leg, order, at);
      this.drag.set({ ...drag, kind: 'stop', id: this.sketch.selectedId()!, index, section: undefined, moved: true });
      return;
    }
    if (drag.kind === 'piece') return this.movePiece(drag, at, event);
    this.moveStop(drag, at);
  }

  private moveStop(drag: Drag, [x, y]: Point): void {
    const [dx, dy] = drag.aside ?? [0, 0];
    this.sketch.moveStop(drag.id, drag.index, [x + dx, y + dy]);
    // A routed pair gets its number with its first change.
    this.drag.set({ ...drag, kind: 'stop', id: this.sketch.selectedId() ?? drag.id, section: undefined, moved: true });
  }

  /** From where it was taken, so that it does not jump. */
  private movePiece(drag: Drag, at: Point, event: PointerEvent): void {
    const found = this.sketch.drag(drag.held!, drag.at, at, reachOf(event));
    this.drag.set({ ...drag, held: found?.held ?? drag.held, moved: true });
    if (!found) return;
    // The corners are others now.
    this.stop.set(null);
    this.showPiece(found.piece);
  }

  private showPiece(lines: [Point[], Point[]] | null, width = this.mark() * 1.2): void {
    this.piece.set(lines && { lines, width, state: this.sketch.state(), section: this.section() });
  }

  protected release(event: PointerEvent): void {
    const drag = this.drag();
    this.drag.set(null);
    const [at, reach] = [toDrawing(event), reachOf(event)];
    if (drag?.moved) return this.settle();
    if (this.ends()) {
      if (drag?.kind === 'point') this.dropPoint(drag.index);
      else if (!drag) this.zoom.endPan(event);
      return;
    }
    if (!drag && !this.zoom.endPan(event)) return;
    if (!drag && event.button) {
      if (event.button === 2 && !this.sketch.drawing() && !this.clicks) this.openMenu(event, at, reach);
      return;
    }
    this.job.dismiss();
    this.note.set('');
    if (this.sketch.drawing()) {
      this.click(at, reach);
      return;
    }
    if (drag?.kind === 'stop') {
      const isLast = drag.index === this.stops().length - 1 && !this.current()?.trace.end;
      if (isLast) this.sketch.resume(drag.id);
      else this.stop.set(drag.index);
      return;
    }
    if (drag?.corner !== undefined) return this.stop.set(drag.corner);
    const target = this.placeUnder(at, reach);
    if (target) {
      this.focused.set('');
      this.sketch.begin(target);
      this.sketch.move(at, reach);
      return;
    }
    this.stop.set(null);
    this.sketch.select(drag?.id || null, drag?.section);
    const link = drag ? null : linkAt(this.openLinks(), at, reach);
    this.focused.set(link ? this.allLinks().find(({ keys }) => keys.join() === link.keys.join())!.id : (drag?.section ?? ''));
  }

  /** What can be done with the pair under the pointer, which gets selected. */
  private openMenu(event: PointerEvent, at: Point, reach: number): void {
    const { sketch } = this;
    const found = this.traceUnder(at, reach);
    const section = found ? null : this.sectionUnder(at, reach);
    if (!found && section === null) return;
    this.job.dismiss();
    this.note.set('');
    this.stop.set(null);
    this.focused.set(section ?? '');
    this.piece.set(null);
    sketch.over.set(null);
    sketch.select(found?.drawn.trace.id ?? null, section ?? '');
    const drawn = found?.drawn ?? sketch.selected();
    const leg = found ? found.leg : this.legOf(section!, at);
    const { split, why, near } = drawn && leg >= 0 ? sketch.splittingAt(drawn, leg, at, reach) : { split: null, why: 'Not from here', near: null };
    const splitting: MenuEntry[] = [{ label: 'Split here', hint: why, disabled: !split, run: () => sketch.addSplit(split!) }];
    const { isApart, change, why: whyNot } = drawn && leg >= 0 ? sketch.partingAt(drawn, leg, at) : { isApart: false, change: null, why: 'Not from here' };
    const parting: MenuEntry = { label: isApart ? 'Bring N and P together' : 'Separate N and P', hint: whyNot, disabled: !change, run: () => change!() };
    if (near) splitting.push({ label: 'Remove split', run: () => sketch.removeSplit(near) });
    const remove = () => (found ? sketch.remove(found.drawn.trace.id) : sketch.setGone(section!, true));
    const stage = (event.currentTarget as Element).parentElement!.getBoundingClientRect();
    this.menu.set({
      at: [event.clientX - stage.left, event.clientY - stage.top], frame: { width: stage.width, height: stage.height },
      groups: [splitting, [parting], [{ label: 'Delete this pair', hint: 'Delete', danger: true, run: remove }]],
    });
  }

  protected openLinks() {
    return this.allLinks().filter(({ status }) => status !== 'done');
  }

  /** It places what is on screen. If that did not get to the pointer yet, it waits until it does. */
  private click(at: Point, reach: number): void {
    if (!this.clicks) {
      this.sketch.move(at, reach);
      if (this.sketch.isThere(reach)) return this.sketch.click(reach / 2);
    }
    this.clicks++;
    this.lastClick = this.lastClick.then(async () => {
      try {
        this.sketch.move(at, reach);
        if (!this.sketch.isThere(0)) void this.checker.check();
        while (this.checker.isBusy && !this.sketch.isThere(0)) await new Promise((resolve) => setTimeout(resolve, 5));
        if (!this.checker.failure() || this.sketch.isThere(0)) this.sketch.click(reach / 2);
      } finally {
        this.clicks--;
      }
    });
  }

  /** What is not being changed stays as it is. */
  private settle(): void {
    if (!this.drag() && !this.sketch.drawing()) this.sketch.hold();
  }

  protected leave(): void {
    if (this.drag() || this.clicks) return;
    this.sketch.pointer.set(null);
    this.sketch.over.set(null);
    this.hovered.set('');
    this.piece.set(null);
  }

  protected cancelDrag(): void {
    this.drag.set(null);
    this.zoom.endPan();
    this.settle();
  }

  protected dropPoint(index: number): void {
    this.through.set(this.handles().filter((_, i) => i !== index));
  }

  protected handleKey(event: KeyboardEvent, index: number): void {
    const step = KEYS[event.key];
    if (event.key === 'Delete' || event.key === 'Backspace') this.dropPoint(index);
    else if (step) this.through.set(this.handles().map((point, i) => (i === index ? [point[0] + step[0] * KEY_STEP_MM, point[1] + step[1] * KEY_STEP_MM] : point)));
    else return;
    event.preventDefault();
  }

  protected pick(way: Way['id']): void {
    this.job.dismiss();
    this.picked.set(way);
  }

  protected checkedOf(event: Event): boolean {
    return (event.target as HTMLInputElement).checked;
  }

  protected reload(): void {
    this.job.dismiss();
    this.note.set('');
    const count = this.sketch.giveAllBack();
    if (count) this.note.set(`${count} change${count > 1 ? 's' : ''} to routed pairs discarded: they are as in KiCad. Ctrl+Z brings ${count > 1 ? 'them' : 'it'} back.`);
    this.refresh('board');
  }

  protected async place(): Promise<void> {
    await this.lastClick;
    if (this.sketch.drawing()) this.sketch.finish();
    await this.checker.check();
    if (this.checker.failure()) return this.job.show({ title: 'Nothing was placed: what is drawn could not be checked', detail: this.checker.failure(), tone: 'error' });
    const [ready, changes] = [this.sketch.ready(), this.changes()];
    if (!this.total()) return;
    const removed = [...ready.flatMap(({ trace }) => (this.sketch.isChange(trace) ? [trace.replaces!] : [])), ...this.sketch.gone()];
    const accepted = this.clashes().length > 0;
    await this.job.run('Reading the board...', async (job) => {
      const result = await this.bridge.call<Result>(ID, 'draw', { traces: ready.map((drawn) => this.checker.toSend(drawn, true)), removed, accepted, refill: this.refill.mode() }, job);
      this.sketch.placed();
      this.focused.set('');
      return describe(result, changes, !!this.board()?.zones);
    });
    this.refresh('board');
  }

  /** What is kept in the project, or '' with nothing drawn. */
  private draft(): string {
    const { traces, sizes, gone, splits } = this.sketch.state();
    return traces.length || gone.length ? JSON.stringify({ traces, sizes, gone, splits }) : '';
  }

  private async save(draft: string): Promise<void> {
    if (this.savedDraft === null || this.savedDraft === draft) return;
    this.savedDraft = draft;
    window.clearTimeout(this.saveAgain);
    try {
      await this.bridge.call(ID, 'save', { draft: draft ? JSON.parse(draft) : null });
      if (this.savedDraft === draft) this.unsaved.set('');
    } catch (error) {
      // Another board, or another change that is being saved.
      if (this.savedDraft !== draft) return;
      this.savedDraft = NOT_SAVED;
      this.unsaved.set(messageOf(error));
      this.saveAgain = window.setTimeout(() => void this.save(this.draft()), SAVE_AGAIN_MS);
    }
  }

  /** Without what is going to be deleted, other pads are left to join. */
  private async readPairs(): Promise<void> {
    const removed = this.sketch.removed();
    if (!this.board() || removed.join() === this.pairsWithout) return;
    this.pairsWithout = removed.join();
    const pairs = await this.bridge.call<BoardPair[]>(ID, 'pairs', { removed }).catch(() => null);
    if (pairs && this.pairsWithout === removed.join()) this.sketch.pairs.set(pairs);
  }

  private refreshAfterEdit(): void {
    this.refresh(this.isSlow && this.board() ? 'plan' : 'board');
  }

  /** 'board' reads the board again; 'plan' only the selection and the suggested route. */
  private refresh(what: 'board' | 'plan'): void {
    if (this.wanted !== 'board') this.wanted = what;
    if (this.previewId) void this.bridge.cancel(this.previewId);
    else void this.update();
  }

  /** One request at a time: whatever changes meanwhile is requested when it finishes. */
  private async update(): Promise<void> {
    while (this.wanted && this.loader.ready() && !this.busy() && this.isValid()) {
      const reload = this.wanted === 'board';
      this.wanted = null;
      this.previewId = `pair-${nextId++}`;
      this.updating.set(true);
      const started = performance.now();
      const suggests = this.ends();
      const ends = suggests ? suggests.join().split(',') : this.asksSelection ? null : [];
      this.asksSelection = false;
      const layer = this.wayLayer();
      const typed = layer === null ? {} : (this.sizes().layers[layer] ?? {});
      const values = { width: typed.width ?? null, gap: typed.gap ?? null, layer, through: this.through() };
      const { traces, gone } = this.sketch.state();
      const removed = [...traces.flatMap(({ replaces }) => replaces ?? []), ...gone];
      const drawn = suggests ? this.sketch.ready().map((one) => this.checker.toSend(one, true)) : [];
      try {
        const { board, ...preview } = await this.bridge.call<Preview & { board: Board | null }>(ID, 'preview', { values, ends, reload, drawn, removed }, this.previewId);
        if (board) this.show(board, removed);
        // With a route, the time is also that of the search.
        if (board && !suggests) this.isSlow = performance.now() - started > SLOW_READ_MS;
        if (preview.section) this.showSection(preview.section);
        else if (preview.picked) this.showSelected(preview.picked);
        else if (this.ends() ? !this.wanted : !preview.hint) this.preview.set(preview);
      } catch (error) {
        if (this.wanted || this.busy()) continue;
        this.preview.set({ ...NOTHING, problem: messageOf(error) });
        if (reload) this.board.set(null);
      }
    }
    this.previewId = '';
    this.updating.set(false);
  }

  private show(board: Board, removed: readonly string[]): void {
    this.board.set(board);
    this.checker.forget();
    this.pairsWithout = removed.filter((id) => board.sections.some((section) => section.id === id)).join();
    this.sketch.sections.set(board.sections);
    this.sketch.layers.set(board.layers.map(({ id }) => id));
    this.sketch.copperOf = (layer) => copperOf(board.drawing, SIDES[layer] ?? 'inner');
    this.sketch.pairs.set(board.pairs);
    const forgotten = this.sketch.forget();
    if (forgotten && !this.note()) this.note.set(`${forgotten} drawn here ${forgotten > 1 ? 'were' : 'was'} discarded: those tracks changed in KiCad.`);
    this.zoom.show(board.drawing.bounds ?? [0, 0, 100, 75]);
    if (this.ends()?.some((key) => !this.sketch.places().has(key))) this.leaveSuggestion();
    void this.readPairs();
    void this.checker.check();
  }

  private showSection(id: string): void {
    const row = this.rows().flatMap(({ rows }) => rows).find(({ section }) => section === id);
    if (row && !this.sketch.drawing()) this.goTo(row);
  }

  /** What is selected in KiCad, if it is something to draw. */
  private showSelected(keys: string[]): void {
    const link = this.allLinks().find((one) => keys.every((key) => one.keys.includes(key))) ?? this.allLinks().find((one) => keys.some((key) => one.keys.includes(key)));
    const row = link && this.rows().flatMap(({ rows }) => rows).find(({ id }) => id === link.id);
    if (row && !this.sketch.drawing()) this.goTo(row);
  }
}

function isState(draft: State | null): draft is State {
  return !!draft && Array.isArray(draft.traces) && typeof draft.sizes === 'object' && !!draft.sizes
    && draft.traces.every((trace: Trace) => typeof trace.id === 'number' && typeof trace.start === 'string' && Array.isArray(trace.stops));
}

/** The view that shows these points. */
function viewOf(points: readonly Point[]) {
  const [xs, ys] = [0, 1].map((axis) => points.map((point) => point[axis]));
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  const [width, height] = [Math.max(...xs) - x, Math.max(...ys) - y];
  const margin = Math.max(FRAME_MARGIN_MM, Math.hypot(width, height) * 0.25);
  return { x: x - margin, y: y - margin, width: width + 2 * margin, height: height + 2 * margin };
}

const shapesOf = (d: string) => d.split('M').slice(1).map((shape) => {
  const values = (shape.match(/-?[\d.]+(?:e-?\d+)?/g) ?? []).map(Number);
  return Array.from({ length: values.length >> 1 }, (_, i): Point => [values[2 * i], values[2 * i + 1]]);
});

/** The pads and vias as they are drawn. */
function copperOf({ pads, vias }: BoardDrawing, side: Side): Obstacle[] {
  return [
    ...pads.filter((pad) => pad.side === side || pad.side === 'through').flatMap(({ d }) => shapesOf(d)).map((points) => ({ points: [...points, points[0]], keep: 0 })),
    ...vias.flatMap(({ d, width }) => shapesOf(d).map(([at]) => ({ points: [at, at], keep: width / 2 }))),
  ];
}

/** The couple of vias with one of them there, or -1. */
function viaUnder({ shape, measures }: Drawn, at: Point): number {
  return shape.vias.findIndex(({ points }) => points.some((point) => distance(point, at) <= measures.via / 2));
}

/** The number among the stops of the vias there, or -1. */
function viaStopAt(drawn: Drawn, at: Point): number {
  const via = viaUnder(drawn, at);
  return via < 0 ? -1 : drawn.trace.stops.findIndex((_, i) => viaNumberOf(drawn, i) === via);
}

/** From there to the middle of the vias of a stop, if one of them is there. */
function asideOf(drawn: Drawn, index: number, at: Point): Point | undefined {
  return viaStopAt(drawn, at) === index ? minus(drawn.trace.stops[index].at, at) : undefined;
}

/** Which couple of vias a stop is, if it is one. */
function viaNumberOf({ trace: { stops } }: Drawn, index: number): number | undefined {
  return stops[index]?.layer === undefined ? undefined : stops.slice(0, index).filter(({ layer }) => layer !== undefined).length;
}

/** The closest of the points within reach, or -1. */
function nearest(points: readonly Point[], at: Point, reach: number): number {
  const found = points.map((point, i) => ({ i, far: distance(point, at) })).sort((a, b) => a.far - b.far)[0];
  return found && found.far <= reach ? found.i : -1;
}

/** A zero length stroke, which is a disc with round caps. */
const disc = ([x, y]: Point) => `M${x} ${y}h0`;

/** The reach of the pointer, in mm. */
function reachOf(event: PointerEvent): number {
  return REACH_PX / (event.currentTarget as SVGSVGElement).getScreenCTM()!.a;
}
