import { computed, signal } from '@angular/core';

import { distance, Point } from '../../core/geometry';
import { History } from '../../core/history';
import { gripOf, isAsItWas, moved } from './drag';
import { openingsOf, placeAt } from './draw';
import { Carried, Drawn, formsOf, Frame, isPlaced, keyOf, Measured, pathsOf, placed, Target, targetOf } from './frame';
import { cutAt, cutsOn, Grip, heldBy, Moved, Obstacle, obstaclesOf } from './grip';
import { aligned } from './lines';
import { BoardPair, Ends, Link, linksOf, middleOf, nameOf, orderOf } from './pairs';
import { BoardSection, isRough, Taken, TAKEN, takenOf } from './sections';
import { apartOf, besideOf, Exit, exitAt, exitMoved, exitsMoved, heldAlone, heldWith, isFacing, movedAlone, Single, singleAt, togetherAt, turnAt } from './separate';
import { STYLES, cornersOf, couplesOf, layerOf, Leg, Measures, measuresOf, orderIn, roomFor, Seen, Shape, shapeOf, Sizes, sourceOf, Stop, tipOf, Trace, turnOf, withoutStop } from './trace';

/** What undo goes through. */
export interface State {
  traces: Trace[];
  /** The one being drawn. */
  drawing: number | null;
  /** By pair. */
  sizes: Record<string, Sizes>;
  /** The routed pairs to delete. */
  gone: string[];
  /** Where a straight piece was split in two, to move each half on its own. They only count while the pair goes there. */
  splits: Split[];
}

export interface Split {
  /** The nets of the pair. */
  nets: string;
  layer: number;
  at: Point;
}

/** What can be done at a point of a pair: split it there, or why not, and the split that is there. */
export interface Splitting {
  split: Split | null;
  why: string;
  near: Split | null;
}

/** What the plugin has to look for on the board: which openings of some pads are free, or which turns of the vias of a trace. */
export interface Ask {
  key: string;
  nets: [string, string];
  /** Of the openings. */
  layer?: number;
  width?: number;
  ways?: [Point[], Point[]][];
  /** Of the vias, by couple. */
  id?: number;
  couples?: [Point, Point][][];
  diameter?: number;
  drill?: number;
}

export interface Asked extends Drawn {
  from: Trace;
  carried: Carried | null;
}

/** A piece of a leg that is being moved. */
export interface Held {
  id: number;
  /** Of both tracks, or null if N and P go on their own there. */
  grip: Grip | null;
  /** Of one of them. */
  single: Single;
  /** If it is of the way out of the pads, and whether only that track moves. */
  exit: Exit | null;
  isSingle: boolean;
  obstacles: Obstacle[];
  isLoose: boolean;
  /** The trace as it was, with its vias where they are. */
  trace: Trace;
  leg: Leg;
  /** The corners it changes: the first one, and how many. */
  first: number;
  count: number;
  /** How many there were when it was taken. */
  before: number;
  isMoved: boolean;
  /** The ways out of the pads on screen, once it moved. */
  ways?: Moved['ways'];
  /** The splits that were on that leg. */
  splits: Split[];
}

/** Whether N and P go on their own there, and how to change it or why it cannot be. */
export interface Parting {
  isApart: boolean;
  change: (() => void) | null;
  why: string;
}

export type Status = '' | 'half' | 'done';

const EMPTY: State = { traces: [], drawing: null, sizes: {}, gone: [], splits: [] };
/** Between ends farther apart than this, N and P always go together. */
const APART_MM = 15;
const SAME_MM = 1e-3;
/** The end of a trace that is left half way. */
const TIP = '~';
const MANY_AHEAD = 4;
/** With the pointer this close to the last vias, in diameters, V is for them. */
const AT_VIAS = 1.5;

/** Everything the user has drawn and is not on the board yet. */
export class Sketch {
  readonly pairs = signal<BoardPair[]>([]);
  /** Front to back. */
  readonly layers = signal<number[]>([]);
  /** The pads and vias of the board in a layer. */
  copperOf: (layer: number) => Obstacle[] = () => [];
  readonly history = new History<State>(EMPTY);
  readonly state = this.history.state;
  readonly selectedId = signal<number | null>(null);
  /** The pairs that are routed on the board. */
  readonly sections = signal<BoardSection[]>([]);
  /** The one of those that is selected. */
  readonly sectionId = signal('');

  readonly pointer = signal<Point | null>(null);
  readonly over = signal<Target | null>(null);
  /** The layer after the vias that the pointer carries. */
  readonly viaTo = signal<number | null>(null);
  private readonly measured = signal(new WeakMap<Shape, Measured>());
  /** By trace. */
  private readonly seen = signal(new Map<number, Frame>());
  /** By pads, layer and sizes. */
  private readonly openings = signal(new Map<string, { version: string; open: boolean[] }>());
  /** By trace. While its vias move, what was there just before. */
  private readonly turns = signal(new Map<number, { key: string; free: boolean[][] }>());
  /** Where the pointer was in the last click, which may be farther than where the pair got to. */
  private clicked: Point | null = null;
  private lastLayer: number | null = null;
  private previousLayer: number | null = null;
  private shapes = new Map<number, { given: unknown[]; shape: Shape }>();

  readonly places = computed(() => new Map(this.pairs().flatMap((pair) => pair.places.map((place) => [keyOf(place), targetOf(place, pair)] as const))));
  private readonly placeData = computed(() => new Map(this.pairs().flatMap((pair) => pair.places.map((place) => [keyOf(place), place] as const))));

  private readonly known = computed(() => new Map(this.sections().map((section) => [section.id, section])));
  /** The routed pairs that something drawn takes the place of. */
  private readonly replaced = computed(() => new Set(this.state().traces.flatMap(({ replaces }) => (replaces && this.known().has(replaces) ? [replaces] : []))));
  readonly gone = computed(() => this.state().gone.filter((id) => this.known().has(id) && !this.replaced().has(id)));
  /** The ones that will not be on the board. */
  readonly removed = computed(() => [...this.replaced(), ...this.gone()]);
  /** The routed pairs to see: all but those that are drawn again. */
  readonly routed = computed(() => this.sections().filter(({ id }) => !this.replaced().has(id)).map((section) => ({ section, isGone: this.gone().includes(section.id) })));
  /** The routed pair that is selected, if it stays. */
  readonly section = computed(() => {
    const found = this.known().get(this.sectionId());
    return found && !this.replaced().has(found.id) && this.state().drawing === null && !this.drawn().some(({ trace }) => trace.id === this.selectedId()) ? found : null;
  });
  readonly taken = computed((): Taken | null => {
    const section = this.section();
    if (!section?.route || this.gone().includes(section.id)) return null;
    const [start, end] = section.ends.map((key) => this.places().get(key));
    return start && (end || !section.ends[1]) ? takenOf(section, start.pair, start, end ?? null) : null;
  });

