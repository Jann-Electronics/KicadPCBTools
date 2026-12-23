import { computed, signal } from '@angular/core';

import { distance, Point } from '../../core/geometry';
import { History } from '../../core/history';
import { aligned, openingsOf, placeAt } from './draw';
import { BoardPair, Ends, Link, linksOf, middleOf, nameOf, Place } from './pairs';
import { BoardSection, Taken, TAKEN, takenOf } from './sections';
import { STYLES, cornersOf, couplesOf, layerOf, Measures, measuresOf, orderIn, Shape, sourceOf, shapeOf, Sizes, Stop, tipOf, Trace, turnOf, withoutStop } from './trace';

/** What undo goes through. */
export interface State {
  traces: Trace[];
  /** The one being drawn. */
  drawing: number | null;
  /** By pair. */
  sizes: Record<string, Sizes>;
  /** The routed pairs to delete. */
  gone: string[];
}

/** Where a trace can start or end. */
export interface Target extends Ends {
  key: string;
  label: string;
  layers: number[];
  pair: BoardPair;
}

/** What the plugin measured: the option of each leg, and what it is too close to. */
export interface Measured {
  picks: number[];
  /** The paths of each leg that goes around something. */
  ways: ([Point[], Point[]] | null)[];
  /** Whether N and P go on their own somewhere. */
  is_apart?: boolean;
  /** Whether it only gets closer to its last pads: there is no way without a detour. */
  is_far?: boolean;
  clashes: { what: string; parts: Point[][]; spots: Point[] }[];
  grounds: Point[];
  without_ground: number;
}

/** What the pointer adds to the one being drawn. */
interface Carried {
  at: Point;
  over: string | null;
  viaTo: number | null;
}

/** A trace as it was measured. It is the only thing that is drawn, and what a click places. */
interface Frame {
  /** The trace in the state it comes from, and with the pointer. */
  from: Trace;
  trace: Trace;
  carried: Carried | null;
  shape: Shape;
  paths: ([Point[], Point[]] | null)[];
  measured: Measured;
}

export interface Drawn {
  trace: Trace;
  pair: BoardPair;
  measures: Measures;
  /** What is on screen: the last thing measured, or what is already placed. */
  shape: Shape;
  /** Of N and P in each leg; null while there is nothing to draw. */
  paths: ([Point[], Point[]] | null)[];
  /** What it is now, to be measured. */
  asked: Shape;
  /** Null until it is measured as it is now. */
  measured: Measured | null;
  /** The last thing measured, maybe before its last change. */
  seen: Measured | null;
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

export type Status = '' | 'half' | 'done';

const EMPTY: State = { traces: [], drawing: null, sizes: {}, gone: [] };
/** The end of a trace that is left half way. */
const TIP = '~';
const MANY_AHEAD = 4;

/** Everything the user has drawn and is not on the board yet. */
export class Sketch {
  readonly pairs = signal<BoardPair[]>([]);
  /** Front to back. */
  readonly layers = signal<number[]>([]);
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

