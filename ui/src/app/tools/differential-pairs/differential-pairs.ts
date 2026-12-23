import { Component, computed, DestroyRef, effect, ElementRef, inject, signal, untracked } from '@angular/core';

import { Bridge, messageOf } from '../../core/bridge';
import { distance, distanceToPath, Point, toPath } from '../../core/geometry';
import { Job, Outcome } from '../../core/job';
import { boardLoader } from '../../core/loader';
import { pollWhileVisible } from '../../core/poll';
import { Refill } from '../../core/refill';
import { toDrawing, ZoomView } from '../../core/zoom-view';
import { BOARD_STYLES, BoardCopper, BoardDrawing, Side } from '../../shared/board-copper';
import { Glyph } from '../../shared/glyph';
import { RefillChoice } from '../../shared/refill-choice';
import { JobStatus } from '../../shared/job-status';
import { NumberField } from '../../shared/number-field';
import { Option, Segmented } from '../../shared/segmented';
import { Split } from '../../shared/split';
import { ToolPage } from '../../shared/tool-page';
import { ZoomControls } from '../../shared/zoom-controls';
import { placeAt } from './draw';
import { BoardPair, isOnRoute, linkAt, nameOf, orderOf } from './pairs';
import { BoardSection, lengthOf, TAKEN } from './sections';
import { Drawn, keyOf, Measured, Sketch, State, Status, Target } from './sketch';
import { layersOf, measuresOf, Shape, Sizes, Trace } from './trace';

interface Pair {
  width: number;
  layer: number;
  layers: { id: number; name: string }[];
  problem: string;
}