  /** Where what is placed of the one being drawn ends, if something is. */
  private readonly placedEnd = computed((): { tip: Ends; measures: Measures; pair: BoardPair } | null => {
    const trace = this.stateTrace();
    const place = trace?.stops.length ? this.places().get(trace.start) : undefined;
    if (!trace || !place) return null;
    const { pair } = place;
    const measures = measuresOf(pair.rules, trace.base, this.state().sizes[pair.nets.join()]);
    const shape = shapeOf(trace, this.opened(place, trace.layer, measures), null, measures, pair.rules);
    const last = shape.legs.at(-1)!;
    const isVia = trace.stops.at(-1)!.layer !== undefined;
    const tip = isVia || last.isHeld ? tipOf(shape, [isVia ? null : last.options[0].paths]) : null;
    return tip && { tip, measures, pair };
  });
  /** Where the pointer takes the pair: its vias need room to open after what is placed, which stays as it is. */
  private readonly aim = computed((): { at: Point; across?: Point } | null => {
    const [at, viaTo, end, trace] = [this.pointer(), this.viaTo(), this.placedEnd(), this.stateTrace()];
    if (!at) return null;
    if (!end || !trace || viaTo === null) return { at };
    const seen = this.seen().get(trace.id);
    const before = seen?.from === trace && seen.carried?.viaTo !== null ? seen.shape.vias.at(-1) : undefined;
    return roomFor(end.tip, at, [layerOf(trace), viaTo], end.measures, end.pair.rules, before && turnOf(before));
  });

  /** With what the pointer adds to the one being drawn. */
  private readonly live = computed(() => {
    const { traces, drawing } = this.state();
    const [pointer, over, viaTo] = [this.aim()?.at, this.over(), this.viaTo()];
    return traces.map((trace): Trace => {
      if (trace.id !== drawing || !pointer) return trace;
      if (over && viaTo === null) return { ...trace, end: over.key };
      return { ...trace, stops: [...trace.stops, viaTo === null ? { at: pointer } : { at: pointer, layer: viaTo }] };
    });
  });

  /** What is drawn, without what lost its pads in KiCad or is already routed there. */
  readonly drawn = computed(() => {
    const found = new Map<number, Drawn>();
    const live = this.live();
    // First those that others may end at.
    for (const trace of [...live].sort((a, b) => +!!a.end?.startsWith(TIP) - +!!b.end?.startsWith(TIP))) {
      const place = this.places().get(trace.start);
      if (!place || this.isStale(trace)) continue;
      const { pair } = place;
      const last = trace.end === null ? null : this.endOf(trace.end, found);
      if (last && 'key' in last && !this.isChange(trace) && this.areJoined(trace.start, (last as Target).key)) continue;
      const sizes = this.state().sizes[pair.nets.join()];
      const measures = measuresOf(pair.rules, trace.base, sizes);
      const [start, end] = [this.opened(place, trace.layer, measures), last && this.opened(last, layerOf(trace), measures)];
      const free = this.turns().get(trace.id)?.free;
      const given = [start.open, end?.open, free, trace.held, trace.kept, trace.start, trace.layer, trace.style, trace.stops.length, ...trace.stops.flatMap(({ at, layer, across }) => [...at, layer, across?.join()]), trace.fixed, JSON.stringify([start.points, end?.points, end?.heading, trace.base, sizes, pair.rules])];
      const seen = this.seen().get(trace.id);
      let known = this.shapes.get(trace.id);
      if (!known || known.given.length !== given.length || known.given.some((one, i) => one !== given[i])) {
        known = { given, shape: shapeOf(trace, start, end, measures, pair.rules, this.seenOf(trace, seen), free) };
        this.shapes.set(trace.id, known);
      }
      const { shape: asked } = known;
      const measured = this.measured().get(asked) ?? null;
      const stays = asked.legs.map(({ around, isHeld, options }) => (!around || isHeld ? (options.at(0)?.paths ?? null) : (around.head ?? null)));
      const isSettled = asked.legs.every(({ around, isHeld }) => !around || isHeld);
      // One from before the last click would take back what it placed.
      const isOfNow = trace.id !== this.state().drawing || (seen?.from === this.stateTrace() && (seen?.carried?.viaTo ?? null) === this.viaTo());
      const shown = !measured && !isSettled && seen && isOfNow ? seen : null;
      const shape = shown?.shape ?? asked;
      const paths = measured ? pathsOf(asked, measured) : (shown?.paths ?? stays);
      found.set(trace.id, { trace: end ? trace : { ...trace, end: null }, pair, measures, shape, paths, asked, measured, seen: measured ?? seen?.measured ?? null });
    }
    return live.map(({ id }) => found.get(id)).filter((one) => !!one);
  });
  private seenOf({ id }: Trace, seen?: Frame): Seen {
    const across = id === this.state().drawing ? this.aim()?.across : undefined;
    return { forms: seen ? formsOf(seen) : [], turns: seen?.shape.vias.map(turnOf) ?? [], across };
  }

  /** What is not known of the board for what is drawn. With 'ahead', also for where the pair can end. */
  asks(version: string, ahead = false): Ask[] {
    const drawing = this.drawing();
    const next = drawing ?? this.drawnOnBoard();
    const drawn = ahead ? (next ? [next] : []) : this.drawn().filter(({ trace }) => !trace.fixed);
    const asks = drawn.flatMap(({ trace, pair, measures }): Ask[] => {
      const ends = ahead && drawing ? this.targets().map((target) => [target.key, layerOf(trace)] as const) : [[trace.start, trace.layer] as const, [trace.end ?? '', layerOf(trace)] as const];
      const openings = ends.flatMap(([at, layer]): Ask[] => {
        const place = this.places().get(at);
        const [width, pitch] = [measures.width(layer), measures.width(layer) + measures.gap(layer)];
        if (!place || !(pitch > 0)) return [];
        const key = openingKey(place, layer, measures);
        return this.openings().get(key)?.version === version ? [] : [{ key, nets: pair.nets, layer, width, ways: openingsOf(place, pitch) }];
      });
      const couples = couplesOf(trace, measures, pair.rules).map((couple) => couple.map(({ points }) => points));
      const key = JSON.stringify([version, couples, measures.via, measures.drill]);
      const vias = !ahead && couples.length && this.turns().get(trace.id)?.key !== key;
      return [...openings, ...(vias ? [{ key, nets: pair.nets, id: trace.id, couples, diameter: measures.via, drill: measures.drill }] : [])];
    });
    return [...new Map(asks.map((ask) => [ask.key, ask])).values()];
  }