  /** With what the pointer adds to the one being drawn. */
  private readonly live = computed(() => {
    const { traces, drawing } = this.state();
    const [pointer, over, viaTo] = [this.pointer(), this.over(), this.viaTo()];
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
        known = { given, shape: shapeOf(trace, start, end, measures, pair.rules, seen && { forms: formsOf(seen), turns: seen.shape.vias.map(turnOf) }, free) };
        this.shapes.set(trace.id, known);
      }
      const { shape: asked } = known;
      const measured = this.measured().get(asked) ?? null;
      const stays = asked.legs.map(({ around, isHeld, options }) => (!around || isHeld ? (options.at(0)?.paths ?? null) : (around.head ?? null)));
      const isSettled = asked.legs.every(({ around, isHeld }) => !around || isHeld);
      // One from before the last click would take back what it placed.
      const shown = !measured && !isSettled && seen && (trace.id !== this.state().drawing || seen.from === this.stateTrace()) ? seen : null;
      const shape = shown?.shape ?? asked;
      const paths = measured ? pathsOf(asked, measured) : (shown?.paths ?? stays);
      found.set(trace.id, { trace: end ? trace : { ...trace, end: null }, pair, measures, shape, paths, asked, measured, seen: measured ?? seen?.measured ?? null });
    }
    return live.map(({ id }) => found.get(id)).filter((one) => !!one);
  });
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
    const at = this.pointer();
    return at && { at, over: this.viaTo() === null ? (this.over()?.key ?? null) : null, viaTo: this.viaTo() };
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
    this.change(traces.filter(({ id }) => id !== drawing), null);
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
    if (isDrawing && current.stops.length) return this.viaTo.set(layer === layerOf(current) ? null : layer);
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

  /** The vias of the V key: to the layer of the pads at the other end, or the one it comes from. Again, to the next one. */
  toggleVia(): void {
    const trace = this.stateTrace();
    if (!trace) return;
    const [now, layers, pending] = [layerOf(trace), this.layers(), this.viaTo()];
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
    this.history.change({ traces: left, drawing: drawing !== null && over.includes(drawing) ? null : drawing, sizes, gone: [] });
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
    // What ended at it is left half way there.
    const tip = this.tips().find(({ key }) => key === `${TIP}${id}`);
    const left = traces.filter((trace) => trace.id !== id).map((trace) => (trace.end === `${TIP}${id}` ? leftAt(trace, tip) : trace));
    if (drawing === id) this.release();
    this.select(null, replaces);
    this.history.change({ traces: left, drawing: drawing === id ? null : drawing, sizes, gone: replaces && isGone ? [...gone, replaces] : gone });
  }

  /** The board stays as it is. */
  clear(): void {
    this.release();
    this.select(null);
    this.history.change({ traces: [], drawing: null, sizes: this.state().sizes, gone: [] });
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
    const id = Math.max(TAKEN, ...this.state().traces.map((trace) => trace.id)) + 1;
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

/** If they end in vias, those lead to this layer. */
function endingOn(stops: readonly Stop[], layer: number): Stop[] {
  return stops.map((stop, i) => (i === stops.length - 1 && stop.layer !== undefined ? { ...stop, layer } : stop));
}

/** Half way, where what it ended at was. */
function leftAt(trace: Trace, tip?: Ends): Trace {
  return { ...trace, end: null, stops: tip ? [...trace.stops, { at: middleOf(tip.points) }] : trace.stops };
}

function openingKey({ points, heading }: Ends, layer: number, { width, gap }: Measures): string {
  return JSON.stringify([points, heading, layer, width(layer), gap(layer)]);
}

function pathsOf({ legs }: Shape, { ways, picks }: Measured): Frame['paths'] {
  // Without any way, what is already placed stays there.
  return legs.map(({ options, around }, i) => ways[i] ?? (options[picks[i]] ?? options.at(0))?.paths ?? around?.head ?? null);
}

/** The trace with what was measured placed as it is. If it is left half way, its last corner goes to where the pair gets. */
function placed({ trace: drawn, shape, paths, measured }: Frame): Trace {
  if (drawn.fixed) return drawn;
  // Without a way to those pads, it is one more corner on the way there.
  const trace = measured.is_far ? { ...drawn, end: null, stops: [...drawn.stops, { at: middleOf(tipOf(shape, paths)!.points) }] } : drawn;
  const isLoose = !trace.end && trace.stops.length > 0 && trace.stops.at(-1)!.layer === undefined && !!paths.at(-1);
  const tip = isLoose ? middleOf(tipOf(shape, paths)!.points) : null;
  let via = 0;
  const stops = trace.stops.map((stop, i): Stop => {
    if (stop.layer !== undefined) return { ...stop, across: turnOf(shape.vias[via++]) };
    return tip && i === trace.stops.length - 1 && distance(tip, stop.at) > 1e-6 ? { at: tip } : stop;
  });
  const added = shape.legs.flatMap((leg, i) => {
    if (!leg.source || !leg.around || !paths[i]) return [];
    const isLast = tip && i === shape.legs.length - 1;
    return [[isLast ? sourceOf(leg, [...(measured.is_far ? leg.around.stops : leg.around.stops.slice(0, -1)), tip]) : leg.source, paths[i]] as const];
  });
  const isApart = !!measured.is_apart || (!!trace.isApart && shape.legs.some(({ isHeld, around }) => isHeld || around?.head));
  return { ...trace, stops, held: { ...trace.held, ...Object.fromEntries(added) }, isApart };
}

function isPlaced({ legs }: Shape, { ways }: Measured): boolean {
  return legs.every(({ around, isHeld }, i) => !around || (isHeld && !ways[i]));
}

function formsOf({ shape, measured }: { shape: Shape; measured: Measured }): (string | undefined)[] {
  return shape.legs.map(({ options }, i) => (measured.ways[i] ? undefined : options[measured.picks[i]]?.form));
}

export function keyOf(place: Place): string {
  return place.keys.join();
}

function targetOf(place: Place, pair: BoardPair): Target {
  const { points, heading, label, layers } = place;
  return { points, heading, label, layers, pair, key: keyOf(place) };
}