interface Way {
  id: 'even' | 'beside' | 'apart';
  /** Of N and of P, in mm. */
  lengths: [number, number];
  /** What both tracks go side by side, in mm. */
  coupled: number;
  paths: [Point[], Point[]];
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

interface Result {
  pairs: number;
  tracks: number;
  vias: number;
  refilled: boolean;
  refill_error: string;
}

/** What Apply does. */
interface Changes {
  added: number;
  changed: number;
  deleted: number;
}

/** A line of the list: something to route, or what is routed. */
interface Row {
  id: string;
  label: string;
  points: Point[];
  state: string;
  isDone: boolean;
  /** What marks it in the drawing. */
  mark: string;
  link: { ends: [string, string]; isOpen: boolean } | null;
  section: string;
  /** What is drawn there, if the link does not tell. */
  trace?: number;
}

/** What is dragged: a corner or vias of a trace, a new corner, or a point of a suggested route. */
interface Drag {
  kind: 'stop' | 'body' | 'point';
  id: number;
  leg: number;
  index: number;
  /** The routed pair it belongs to. */
  section?: string;
  from: Point;
  moved: boolean;
}

type Size = 'width' | 'gap' | 'via' | 'drill';

const ID = 'differential-pairs';
const NOTHING: Preview = { pair: null, ways: [], hint: '', problem: '', at: null, through: [], picked: null, section: '' };
const NAMES: Record<Way['id'], string> = { even: 'Even lengths', beside: 'Side by side', apart: 'Separate tracks' };
const STATUS: Record<Status, string> = { '': '', half: 'Half way', done: 'Drawn' };
const PAUSE_MS = 150;
const SAVE_MS = 600;
/** How close the pointer has to be, and how much it has to move to drag. */
const REACH_PX = 9;
const DRAG_PX = 4;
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
  imports: [BoardCopper, Glyph, JobStatus, NumberField, RefillChoice, Segmented, Split, ToolPage, ZoomControls],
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
    .canvas:active { cursor: grabbing; }
    .drawing .canvas { cursor: crosshair; }
    .n { stroke: #ff9ec7; }
    .p { stroke: #6dffe0; }
    .g { stroke: #b9c4d1; }
    .trace.other { opacity: 0.6; }
    .trace.away { opacity: 0.4; }
    .hole { stroke: var(--kc-bg); }
    .routed { opacity: 0.75; }
    .routed.gone { opacity: 0.35; }
    .routed.gone .line:not(.hole) { stroke-dasharray: 0.3 0.6; stroke-linecap: butt; }
    .routed.over { opacity: 1; }
    .link { fill: none; stroke: #ffe08a; stroke-width: 1.5px; stroke-dasharray: 5 4; vector-effect: non-scaling-stroke; }
    .link.on { stroke: #fff; stroke-width: 3px; }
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
  /** What a key could not do. */
  private readonly note = signal('');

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
  /** The link chosen in the list. */
  protected readonly focused = signal('');

  /** The ends of the route that is suggested, by the keys of their places; null while drawing by hand. */
  protected readonly ends = signal<[string, string] | null>(null);
  private readonly suggestedLayer = signal<number | null>(null);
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
    const layers = this.ends() ? [this.suggestedLayer() ?? this.preview().pair?.layer ?? 3] : this.current() ? layersOf(this.current()!.trace) : [];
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
  /** Sizes below what the board allows. KiCad would report them. */
  protected readonly tooSmall = computed(() => {
    for (const { pair, trace, measures, shape } of this.sketch.drawn()) {
      const { rules } = pair;
      const name = nameOf(pair.nets);
      for (const layer of layersOf(trace)) {
        const [width, gap] = [measures.width(layer), measures.gap(layer)];
        if (!(width > 0 && gap > 0)) return `The net class of ${name} has no width or gap for differential pairs. Type them here.`;
        if (width < rules.least_width - 1e-6) return `The width of ${name} is below ${rules.least_width} mm, the minimum of the board.`;
        if (gap < rules.clearance - 1e-6) return `The gap of ${name} is below ${rules.clearance} mm, its clearance.`;
      }
      if (!shape.vias.length) continue;
      if (measures.via < rules.least_via - 1e-6) return `The vias of ${name} are below ${rules.least_via} mm, the minimum of the board.`;
      if (measures.drill < rules.least_drill - 1e-6) return `The via hole of ${name} is below ${rules.least_drill} mm, the minimum of the board.`;
      if ((measures.via - measures.drill) / 2 < rules.least_ring - 1e-6) return `The vias of ${name} leave less than ${rules.least_ring} mm of copper around the hole.`;
    }
    return '';
  });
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
  /** The routed pairs, as they are in KiCad. */
  protected readonly routed = computed(() => {
    const [current, layer] = [this.section(), this.sketch.layer()];
    return this.sketch.routed().map(({ section, isGone }) => {
      const isCurrent = section === current;
      const lines = new Map<string, { net: number; layer: number; width: number; d: string }>();
      for (const { net, layer, width, path } of section.tracks) {
        const key = `${net} ${layer} ${width}`;
        const line = lines.get(key) ?? { net, layer, width, d: '' };
        lines.set(key, { ...line, d: line.d + toPath(path) });
      }
      return {
        id: section.id, isGone, isCurrent, isOther: !isCurrent && !!(current || this.current()),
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
      this.current()?.seen?.is_apart || this.current()?.trace.isApart ? 'N and P go on separate tracks: as a pair they do not fit there.' : '',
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
  protected readonly side = computed<Side | null>(() => (this.current() ? ({ 3: 'front', 34: 'back' } as Record<number, Side>)[this.layerNow()] ?? 'inner' : null));
  protected readonly awayLayer = computed(() => {
    const layers = this.sketch.elsewhere()[0]?.layers;
    return layers && !this.sketch.targets().length ? this.nameOfLayer(layers[0]) : '';
  });
  protected readonly viaLayer = computed(() => (this.sketch.viaTo() === null ? '' : this.nameOfLayer(this.sketch.viaTo()!)));
  /** Radius of the marks, in mm. */
  protected readonly mark = computed(() => Math.max(0.25, (this.measures()?.width(this.layerNow()) ?? 0.15) * 1.5));

  protected readonly allLinks = computed(() => this.sketch.links().flatMap(({ pair, links }) => links.map((link) => {
    const ends = link.places.map((at) => keyOf(pair.places[at])) as [string, string];
    return { ...link, pair, id: ends.join(), ends };
  })));
  /** By pair: what is missing, and what is routed. */
  protected readonly rows = computed(() => {
    const [routed, links, changed] = [this.sketch.routed(), this.allLinks(), this.sketch.drawn().filter(({ trace }) => this.sketch.isChange(trace))];
    return this.sketch.pairs().map((pair) => {
      const nets = pair.nets.join();
      const own = routed.filter(({ section }) => section.nets.join() === nets);
      const isBetween = (ends: readonly (string | null)[], link: { ends: string[] }) => link.ends.every((key) => ends.includes(key));
      const missing = links.filter((link) => link.pair === pair);
      const rows: Row[] = missing.map((link) => {
        const deleted = own.find(({ section, isGone }) => isGone && isBetween(section.ends, link));
        const change = changed.find(({ trace }) => isBetween([trace.start, trace.end], link))?.trace.replaces;
        const label = deleted?.section.label ?? this.sketch.sections().find((section) => section.id === change)?.label ?? link.label;
        return {
          id: link.id, label, points: link.points, mark: link.keys.join(), isDone: link.status === 'done', section: deleted?.section.id ?? '',
          state: change ? 'Changed' : link.status ? STATUS[link.status] : deleted ? 'Deleted' : '', link: { ends: link.ends, isOpen: link.status !== 'done' },
        };
      });
      const listed = new Set(rows.map(({ section }) => section));
      for (const { section, isGone } of own.filter(({ section }) => !listed.has(section.id))) {
        rows.push({ id: section.id, label: section.label, points: section.tracks.flatMap(({ path }) => path).concat(section.vias.map(({ at }) => at)), mark: section.id, isDone: false, state: isGone ? 'Deleted' : 'In KiCad', link: null, section: section.id });
      }
      // Its ends can be joined through other tracks too.
      for (const { trace, paths } of changed.filter((one) => one.pair === pair && !missing.some((link) => isBetween([one.trace.start, one.trace.end], link)))) {
        const label = this.sketch.sections().find(({ id }) => id === trace.replaces)!.label;
        rows.push({ id: trace.replaces!, label, points: paths.flatMap((both) => both?.flat() ?? []), mark: '', isDone: true, state: 'Changed', link: null, section: '', trace: trace.id });
      }
      const note = pair.alone.length ? `Only ${pair.alone.join(' and ')} is missing a track. Route it in KiCad.` : rows.length ? '' : 'Routed';
      return { name: nameOf(pair.nets), note, rows };
    });
  });

  protected readonly suggested = computed(() => this.preview().ways.map((way) => ({ ...way, name: NAMES[way.id], detail: detailOf(way), drawn: way.paths.map((path) => toPath(path)) })));
  /** The one that was picked, if this pair has it. If not, the first. */
  protected readonly way = computed(() => this.suggested().find(({ id }) => id === this.picked()) ?? this.suggested().at(0) ?? null);
  protected readonly wayLayers = computed<Option<number>[]>(() => (this.preview().pair?.layers ?? []).map(({ id, name }) => ({ value: id, label: name })));
  protected readonly endPoints = computed(() => (this.ends() ?? []).flatMap((key) => this.sketch.places().get(key)?.points ?? []));
  private readonly drag = signal<Drag | null>(null);
  /** Where the route really passes, except while a point is dragged. */
  protected readonly handles = computed(() => {
    const placed = this.preview().through;
    return this.through().map((point, i) => (this.drag()?.index === i || placed.length !== this.through().length || this.updating() ? point : placed[i]));
  });

  private readonly selection = signal<string | null>(null);
  /** The routed pairs that the places on screen do not count, and those of the last check. */
  private pairsWithout = '';
  private checkedWithout = '';
  private wanted: 'board' | 'plan' | null = null;
  private previewId = '';
  private isSlow = false;
  /** The selection of KiCad changed, and the next request tells what it is. */
  private asksSelection = false;
  private isChecking = false;
  /** The clicks that wait for what they place to be measured. */
  private clicks = 0;
  private lastClick = Promise.resolve();
  private hasToCheck = false;
  private lastChecked: Shape[] = [];
  private readonly warmed = new Set<string>();
  /** How many times the board was read. */
  private reads = 0;
  /** Null until what was left in the project is read; then, what is there. */
  private savedDraft: string | null = null;

  protected readonly loader = boardLoader(async () => {
    this.job.dismiss();
    this.savedDraft = null;
    this.board.set(null);
    this.sketch.pairs.set([]);
    this.sketch.sections.set([]);
    this.sketch.reset();
    this.leaveSuggestion();
    this.focused.set('');
    this.asksSelection = true;
    this.zoom.fit();
    const saved = await this.bridge.call<State | null>(ID, 'saved').then((draft) => ({ draft }), () => null);
    // If it cannot be read, it is not overwritten either.
    if (saved) {
      if (isState(saved.draft)) this.sketch.reset({ traces: saved.draft.traces, sizes: saved.draft.sizes, gone: saved.draft.gone ?? [] });
      this.savedDraft = this.draft();
    }
    this.refresh('board');
  });

  constructor() {
    const onFocus = () => this.refreshAfterEdit();
    window.addEventListener('focus', onFocus);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('focus', onFocus));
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
      untracked(() => void this.check());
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
    this.sketch.useLayer(layer);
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
    // It is for what the clicks before it place.
    if (this.clicks) this.lastClick = this.lastClick.then(() => void this.act(event));
    else if (!this.act(event)) return;
    event.preventDefault();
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
    this.drag.set({ ...drag, from: [event.clientX, event.clientY], moved: false });
  }

  /** The point of the suggested route there, or a new one. */
  private pointUnder(at: Point, reach: number): Omit<Drag, 'from' | 'moved'> | null {
    const index = nearest(this.handles(), at, Math.max(reach, this.mark()));
    if (index >= 0) return { kind: 'point', id: 0, leg: 0, index };
    const way = this.way();
    if (!way || way.id === 'apart' || !isOnRoute(way.paths, at, reach + this.preview().pair!.width / 2)) return null;
    return { kind: 'body', id: 0, leg: 0, index: orderOf(way.paths[0], this.handles(), at) };
  }

  private partUnder(at: Point, reach: number): Omit<Drag, 'from' | 'moved'> | null {
    const current = this.current();
    const index = nearest(this.stops().map((stop) => stop.at), at, Math.max(reach, this.mark()));
    if (current && index >= 0) return { kind: 'stop', id: current.trace.id, leg: 0, index };
    const found = this.traceUnder(at, reach);
    if (found) return { kind: 'body', id: found.drawn.trace.id, leg: found.leg, index: -1 };
    const section = this.sectionUnder(at, reach);
    return section === null ? null : { kind: 'body', id: TAKEN, leg: -1, index: -1, section };
  }

  private sectionUnder(at: Point, reach: number): string | null {
    const isThere = ({ tracks, vias }: BoardSection) => tracks.some(({ path, width }) => distanceToPath(at, path) <= reach / 2 + width / 2)
      || vias.some((via) => distance(at, via.at) <= via.diameter / 2);
    const current = this.section()?.id;
    return [...this.sketch.routed()].sort((a, b) => +(b.section.id === current) - +(a.section.id === current)).find(({ section }) => isThere(section))?.section.id ?? null;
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
    }
    return null;
  }

  protected move(event: PointerEvent): void {
    const drag = this.drag();
    const at = toDrawing(event);
    if (!drag) {
      this.zoom.pan(event);
      if (this.ends() || this.clicks) return;
      this.sketch.move(at, reachOf(event));
      if (!this.sketch.drawing()) {
        const reach = reachOf(event) * 1.5;
        this.sketch.over.set(placeAt(this.sketch.targets(), at, reach));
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
      const leg = drag.section ? this.legOf(drag.section, at) : drag.leg;
      if (leg < 0) return this.drag.set({ ...drag, moved: true });
      const drawn = drag.section ? this.sketch.selected() : this.sketch.drawn().find(({ trace }) => trace.id === drag.id);
      if (!drawn || drawn.trace.fixed) return;
      if (!drag.section) this.sketch.select(drag.id);
      const order = orderOf(drawn.paths[leg]![0], this.sketch.cornersOf(drag.id, leg), at);
      const index = this.sketch.addStop(drag.id, leg, order, at);
      this.drag.set({ ...drag, kind: 'stop', id: this.sketch.selectedId()!, index, section: undefined, moved: true });
      return;
    }
    this.sketch.moveStop(drag.id, drag.index, at);
    this.drag.set({ ...drag, id: this.sketch.selectedId() ?? drag.id, moved: true });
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
    if (!drag && (!this.zoom.endPan(event) || event.button)) return;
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
    const target = placeAt(this.sketch.targets(), at, reach * 1.5);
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
        if (!this.sketch.isThere(0)) void this.check();
        while (this.isChecking && !this.sketch.isThere(0)) await new Promise((resolve) => setTimeout(resolve, 5));
        this.sketch.click(reach / 2);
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
    await this.check();
    const [ready, changes] = [this.sketch.ready(), this.changes()];
    if (!this.total()) return;
    const removed = [...ready.flatMap(({ trace }) => (this.sketch.isChange(trace) ? [trace.replaces!] : [])), ...this.sketch.gone()];
    const accepted = this.clashes().length > 0;
    await this.job.run('Reading the board...', async (job) => {
      const result = await this.bridge.call<Result>(ID, 'draw', { traces: ready.map((drawn) => this.toSend(drawn, true)), removed, accepted, refill: this.refill.mode() }, job);
      this.sketch.placed();
      this.focused.set('');
      return describe(result, changes, !!this.board()?.zones);
    });
    this.refresh('board');
  }

  private toSend({ trace, pair, shape: shown, asked, measures, paths, carried }: Drawn & { carried?: unknown }, isFinal: boolean): object {
    const shape = isFinal ? shown : asked;
    const ground = (trace.base ?? this.sketch.state().sizes[pair.nets.join()])?.ground ? this.board()?.ground : '';
    return {
      nets: trace.nets,
      legs: shape.legs.map(({ layer, width, options, around, isHeld }, i) => ({
        layer, width, options: isFinal ? (paths[i] ? [paths[i]] : []) : options.map((option) => option.paths), around: isFinal || isHeld || !around ? null : { ...around, is_short: !!carried }, redo: !isFinal && isHeld ? (around ?? null) : null,
      })),
      vias: shape.vias.map(({ points }) => points), diameter: measures.via, drill: measures.drill, ground: ground ?? '',
      is_joined: this.sketch.places().has(trace.end ?? ''),
    };
  }

  /** Measures everything drawn against the board. While it does, the next one waits. */
  private async check(): Promise<void> {
    this.hasToCheck = true;
    while (this.isChecking) await new Promise((resolve) => setTimeout(resolve, 10));
    if (!this.hasToCheck) return;
    this.isChecking = true;
    try {
      while (this.hasToCheck) {
        this.hasToCheck = false;
        await this.look();
        const drawn = this.sketch.toMeasure();
        const shapes = drawn.map(({ asked }) => asked);
        const removed = this.sketch.removed();
        const isSame = removed.join() === this.checkedWithout && shapes.length === this.lastChecked.length && shapes.every((shape, i) => shape === this.lastChecked[i]);
        if (isSame || !this.board() || !this.isValid()) continue;
        if (!drawn.length) {
          this.lastChecked = [];
          this.checkedWithout = '';
          continue;
        }
        const traces = drawn.map((one) => this.toSend(one, false));
        const found = await this.bridge.call<Measured[]>(ID, 'check', { traces, removed }).catch(() => null);
        if (!found) continue;
        this.lastChecked = shapes;
        this.checkedWithout = removed.join();
        this.sketch.setMeasured(drawn, found);
        this.settle();
      }
      // Where the pointer can go next, so that it is known when it gets there.
      await this.look(true);
      await this.warm();
    } finally {
      this.isChecking = false;
    }
  }

  /** Measures where the pair will probably go, for that to be fast. */
  private async warm(): Promise<void> {
    for (const { key, one } of this.sketch.ahead()) {
      if (this.hasToCheck || this.clicks || !this.isValid()) return;
      const known = `${this.reads} ${key}`;
      if (this.warmed.has(known)) continue;
      const others = this.sketch.toMeasure().filter(({ trace }) => trace.id !== one.trace.id);
      const traces = [...others.map((other) => this.toSend(other, true)), this.toSend(one, false)];
      await this.bridge.call(ID, 'check', { traces, removed: this.sketch.removed() }).catch(() => null);
      this.warmed.add(known);
    }
  }

  /** Finds out which ways out of the pads and which turns of the vias are free, for the drawing to use those. */
  private async look(ahead = false): Promise<void> {
    if (!this.board() || !this.isValid()) return;
    // The routed pair that is selected will not be there once it is dragged.
    const taken = ahead ? this.sketch.taken()?.trace.replaces : undefined;
    const removed = [...this.sketch.removed(), ...(taken ? [taken] : [])].sort();
    const version = `${this.reads} ${removed.join()}`;
    for (const ask of this.sketch.asks(version, ahead)) {
      if (ahead && this.hasToCheck) return;
      const answers = await this.bridge.call<(boolean[] | boolean[][])[]>(ID, 'openings', { asks: [ask], removed }).catch(() => null);
      if (answers) this.sketch.answer(version, [ask], answers);
    }
  }

  /** What is kept in the project, or '' with nothing drawn. */
  private draft(): string {
    const { traces, sizes, gone } = this.sketch.state();
    return traces.length || gone.length ? JSON.stringify({ traces, sizes, gone }) : '';
  }

  private async save(draft: string): Promise<void> {
    if (this.savedDraft === null || this.savedDraft === draft) return;
    this.savedDraft = draft;
    await this.bridge.call(ID, 'save', { draft: draft ? JSON.parse(draft) : null }).catch(() => undefined);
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
      const layer = this.suggestedLayer() ?? this.preview().pair?.layer ?? null;
      const typed = layer === null ? {} : (this.sizes().layers[layer] ?? {});
      const values = { width: typed.width ?? null, gap: typed.gap ?? null, layer, through: this.through() };
      const { traces, gone } = this.sketch.state();
      const removed = [...traces.flatMap(({ replaces }) => replaces ?? []), ...gone];
      const drawn = suggests ? this.sketch.ready().map((one) => this.toSend(one, true)) : [];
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
    this.reads++;
    this.warmed.clear();
    this.lastChecked = [];
    this.pairsWithout = removed.filter((id) => board.sections.some((section) => section.id === id)).join();
    this.sketch.sections.set(board.sections);
    this.sketch.layers.set(board.layers.map(({ id }) => id));
    this.sketch.pairs.set(board.pairs);
    const forgotten = this.sketch.forget();
    if (forgotten && !this.note()) this.note.set(`${forgotten} drawn here ${forgotten > 1 ? 'were' : 'was'} discarded: those tracks changed in KiCad.`);
    this.zoom.show(board.drawing.bounds ?? [0, 0, 100, 75]);
    if (this.ends()?.some((key) => !this.sketch.places().has(key))) this.leaveSuggestion();
    void this.readPairs();
    void this.check();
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

const mm = (value: number) => `${value.toFixed(2)} mm`;

function lengthsOf(name: string, [n, p]: readonly number[]): string {
  return `${name}: N ${mm(n)}, P ${mm(p)}. Difference ${mm(Math.abs(n - p))}.`;
}

/** "1 new, 2 changed" */
function textOf({ added, changed, deleted }: Changes): string {
  return [added ? `${added} new` : '', changed ? `${changed} changed` : '', deleted ? `${deleted} deleted` : ''].filter(Boolean).join(', ');
}

function detailOf({ lengths: [n, p], coupled }: Way): string {
  const share = Math.round((200 * coupled) / (n + p));
  return `N ${mm(n)}, P ${mm(p)}. Difference ${mm(Math.abs(n - p))}. ${coupled ? `${Math.min(share, 100)}% side by side.` : 'Not side by side.'}`;
}

function describe({ pairs, tracks, vias, refilled, refill_error }: Result, changes: Changes, hasZones: boolean): Outcome {
  const placed = `${tracks} tracks${vias ? ` and ${vias} vias` : ''}`;
  return {
    title: changes.changed + changes.deleted ? `Applied to KiCad: ${textOf(changes)}` : `${pairs > 1 ? `${pairs} pairs` : 'Pair'} placed with ${placed}`,
    detail: [
      refill_error ? `The zones were not refilled: ${refill_error}` : '',
      hasZones && !refilled ? 'Press B in KiCad to refill the zones.' : '',
      `To undo, press Ctrl+Z in KiCad ${refilled ? 'twice' : 'once'}.`,
    ].filter(Boolean).join('\n'),
    tone: refill_error ? 'warn' : 'ok',
  };
}