  /** What was asked, in the same order: of an opening, whether each one is free; of vias, the same by couple. */
  answer(version: string, asks: readonly Ask[], answers: readonly (boolean[] | boolean[][])[]): void {
    const [openings, turns] = [new Map(this.openings()), new Map(this.turns())];
    // Without a change it stays as the same object, and nothing is drawn again.
    const same = <T,>(old: T | undefined, next: T): T => (JSON.stringify(old) === JSON.stringify(next) ? old! : next);
    asks.forEach(({ key, id }, i) => {
      if (id === undefined) openings.set(key, { version, open: same(openings.get(key)?.open, answers[i] as boolean[]) });
      else turns.set(id, { key, free: same(turns.get(id)?.free, answers[i] as boolean[][]) });
    });
    this.openings.set(openings);
    this.turns.set(turns);
  }

  private opened(place: Ends, layer: number, measures: Measures): Ends {
    const open = 'key' in place ? this.openings().get(openingKey(place, layer, measures))?.open : undefined;
    return open ? { ...place, open } : place;
  }

  readonly hidden = computed(() => this.state().traces.filter((trace) => !this.isStale(trace)).length - this.drawn().length);
  /** The ones with something to place. */
  readonly ready = computed(() => this.drawn().filter(({ paths, shape }) => shape.vias.length || paths.some((path) => path)));
  readonly drawing = computed(() => this.drawn().find(({ trace }) => trace.id === this.state().drawing) ?? null);
  readonly selected = computed(() => this.drawing() ?? this.drawn().find(({ trace }) => trace.id === this.selectedId()) ?? this.drawnOnBoard());
  /** The routed pair that is selected, as if it were drawn. The first change makes it so. */
  private readonly drawnOnBoard = computed((): Drawn | null => {
    const taken = this.taken();
    if (!taken) return null;
    const { trace, shape, paths, measures } = taken;
    const { pair } = this.places().get(trace.start)!;
    return { trace, shape, paths, pair, measures, asked: shape, measured: null, seen: null };
  });
  /** Where the one being drawn goes on, or where the selected one is. */
  readonly layer = computed(() => {
    const trace = this.selected()?.trace;
    return trace ? layerOf(trace) : null;
  });

  /** The ends of what is left half way, which others can end at. */
  private readonly tips = computed(() => this.drawn().flatMap((drawn): Target[] => {
    const { trace, pair, shape, paths } = drawn;
    if (trace.end || trace.id === this.state().drawing) return [];
    const tip = tipOf(shape, paths);
    const isVia = !paths.at(-1);
    return tip ? [{ ...tip, key: `${TIP}${trace.id}`, label: 'what you left half way', layers: isVia ? this.layers() : [layerOf(trace)], pair }] : [];
  }));

  private readonly joints = computed(() => {
    const joints = new Map<string, string>();
    const root = (key: string): string => (joints.has(key) ? root(joints.get(key)!) : key);
    const join = (a: string, b: string) => {
      if (root(a) !== root(b)) joints.set(root(a), root(b));
    };
    for (const { trace } of this.drawn()) {
      if (trace.id === this.state().drawing) continue;
      join(`${TIP}${trace.id}`, trace.start);
      if (trace.end) join(trace.end, trace.start);
    }
    return root;
  });

  readonly links = computed(() => this.pairs().filter(({ missing }) => missing.length).map((pair) => ({
    name: nameOf(pair.nets), pair, links: linksOf(pair).map((link) => ({ ...link, status: this.statusOf(pair, link) })),
  })));
  private readonly open = computed(() => this.links().flatMap(({ pair, links }) => links.filter(({ status }) => status !== 'done').flatMap(({ places }) => places.map((at) => keyOf(pair.places[at])))));

  /** Where the pair that is drawn can end, or where a new one can start. */
  readonly targets = computed(() => {
    const drawing = this.drawing();
    if (!drawing) {
      const open = new Set(this.open());
      return [...this.places().values()].filter(({ key }) => open.has(key));
    }
    return this.ends().filter(({ layers }) => layers.includes(this.viaTo() ?? layerOf(this.stateTrace()!)));
  });
  /** Those that need vias first. */
  readonly elsewhere = computed(() => (this.drawing() ? this.ends().filter((end) => !this.targets().includes(end)) : []));
  private readonly ends = computed(() => {
    const drawing = this.drawing();
    if (!drawing) return [];
    const root = this.joints();
    const { start } = drawing.trace;
    return [...drawing.pair.places.map(keyOf).map((key) => this.places().get(key)!), ...this.tips().filter(({ pair }) => pair === drawing.pair)]
      .filter(({ key, layers }) => layers.length && root(key) !== root(start) && !this.areJoined(start, key));
  });

  private startLayer(target: Target): number {
    const { pair, key } = target;
    // The layer of the pads at the other end, to need no vias.
    const others = linksOf(pair).filter(({ places }) => places.some((at) => keyOf(pair.places[at]) === key))
      .flatMap(({ places }) => places.map((at) => pair.places[at]).filter((place) => keyOf(place) !== key));
    const common = target.layers.filter((layer) => others.some(({ layers }) => layers.includes(layer)));
    const options = common.length ? common : target.layers;
    return this.lastLayer !== null && options.includes(this.lastLayer) ? this.lastLayer : options[0];
  }

  /** The places that the pair will probably get to next, as if it were there: measuring them now saves the wait then. The closest first. */
  ahead(): { key: string; one: Asked }[] {
    const [from, over, at] = [this.stateTrace(), this.over(), this.pointer()];
    const build = (trace: Trace, start: Target, end: Target | null) => {
      const { pair } = start;
      const measures = measuresOf(pair.rules, trace.base, this.state().sizes[pair.nets.join()]);
      const asked = shapeOf(trace, start, end, measures, pair.rules);
      const key = JSON.stringify([trace.start, trace.end, asked.legs.map(({ layer, width, around }) => [layer, width, around?.gap, around?.style])]);
      return { key, one: { trace, from: trace, carried: null, pair, measures, shape: asked, asked, paths: [], measured: null, seen: null } };
    };
    if (from) {
      const start = this.places().get(from.start);
      if (!start || !at || this.viaTo() !== null) return [];
      const far = (target: Target) => distance(middleOf(target.points), at);
      return this.targets().filter(({ key }) => !key.startsWith(TIP)).sort((a, b) => far(a) - far(b)).slice(0, MANY_AHEAD).map((end) => build({ ...from, end: end.key }, start, end));
    }
    if (!over || over.key.startsWith(TIP)) return [];
    const [x, y] = middleOf(over.points);
    return [build({ id: -1, nets: over.pair.nets, start: over.key, layer: this.startLayer(over), stops: [{ at: [x + 3, y] }], end: null }, over, null)];
  }

  /** To start drawing there. */
  begin(target: Target): void {
    const { pair, key } = target;
    const layer = this.startLayer(target);
    const { traces } = this.state();
    const id = this.nextId();
    this.clicked = null;
    this.release();
    this.select(null);
    this.change([...traces, { id, nets: pair.nets, start: key, layer, stops: [], end: null }], id);
  }

  move(at: Point, reach: number): void {
    const trace = this.stateTrace();
    if (!trace) return;
    const start = this.places().get(trace.start);
    if (!start) return;
    this.over.set(this.viaTo() === null ? placeAt(this.targets(), at, reach * 1.5) : null);
    this.pointer.set(aligned(trace.stops.at(-1)?.at ?? middleOf(start.points), at, reach / 2));
  }

  private readonly carried = computed((): Carried | null => {
    const at = this.aim()?.at;
    if (!at) return null;
    return { at, over: this.viaTo() === null ? (this.over()?.key ?? null) : null, viaTo: this.viaTo() };
  });

  /** What a click would place: what is on screen, if it is for where the pointer is. */
  private readonly frame = computed((): Frame | null => {
    const [drawing, from, carried] = [this.drawing(), this.stateTrace(), this.carried()];
    if (!drawing || !from || !carried) return null;
    if (drawing.measured) return { from, trace: this.live().find(({ id }) => id === from.id)!, carried, shape: drawing.shape, paths: drawing.paths, measured: drawing.measured };
    const seen = this.seen().get(from.id);
    return seen?.from === from ? seen : null;
  });

  /** Whether what is on screen got to the pointer. */
  isThere(reach: number): boolean {
    const [frame, carried] = [this.frame()?.carried, this.carried()];
    return !carried || (!!frame && frame.over === carried.over && frame.viaTo === carried.viaTo && distance(frame.at, carried.at) <= reach);
  }

  /** Places what is on screen, as it is. A second click on the last corner leaves it there. */
  click(reach: number): void {
    const [frame, before, carried] = [this.frame(), this.stateTrace(), this.carried()];
    if (!frame || !before || !carried) return;
    const last = before.stops.at(-1);
    const isAgain = !!last && (!carried.over || !!frame.measured.is_far) && carried.viaTo === null && [last.at, this.clicked].some((at) => at && distance(carried.at, at) <= reach);
    if (isAgain) return this.finish();
    this.clicked = carried.at;
    // It did not get to those pads.
    if (carried.over && !frame.measured.ways.at(-1) && !frame.shape.legs.at(-1)!.options.length) return;
    const trace = placed(frame);
    const at = trace.stops.at(-1)?.at;
    // If it gets no farther than the last corner, there is nothing to place.
    if (!trace.end && carried.viaTo === null && (!frame.paths.at(-1) || (last && at && distance(at, last.at) < 1e-3))) return;
    const { traces } = this.settled();
    const next = traces.map((one) => (one.id === trace.id ? trace : one));
    if (carried.viaTo !== null) this.previousLayer = layerOf(before);
    this.lastLayer = layerOf(trace);
    this.release();
    this.change(next, trace.end ? null : trace.id);
    if (trace.end) this.select(trace.id);
    // Until the pointer moves, there is nothing after it.
    else if (carried.viaTo === null) this.pointer.set(at!);
  }

  /** The others as they are on screen: one that is drawn can move them to make room. */
  private settled(): State {
    const { traces, ...state } = this.state();
    const drawn = new Map(this.drawn().map((one) => [one.trace.id, one]));
    return { ...state, traces: traces.map((trace) => {
      const one = drawn.get(trace.id);
      if (!one?.measured || trace.id === state.drawing || trace.fixed || isPlaced(one.shape, one.measured)) return trace;
      return placed({ from: trace, trace, carried: null, shape: one.shape, paths: one.paths, measured: one.measured });
    }) };
  }

  /** What is on screen stays as it is, when nothing is being drawn. */
  hold(): void {
    const next = this.settled();
    if (next.traces.some((trace, i) => trace !== this.state().traces[i])) this.history.amend(next, true);
  }

  /** Leaves it here, or at a place. */
  finish(end: string | null = null): void {
    const trace = this.stateTrace();
    if (!trace) return;
    if (!end && !trace.stops.length) return this.cancel();
    this.lastLayer = layerOf(trace);
    this.release();
    this.change(this.with({ ...trace, end }), null);
    this.select(trace.id);
  }

  select(id: number | null, section = ''): void {
    this.selectedId.set(id);
    this.sectionId.set(section);
  }

  /** Forgets the vias of the pointer, or all of what is being drawn. */
  cancel(): void {
    if (this.viaTo() !== null) return this.viaTo.set(null);
    const { traces, drawing } = this.state();
    if (drawing === null) return this.select(null);
    this.release();
    const last = traces.find(({ id }) => id === drawing)?.stops.at(-1);
    this.change(tracesWithout(traces, drawing, last && { points: [last.at, last.at], heading: null }), null);
  }

  /** The last step of what is drawn, or of what is selected. */
  back(): void {
    if (this.viaTo() !== null) return this.viaTo.set(null);
    const trace = this.stateTrace() ?? this.selected()?.trace;
    if (!trace) return;
    if (trace.fixed || (!trace.end && !trace.stops.length)) return this.remove(trace.id);
    const next = trace.end ? { ...trace, end: null } : { ...trace, stops: trace.stops.slice(0, -1) };
    if (trace.id === TAKEN) this.take(next, '', true);
    else this.change(this.with(next), trace.id);
  }

  resume(id: number): void {
    this.release();
    if (id === TAKEN) this.take(this.taken()!.trace, '', true);
    else this.change(this.state().traces, id);
  }

  /** Vias to this layer, or a start on it if nothing is drawn yet. In a trace of one layer, all of it. */
  useLayer(layer: number): void {
    const trace = this.selected()?.trace;
    if (!trace) return;
    const isDrawing = !!this.drawing();
    const current = this.stateTrace() ?? trace;
    if (isDrawing && current.stops.length) return layer === layerOf(current) ? this.viaTo.set(null) : this.carry(this.takeVias() ?? current, layer);
    if (this.places().get(trace.start)!.layers.includes(layer)) {
      this.viaTo.set(null);
      this.lastLayer = layer;
      this.edit({ ...current, layer });
    } else if (isDrawing) this.viaTo.set(layer);
  }

  /** Those useLayer can use now. */
  readonly choices = computed(() => {
    const selected = this.selected();
    if (!selected || selected.trace.fixed) return [];
    if (this.drawing()) return this.layers();
    const { trace } = selected;
    if (trace.stops.some(({ layer }) => layer !== undefined)) return [];
    const [start, end] = [this.places().get(trace.start)!.layers, trace.end ? (this.places().get(trace.end)?.layers ?? [trace.layer]) : this.layers()];
    return start.filter((layer) => end.includes(layer));
  });

  /** Vias to this layer at the pointer, or none if it is the one the trace is in. */
  private carry(trace: Trace, layer: number | null): void {
    this.viaTo.set(layer === layerOf(trace) ? null : layer);
  }

  /** Takes back the vias that were just placed, for the pointer to carry them again. Null if it is not at them. */
  private takeVias(): Trace | null {
    const [trace, at] = [this.stateTrace(), this.pointer()];
    const last = trace?.stops.at(-1);
    if (!trace || last?.layer === undefined || this.viaTo() !== null) return null;
    const { via } = measuresOf(this.places().get(trace.start)!.pair.rules, trace.base, this.state().sizes[trace.nets.join()]);
    if (at && distance(at, last.at) > via * AT_VIAS) return null;
    const next = { ...trace, stops: trace.stops.slice(0, -1) };
    this.change(this.with(next), trace.id);
    this.pointer.set(at ?? last.at);
    return next;
  }

  /** The vias of the V key: to the layer of the pads at the other end, or the one it comes from. Again, or at vias just placed, to the next one. */
  toggleVia(): void {
    const placed = this.stateTrace()?.stops.at(-1)?.layer;
    const taken = this.takeVias();
    const trace = taken ?? this.stateTrace();
    if (!trace) return;
    const [now, layers, pending] = [layerOf(trace), this.layers(), taken ? placed! : this.viaTo()];
    const others = layers.filter((layer) => layer !== now);
    if (!others.length) return;
    const needed = this.elsewhere().find((end) => !end.layers.includes(now))?.layers[0];
    const wanted = [needed, this.previousLayer, now === layers[0] ? layers.at(-1) : layers[0]].find((layer) => layer !== undefined && layer !== null && others.includes(layer))!;
    const order = [wanted, ...others.filter((layer) => layer !== wanted)];
    this.viaTo.set(pending === null ? wanted : (order[order.indexOf(pending) + 1] ?? null));
  }

  /** The next way to leave the pads. */
  nextStyle(): void {
    const trace = this.stateTrace() ?? this.selected()?.trace;
    if (trace && !trace.fixed) this.edit({ ...trace, held: undefined, style: STYLES[(STYLES.indexOf(trace.style ?? '') + 1) % STYLES.length] });
  }

  moveStop(id: number, index: number, at: Point): void {
    const trace = this.traceOf(id);
    if (trace) this.edit({ ...trace, stops: trace.stops.map((stop, i): Stop => (i === index ? { at, layer: stop.layer } : stop)) }, `move-${id}-${index}`);
  }

  /** A new corner in a leg, and its number among the stops. */
  addStop(id: number, leg: number, order: number, at: Point): number {
    const trace = this.traceOf(id)!;
    const index = orderIn(trace, leg, order);
    this.edit({ ...trace, stops: [...trace.stops.slice(0, index), { at }, ...trace.stops.slice(index)] }, `move-${id}-${index}`);
    return index;
  }

  /** What a drag from there would move, in N and P. With 'isSingle', only one of them out of the pads. */
  pieceAt(drawn: Drawn, leg: number, at: Point, isSingle = false): Moved['held'] | null {
    const { trace, paths, measures, shape } = drawn;
    const [path, { layer, source }] = [paths[leg], shape.legs[leg]];
    if (trace.fixed || !path || this.isRedrawn(drawn, leg, source)) return null;
    const pitch = measures.width(layer) + measures.gap(layer);
    const exit = isAlone(trace, shape) ? null : exitAt(path, pitch, at, isLooseLeg(trace, shape, leg));
    if (exit && isSingle) return heldAlone(exit);
    const beside = exit && !isFacing(exit) ? besideOf(exit) : null;
    if (exit) return beside?.middle === exit.pair.middle ? heldBy(beside) : heldWith(exit);
    const grip = isAlone(trace, shape) ? null : gripOf(path, pitch, at, false, this.splitsIn(drawn, leg).map((split) => split.at));
    if (grip) return heldBy(grip);
    return trace.end ? heldAlone(singleAt(path, 0, at)) : null;
  }

  /** The ones on a leg, as it is on screen. */
  private splitsIn(drawn: Drawn, leg: number): Split[] {
    return this.placedSplits(drawn, leg).map(({ split }) => split);
  }

  private placedSplits({ trace, pair, paths, shape, measures }: Drawn, leg: number): { split: Split; at: Point; heading: Point }[] {
    const [path, { layer }, nets] = [paths[leg], shape.legs[leg], pair.nets.join()];
    const own = this.state().splits.filter((split) => split.nets === nets && split.layer === layer);
    if (!own.length || !path || trace.fixed) return [];
    return cutsOn(path, measures.width(layer) + measures.gap(layer), own.map(({ at }) => at))
      .map(({ cut, at, heading }) => ({ split: own.find((split) => split.at === cut)!, at, heading }));
  }

  /** A line across both tracks at each split of a pair. */
  splitLines(drawn: Drawn): [Point, Point][] {
    return drawn.shape.legs.flatMap(({ layer }, leg) => {
      const far = drawn.measures.width(layer) * 1.25 + drawn.measures.gap(layer) / 2;
      return this.placedSplits(drawn, leg).map(({ at: [x, y], heading: [dx, dy] }): [Point, Point] => [[x - dy * far, y + dx * far], [x + dy * far, y - dx * far]]);
    });
  }

  splittingAt(drawn: Drawn, leg: number, at: Point, reach: number): Splitting {
    const { trace, pair, paths, shape, measures } = drawn;
    const [path, { layer, source }] = [paths[leg], shape.legs[leg]];
    if (trace.fixed) return { split: null, why: 'Suggested route', near: null };
    if (isAlone(trace, shape)) return { split: null, why: 'Not side by side', near: null };
    if (!path || this.isRedrawn(drawn, leg, source)) return { split: null, why: 'Move it once first', near: null };
    const pitch = measures.width(layer) + measures.gap(layer);
    const own = this.splitsIn(drawn, leg);
    const near = own.filter((split) => distance(split.at, at) < Math.max(reach, pitch)).sort((a, b) => distance(a.at, at) - distance(b.at, at))[0] ?? null;
    const isLoose = isLooseLeg(trace, shape, leg);
    const found = cutAt(path, pitch, at, isLoose, own.map((split) => split.at));
    return typeof found === 'string' ? { split: null, why: found, near } : { split: { nets: pair.nets.join(), layer, at: found }, why: '', near };
  }

  addSplit(split: Split): void {
    const state = this.state();
    this.history.change({ ...state, splits: [...state.splits, split] });
  }

  removeSplit(split: Split): void {
    const state = this.state();
    this.history.change({ ...state, splits: state.splits.filter((one) => one !== split) });
  }

  /** The splits without those of a pair that goes away. */
  private splitsWithout(drawn: Drawn | null | undefined): Split[] {
    const own = drawn ? drawn.shape.legs.flatMap((_, leg) => this.splitsIn(drawn, leg)) : [];
    return this.state().splits.filter((split) => !own.includes(split));
  }

  /** Holds the straight piece there. Null if there is none: N and P do not go side by side in what is left half way. */
  grab(drawn: Drawn, leg: number, at: Point, isSingle = false): Held | null {
    const { pair, shape, paths } = drawn;
    const own = this.traceOf(drawn.trace.id);
    const start = own && this.places().get(own.start);
    if (!own || !start || own.fixed) return null;
    let via = 0;
    const trace: Trace = {
      ...own,
      stops: own.stops.map((stop) => (stop.layer === undefined ? stop : { ...stop, across: turnOf(shape.vias[via++]) })),
    };
    const measures = measuresOf(pair.rules, trace.base, this.state().sizes[pair.nets.join()]);
    const end = trace.end === null ? null : this.endOf(trace.end, new Map(this.drawn().map((one) => [one.trace.id, one])));
    const asked = shapeOf({ ...trace, kept: undefined }, start, end, measures, pair.rules).legs[leg];
    const { layer } = asked;
    const isRedrawn = this.isRedrawn(drawn, leg, asked.source);
    const path = isRedrawn ? asked.options.at(0)?.paths : paths[leg];
    const isLoose = !end && isLooseLeg({ end: null }, shape, leg);
    const pitch = isRedrawn ? measures.width(layer) + measures.gap(layer) : drawn.measures.width(layer) + drawn.measures.gap(layer);
    const splits = isRedrawn ? [] : this.splitsIn(drawn, leg);
    const vias = asked.source ? shape.vias.flatMap(({ points }) => points.map((point): Obstacle => ({ points: [point, point], keep: measures.via / 2 }))) : [];
    const obstacles = path ? obstaclesOf({ paths: path }, [...this.copperOf(layer), ...vias], measures.width(layer) / 2 + pair.rules.clearance) : [];
    const exit = path && !isAlone(trace, shape) ? exitAt(path, pitch, at, isLoose) ?? (isSingle || splits.length ? null : turnAt(path, pitch, at, isLoose, obstacles)) : null;
    const beside = exit && !isSingle && !isFacing(exit) ? besideOf(exit) : null;
    const grip = exit?.pair ?? ((path && !isAlone(trace, shape) && gripOf(path, pitch, at, isLoose, splits.map((split) => split.at))) || null);
    if (!path || (!grip && isLoose)) return null;
    const corners = cornersOf(trace, leg);
    const [before, after] = [grip?.isBefore ? orderOf(path[0], corners, grip.middle[0]) : 0, grip?.isAfter ? orderOf(path[0], corners, grip.middle.at(-1)!) : corners.length];
    const arranged = endsOf(path).map((end) => !!trace.arranged?.some((at) => isSame(at, end))) as [boolean, boolean];
    return {
      id: own.id, grip: grip && { ...(beside ?? grip), obstacles, arranged }, single: singleAt(path, pitch, at), exit: beside ? null : exit, isSingle, obstacles, isLoose, trace, leg: asked,
      first: orderIn(trace, leg, before), count: after - before, before: after - before, isMoved: false, splits,
    };
  }

  /** Moves it from one point to another, all in one step. Returns what is held now. */
  drag(held: Held, from: Point, to: Point, reach: number): { held: Held; piece: Moved['held'] } | null {
    const found = this.shift(held, from, to, reach);
    return found && this.reshape(held, found, !held.grip);
  }

  private shift({ exit, grip, single, isSingle, obstacles, ways }: Held, from: Point, to: Point, reach: number): Moved | null {
    if (exit) return isSingle ? exitMoved(exit, from, to, reach) : exitsMoved(exit, from, to, reach, obstacles, ways);
    return grip ? moved(grip, from, to, reach, ways) : movedAlone(single, from, to, reach);
  }

  /** Takes N and P away from each other in a leg, or puts them together if they were on their own. */
  partingAt(drawn: Drawn, leg: number, at: Point): Parting {
    const held = this.grab(drawn, leg, at);
    if (!held) return { isApart: false, change: null, why: 'Not from here' };
    const { grip, single, obstacles, isLoose, trace } = held;
    const isApart = !grip;
    const refused = (why: string): Parting => ({ isApart, change: null, why });
    if (isLoose) return refused('Not at the pads yet');
    if (!isApart && single.paths.some((path) => distance(path[0], path.at(-1)!) > APART_MM)) return refused('Too long');
    const found = isApart ? togetherAt(single, obstacles) : apartOf(single.paths, single.pitch, obstacles);
    if (!found) return refused('Does not fit');
    const count = cornersOf(trace, leg).length;
    return { isApart, change: () => void this.reshape({ ...held, exit: null, first: orderIn(trace, leg, 0), count, before: count }, found, !isApart), why: '' };
  }

  /** Leaves what is held like that. */
  private reshape(held: Held, found: Moved, isAlone: boolean): { held: Held; piece: Moved['held'] } | null {
    const own = held.isMoved ? this.traceOf(held.id) : held.trace;
    if (!own) return null;
    const stopsWith = (stops: readonly Stop[], count: number) => [...stops.slice(0, held.first), ...found.corners.map((at): Stop => ({ at })), ...stops.slice(held.first + count)];
    const stops = stopsWith(own.stops, held.count);
    // Without what was drawn from its loose end, which goes on from the piece.
    const all = cornersOf({ ...held.trace, stops: stopsWith(held.trace.stops, held.before) }, this.legAt(own, held.first));
    // The other legs stay as they were.
    const isApart = isAlone || (!!held.trace.isApart && stops.some(({ layer }) => layer !== undefined));
    const next: Trace = { ...own, stops, isApart, arranged: arrangedAfter(held, found), held: { ...held.trace.held, [sourceOf(held.leg, all, held.isLoose)]: found.paths } };
    // A split that was used is a corner now. It comes back if the piece does.
    const { splits: used, single: { pitch } } = held;
    const left = cutsOn(found.paths, pitch, used.map((split) => split.at)).map(({ cut }) => cut);
    const splits = this.state().splits.filter((split) => !used.includes(split)).concat(used.filter((split) => left.includes(split.at)));
    if (held.isMoved) this.history.amend({ ...this.state(), traces: this.with(next), splits });
    else {
      this.edit(next);
      if (used.length) this.history.amend({ ...this.state(), splits });
    }
    return { held: { ...held, id: held.isMoved ? held.id : this.lastEdited(own.id), count: found.corners.length, isMoved: true, ways: found.ways }, piece: found.held };
  }

  /** The leg of a stop, by its number. */
  private legAt({ stops }: Trace, index: number): number {
    return stops.slice(0, index).filter(({ layer }) => layer !== undefined).length;
  }

  /** A routed pair gets its number with its first change. */
  private lastEdited(id: number): number {
    return id === TAKEN ? this.selectedId()! : id;
  }

  /** Whether a leg is still as on the board, and has to be drawn again with straight tracks to change it. */
  private isRedrawn({ trace, pair, paths }: Drawn, leg: number, source?: string): boolean {
    const route = this.known().get(trace.replaces ?? '')?.route;
    return !!route && isRough(route, pair) && (trace.id === TAKEN || (!!source && paths[leg] === trace.kept?.[source]));
  }

  cornersOf(id: number, leg: number): Point[] {
    return cornersOf(this.traceOf(id)!, leg);
  }

  /** Whether it could: the trace may need those vias. */
  dropStop(id: number, index: number): boolean {
    const trace = this.traceOf(id);
    if (!trace) return true;
    const next = withoutStop(trace, index, trace.end ? (this.places().get(trace.end) ?? this.tips().find(({ key }) => key === trace.end))?.layers ?? null : null);
    if (!next) return false;
    if (!next.end && !next.stops.length) this.remove(id);
    else this.edit(next);
    return true;
  }

  /** Takes the place of the routed pair that is selected, in one step with the change that asked for it. */
  private take(trace: Trace, key: string, goesOn = false): void {
    const { shape, paths } = this.taken()!;
    const id = this.nextId();
    // It stays on screen until it is measured with its change.
    const measured: Measured = { picks: shape.legs.map(() => 0), ways: shape.legs.map(() => null), clashes: [], grounds: [], without_ground: 0 };
    this.seen.update((seen) => new Map(seen).set(id, { from: trace, trace, carried: null, shape, paths, measured }));
    const { tip } = this.known().get(trace.replaces!)!;
    const { traces } = this.state();
    // What was drawn from its loose end is part of it now, and what ended there ends at it.
    const next = tip && !trace.end ? traces.find(({ start }) => start === tip) : undefined;
    const whole = next && !next.fixed ? { ...trace, id, stops: [...endingOn(trace.stops, next.layer), ...next.stops], end: next.end } : { ...trace, id };
    const others = traces.filter((one) => one !== next || next?.fixed).map((one) => (tip && one.end === tip ? { ...one, end: `${TIP}${id}` } : one));
    this.change([...others, whole], goesOn ? id : null, key.replace(`-${TAKEN}-`, `-${id}-`));
    this.select(id, trace.replaces);
  }

  /** The routed pair will be deleted from the board, or not. */
  setGone(id: string, isGone: boolean): void {
    const { gone, ...state } = this.state();
    this.history.change({ ...state, gone: [...gone.filter((one) => one !== id), ...(isGone ? [id] : [])] });
  }

  /** Leaves on the board what a trace was going to take the place of. */
  giveBack(id: number): void {
    this.remove(id, false);
  }

  /** Leaves every routed pair as it is on the board, in one step. What is new stays. Returns how many it leaves. */
  giveAllBack(): number {
    const { traces, drawing, sizes } = this.state();
    const count = this.removed().length;
    if (!count) return 0;
    const over = traces.filter((trace) => this.isChange(trace)).map(({ id }) => id);
    const tips = new Map(this.tips().map((tip) => [tip.key, tip]));
    const left = traces.filter(({ id }) => !over.includes(id)).map((trace) => (over.some((id) => trace.end === `${TIP}${id}`) ? leftAt(trace, tips.get(trace.end!)) : trace));
    this.release();
    this.select(null);
    this.history.change({ traces: left, drawing: drawing !== null && over.includes(drawing) ? null : drawing, sizes, gone: [], splits: this.state().splits });
    return count;
  }

  /** Whether the routed pair it takes the place of was changed or deleted in KiCad. */
  private isStale({ replaces }: Trace): boolean {
    return !!replaces && !this.known().has(replaces);
  }

  /** Takes away what KiCad already decided: changes of what is not there anymore, and what was routed there. Returns how many. */
  forget(): number {
    const { traces, drawing, ...state } = this.state();
    const isOver = (trace: Trace) => this.isStale(trace) || (!this.isChange(trace) && !!trace.end && this.areJoined(trace.start, trace.end));
    const over = traces.filter(isOver);
    if (!over.length) return 0;
    const ids = over.map(({ id }) => id);
    if (drawing !== null && ids.includes(drawing)) this.release();
    // It is not a step to undo: it would bring back what is not there.
    this.history.amend({
      ...state, drawing: drawing !== null && ids.includes(drawing) ? null : drawing,
      traces: traces.filter(({ id }) => !ids.includes(id)).map((trace) => (trace.end?.startsWith(TIP) && ids.includes(+trace.end.slice(1)) ? { ...trace, end: null } : trace)),
    });
    return over.length;
  }

  isChange({ replaces }: Trace): boolean {
    return !!replaces && this.known().has(replaces);
  }

  /** What takes the place of a routed pair takes it along, unless it is only given back. */
  remove(id: number, isGone = true): void {
    if (id === TAKEN) return this.setGone(this.section()!.id, true);
    const { traces, drawing, sizes, gone } = this.state();
    const replaces = this.traceOf(id)?.replaces;
    const splits = this.splitsWithout(this.drawn().find(({ trace }) => trace.id === id));
    // What ended at it is left half way there.
    const tip = this.tips().find(({ key }) => key === `${TIP}${id}`);
    const left = tracesWithout(traces, id, tip);
    if (drawing === id) this.release();
    this.select(null, replaces);
    this.history.change({ traces: left, drawing: drawing === id ? null : drawing, sizes, gone: replaces && isGone ? [...gone, replaces] : gone, splits });
  }

  /** The board stays as it is. */
  clear(): void {
    this.release();
    this.select(null);
    this.history.change({ traces: [], drawing: null, sizes: this.state().sizes, gone: [], splits: [] });
  }

  /** A suggested route, in place of what joined the same ends. */
  addRoute(start: string, end: string, layer: number, width: number, paths: [Point[], Point[]]): void {
    const { traces } = this.state();
    const id = this.nextId();
    const ends = [start, end].sort().join();
    const old = traces.filter((trace) => [trace.start, trace.end].sort().join() === ends);
    const replaces = old.find((trace) => trace.replaces)?.replaces;
    this.change([...traces.filter((trace) => !old.includes(trace)), { id, nets: this.places().get(start)!.pair.nets, start, layer, stops: [], end, fixed: { width, paths }, replaces }], null);
    this.select(id);
  }

  /** Of the pair, or of a trace that came from the board with its own. */
  size(nets: readonly string[], change: (sizes: Sizes) => Sizes): void {
    const trace = this.selected()?.trace;
    const own = trace?.base && (trace.id === TAKEN ? trace : this.traceOf(trace.id));
    if (own) return this.edit({ ...own, base: change(own.base!) }, `size-${own.id}-`);
    const { sizes, ...state } = this.state();
    const key = nets.join();
    this.history.change({ ...state, sizes: { ...sizes, [key]: change(sizes[key] ?? { layers: {} }) } }, `size-${key}`);
  }

  undo(): void {
    this.release();
    this.history.undo();
  }

  redo(): void {
    this.release();
    this.history.redo();
  }

  /** Everything is on the board now. The sizes stay for what is drawn next. */
  placed(): void {
    this.reset({ sizes: this.state().sizes });
  }

  reset(state: Partial<State> = {}): void {
    this.release();
    this.select(null);
    this.shapes.clear();
    this.seen.set(new Map());
    this.openings.set(new Map());
    this.turns.set(new Map());
    this.history.reset({ ...EMPTY, ...state });
  }

  setMeasured(drawn: readonly Pick<Asked, 'trace' | 'asked' | 'from' | 'carried'>[], results: readonly Measured[]): void {
    const next = new WeakMap<Shape, Measured>();
    for (const { asked } of this.drawn()) {
      const known = this.measured().get(asked);
      if (known) next.set(asked, known);
    }
    drawn.forEach(({ asked }, i) => next.set(asked, results[i]));
    this.measured.set(next);
    this.seen.set(new Map(drawn.map(({ asked, trace, from, carried }, i) => [trace.id, { from, trace, carried, shape: asked, paths: pathsOf(asked, results[i]), measured: results[i] }])));
  }

  /** What is sent to be measured, with what it comes from: it can change before the answer. */
  toMeasure(): Asked[] {
    const [live, { traces, drawing }] = [new Map(this.live().map((trace) => [trace.id, trace])), this.state()];
    return this.drawn().map((one) => {
      const id = one.trace.id;
      return { ...one, trace: live.get(id)!, from: traces.find((trace) => trace.id === id)!, carried: id === drawing ? this.carried() : null };
    });
  }

  /** The one that is drawn, without the pointer. */
  private stateTrace(): Trace | null {
    const { traces, drawing } = this.state();
    return traces.find(({ id }) => id === drawing) ?? null;
  }

  private traceOf(id: number): Trace | undefined {
    return id === TAKEN ? this.taken()?.trace : this.state().traces.find((trace) => trace.id === id);
  }

  private nextId(): number {
    const id = Math.max(TAKEN, ...this.state().traces.flatMap(({ id, end }) => (end?.startsWith(TIP) ? [id, +end.slice(TIP.length)] : [id]))) + 1;
    // It may have been of a trace that was deleted.
    this.seen.update((seen) => new Map([...seen].filter(([known]) => known !== id)));
    this.turns.update((turns) => new Map([...turns].filter(([known]) => known !== id)));
    return id;
  }

  private with(trace: Trace): Trace[] {
    return this.state().traces.map((one) => (one.id === trace.id ? trace : one));
  }

  private edit(trace: Trace, key = ''): void {
    if (trace.id === TAKEN) this.take(trace, key);
    else this.change(this.with(trace), this.state().drawing, key);
  }

  private change(traces: Trace[], drawing: number | null, key = ''): void {
    this.history.change({ ...this.state(), traces, drawing }, key);
  }

  private release(): void {
    this.pointer.set(null);
    this.over.set(null);
    this.viaTo.set(null);
  }

  private endOf(key: string, found: Map<number, Drawn>): Ends | null {
    if (!key.startsWith(TIP)) return this.places().get(key) ?? null;
    const other = found.get(+key.slice(1));
    return other && !other.trace.end && other.trace.id !== this.state().drawing ? tipOf(other.shape, other.paths) : null;
  }

  private areJoined(a: string, b: string): boolean {
    const [one, other] = [a, b].map((key) => this.placeData().get(key));
    return !!one && !!other && one.parts.some((part, net) => part === other.parts[net]);
  }

  private statusOf(pair: BoardPair, link: Link): Status {
    const root = this.joints();
    const [a, b] = link.places.map((at) => keyOf(pair.places[at]));
    if (root(a) === root(b)) return 'done';
    return this.drawn().some(({ trace }) => !trace.end && (trace.start === a || trace.start === b)) ? 'half' : '';
  }
}

/** Of N in a leg. */
const endsOf = ([n]: readonly [Point[], Point[]]) => [n[0], n[n.length - 1]];
const isSame = (one: Point, other: Point) => distance(one, other) < SAME_MM;

/** The ways out that the user arranged: the one that is held counts, and one that had to change does not anymore. */
function arrangedAfter({ exit, trace: { arranged = [] } }: Held, { paths, ways }: Moved): Point[] {
  const ends = endsOf(paths);
  const left = arranged.filter((at) => !ways?.some((way, i) => way && !isAsItWas(way) && isSame(at, ends[i])));
  const own = exit && ends[exit.isEnd ? 1 : 0];
  return own && !left.some((at) => isSame(at, own)) ? [...left, own] : left;
}

/** Whether each track moves without the other one, even if they are side by side. With several legs, only some may be so. */
function isAlone({ isApart, end }: Trace, { legs }: Shape): boolean {
  return !!isApart && !!end && legs.length === 1;
}

/** Whether it is left half way there. If it ends in vias, those stay in their place. */
function isLooseLeg({ end }: Pick<Trace, 'end'>, { legs, vias }: Shape, leg: number): boolean {
  return end === null && leg === legs.length - 1 && !vias[leg];
}

/** If they end in vias, those lead to this layer. */
function endingOn(stops: readonly Stop[], layer: number): Stop[] {
  return stops.map((stop, i) => (i === stops.length - 1 && stop.layer !== undefined ? { ...stop, layer } : stop));
}

/** What ended at it is left half way there. */
function tracesWithout(traces: readonly Trace[], id: number, tip?: Ends): Trace[] {
  return traces.filter((trace) => trace.id !== id).map((trace) => (trace.end === `${TIP}${id}` ? leftAt(trace, tip) : trace));
}

/** Half way, where what it ended at was. */
function leftAt(trace: Trace, tip?: Ends): Trace {
  return { ...trace, end: null, stops: tip ? [...trace.stops, { at: middleOf(tip.points) }] : trace.stops };
}

function openingKey({ points, heading }: Ends, layer: number, { width, gap }: Measures): string {
  return JSON.stringify([points, heading, layer, width(layer), gap(layer)]);
}
