import { distance, Point } from '../../core/geometry';
import { BLOCKED, Drawing, drawPair } from './draw';
import { along, cross, dot, headingOf, leftOf, minus, opposite } from './lines';
import { Ends, middleOf, PairRules } from './pairs';

/** A corner or, with a layer, a couple of vias to go on there. */
export interface Stop {
  at: Point;
  layer?: number;
  /** From the via of N to that of P, if they stay as they were on the board. */
  across?: Point;
}

/** A pair drawn from a place, which may be left half way. The places are the keys of N and P, joined. */
export interface Trace {
  id: number;
  nets: [string, string];
  start: string;
  layer: number;
  stops: Stop[];
  end: string | null;
  /** A suggested route: it goes as it is. */
  fixed?: { width: number; paths: [Point[], Point[]] };
  /** How it leaves the pads. */
  style?: Style;
  /** The routed pair it takes the place of. */
  replaces?: string;
  /** Its own sizes, which it had on the board. They go before those of the pair. */
  base?: Sizes;
  /** Its legs as they were on the board, by what they would be drawn from. While that does not change, they stay. */
  kept?: Record<string, [Point[], Point[]]>;
  /** The same for what was already placed here, also up to a corner: only what comes after it is drawn again. */
  held?: Record<string, [Point[], Point[]]>;
  /** Whether N and P go on their own somewhere in what is held. */
  isApart?: boolean;
  /** The pads and vias of N whose ways out the user arranged, for them to stay when the piece after them moves. */
  arranged?: Point[];
}

export type Style = '' | 'diagonal' | 'straight';
export const STYLES: Style[] = ['', 'diagonal', 'straight'];

/** What was typed for a pair instead of the values of its net class. */
export interface Sizes {
  layers: Record<number, { width?: number; gap?: number }>;
  via?: number;
  drill?: number;
  ground?: boolean;
}

/** The sizes in use. */
export interface Measures {
  width: (layer: number) => number;
  gap: (layer: number) => number;
  via: number;
  drill: number;
}

export interface Leg {
  layer: number;
  width: number;
  options: Drawing[];
  /** What it was drawn from. */
  source?: string;
  /** To draw it around what is in the middle: its ends, or only one if it is left half way, and its corners. */
  around?: { first: AroundEnd; second: AroundEnd | null; stops: Point[]; gap: number; style: Style; head?: [Point[], Point[]]; rest?: Point[] };
  /** It stays as it was placed. */
  isHeld?: boolean;
}

interface AroundEnd extends Pick<Ends, 'points' | 'heading'> {
  is_pad: boolean;
}

/** What a trace is on the board. */
export interface Shape {
  legs: Leg[];
  vias: Ends[];
}

const TURNS: Point[] = [[1, 0], [Math.SQRT1_2, Math.SQRT1_2], [0, 1], [-Math.SQRT1_2, Math.SQRT1_2]];
const NO_WAY = 1000;
/** In mm of track: what another way has to save to take the place of the one on screen. */
const STAY = 0.5;
/** In mm of track: what the bends to get to a couple of vias can cost. With more, the pair goes back or around itself. */
const MAX_BENDS = 2.5;
/** How far ahead a couple of vias waits for the pair to have room to open, and the steps to find it. */
const AHEAD_MM = 3;
const STEP_MM = 0.05;
/** How far from the pointer they can go to stay across the pair. */
const ACROSS_MM = 0.8;
/** The cosine of how far the pointer has to turn for them to turn too: more than half a step, for them not to go back and forth. */
const SAME_WAY = Math.cos(Math.PI / 6);
const MAX_KNOWN = 4000;

/** The first of the sizes that has each value wins. */
export function measuresOf(rules: PairRules, ...sizes: (Sizes | undefined)[]): Measures {
  const first = (read: (sizes: Sizes) => number | undefined) => sizes.map((one) => one && read(one)).find((value) => value !== undefined);
  return {
    width: (layer) => first(({ layers }) => layers[layer]?.width) ?? rules.width,
    gap: (layer) => first(({ layers }) => layers[layer]?.gap) ?? rules.gap,
    via: first(({ via }) => via) ?? rules.via,
    drill: first(({ drill }) => drill) ?? rules.drill,
  };
}

/** Where it goes on from the last stop. */
export function layerOf({ layer, stops }: Pick<Trace, 'layer' | 'stops'>): number {
  return stops.reduce((now, stop) => stop.layer ?? now, layer);
}

export function layersOf({ layer, stops }: Pick<Trace, 'layer' | 'stops'>): number[] {
  return [...new Set([layer, ...stops.flatMap((stop) => stop.layer ?? [])])];
}

/** What was on screen before a change: the form of each leg, and from N to P in each couple of vias. */
export interface Seen {
  forms: (string | undefined)[];
  turns: Point[];
  /** For the last couple, to stay across the pair as long as it can be drawn. */
  across?: Point;
}

/** The couples of vias that each change of layer can be, turned every 45 degrees unless it is as it was on the board. */
export function couplesOf(trace: Trace, measures: Measures, rules: PairRules): Ends[][] {
  let now = trace.layer;
  return trace.stops.flatMap(({ at, layer, across }) => {
    if (layer === undefined) return [];
    const [apart, keep] = [viaPitch(measures, rules, [now, layer]), keepOf(measures, rules, [now, layer])];
    now = layer;
    return [(across && Math.hypot(...across) > apart - 1e-3 ? [coupleAt(at, across)] : couplesAt(at, apart)).map((couple) => ({ ...couple, keep }))];
  });
}

/** From N to P for a pair that goes that way, if it was 'turn' when it went the other one. */
function acrossOf(heading: Point, other: Point, turn: Point): Point {
  const left = leftOf(heading);
  return cross(other, turn) < 0 ? left : opposite(left);
}

/** The way a pair goes to a pointer over there, in steps of 45 degrees. */
function wayOf(heading: Point, turn: Point, goes: Point, before?: Point): Point {
  const ways = [...TURNS, ...TURNS.map(opposite)];
  const same = before && ways.find((way) => isAlong(acrossOf(way, heading, turn), before));
  return same && dot(same, goes) >= SAME_WAY ? same : ways.reduce((best, way) => (dot(way, goes) > dot(best, goes) ? way : best));
}

/**
 * Where a couple of vias goes for a pointer there: right at it, or as soon after what is already placed as the pair can open to it.
 * Across the way it goes if that is not far from the pointer, and then 'across' is from N to P. 'before' is how they were.
 */
export function roomFor(from: Ends, at: Point, [now, next]: [number, number], measures: Measures, rules: PairRules, before?: Point): { at: Point; across?: Point } {
  const middle = middleOf(from.points);
  const [pitch, apart, keep] = [measures.width(now) + measures.gap(now), viaPitch(measures, rules, [now, next]), keepOf(measures, rules, [now, next])];
  const fits = (place: Point, turn?: Point) => couplesAt(place, apart).some((couple) => (!turn || isTurned(couple, turn)) && costOf(from, [], { ...couple, keep }, pitch) <= distance(middle, place) + MAX_BENDS
    && (!from.keep || couple.points.every((one) => from.points.every((other) => distance(one, other) >= apart - 1e-4))));
  if (!(pitch > 0)) return { at };
  const goes: Point = distance(middle, at) > 1e-6 ? headingOf(middle, at) : [1, 0];
  const heading = from.heading ? wayOf(from.heading, turnOf(from), distance(middle, at) < 2 * pitch ? from.heading : goes, before) : goes;
  const ahead = dot(minus(at, middle), heading);
  const beside = along(at, heading, -ahead);
  // Always in the same places, for the vias to stay still while they wait.
  const placeFor = (most: number, turn?: Point): Point | null => {
    if (fits(at, turn)) return at;
    for (let step = Math.max(0, Math.ceil(ahead / STEP_MM)); step * STEP_MM <= most; step++) {
      const place = along(beside, heading, step * STEP_MM);
      if (fits(place, turn)) return place;
    }
    return null;
  };
  const across = from.heading ? acrossOf(heading, from.heading, turnOf(from)) : undefined;
  const best = across && placeFor(Math.max(0, ahead) + ACROSS_MM, across);
  return best ? { at: best, across } : { at: placeFor(AHEAD_MM) ?? at };
}

/**
 * The legs between vias. Each couple of vias turns to where the pair goes through it best. What was seen stays if it is almost as good.
 * 'free' says which turns of each couple fit on the board, in the order of couplesOf.
 */
export function shapeOf(trace: Trace, start: Ends, end: Ends | null, measures: Measures, rules: PairRules, seen?: Seen, free: readonly (readonly boolean[])[] = []): Shape {
  if (trace.fixed) return { legs: [{ layer: trace.layer, width: trace.fixed.width, options: [{ paths: trace.fixed.paths, cost: 0 }] }], vias: [] };
  const parts: { layer: number; corners: Point[] }[] = [{ layer: trace.layer, corners: [] }];
  const couples = couplesOf(trace, measures, rules);
  for (const { at, layer } of trace.stops) {
    if (layer === undefined) parts[parts.length - 1].corners.push(at);
    else parts.push({ layer, corners: [] });
  }
  const pitches = parts.map(({ layer }) => measures.width(layer) + measures.gap(layer));
  const nodes: (Ends | null)[][] = [[start], ...couples, [end]];
  const sourceTo = (i: number, from: Ends, count: number, points?: Point[]) => {
    const { layer, corners } = parts[i];
    return JSON.stringify([from.points, corners.slice(0, count), points, layer, measures.width(layer), measures.gap(layer)], rounded);
  };
  /** What is already placed of a leg, up to one of its corners, and what is left. */
  const headOf = (i: number, from: Ends) => {
    const { corners } = parts[i];
    const count = corners.reduce((found, _, at) => (trace.held?.[sourceTo(i, from, at + 1)] ? at + 1 : found), 0);
    if (!count) return null;
    const head = trace.held![sourceTo(i, from, count)];
    return { head, tip: tipOf({ legs: [], vias: [] }, [head])!, rest: corners.slice(count) };
  };
  const costTo = (i: number, from: Ends, to: Ends | null) => {
    const placed = to && headOf(i, from);
    return placed ? costOf(placed.tip, placed.rest, to, pitches[i]) : costOf(from, parts[i].corners, to, pitches[i]);
  };
  // The cheapest way to get to each couple, with the one it comes from.
  let reached = [{ cost: 0, path: [0] }];
  const stayOf = (to: Ends | null, i: number) => {
    if (to && i === couples.length - 1 && isTurned(to, seen?.across)) return MAX_BENDS;
    return to && isTurned(to, seen?.turns[i]) ? STAY : 0;
  };
  parts.forEach((_, i) => {
    reached = nodes[i + 1].map((to, at) => reached
      .map(({ cost, path }, from) => ({ cost: cost + costTo(i, nodes[i][from]!, to) - stayOf(to, i) + (free[i]?.[at] === false ? BLOCKED : 0), path: [...path, at] }))
      .reduce((best, one) => (one.cost < best.cost ? one : best)));
  });
  const path = reached[0].path;
  const forms = seen?.forms.length === parts.length ? seen.forms : [];
  return {
    legs: parts.map(({ layer, corners }, i) => {
      const [from, to] = [nodes[i][path[i]]!, nodes[i + 1][path[i + 1]]];
      const source = sourceTo(i, from, corners.length, to?.points);
      const kept = trace.kept?.[source];
      const leg = { layer, width: measures.width(layer), source };
      // Moving only one track leaves no corner to tell it from what is on the board.
      if (kept && !trace.held?.[source]) return { ...leg, options: [{ paths: kept, cost: 0 }] };
      const around = { first: endOf(from), second: to && endOf(to), stops: corners, gap: measures.gap(layer), style: trace.style ?? '' };
      const whole = trace.held?.[source];
      if (whole) return { ...leg, options: [{ paths: whole, cost: 0 }], around, isHeld: true };
      const placed = headOf(i, from);
      if (!placed) return { ...leg, options: withFirst(draw(from, corners, to, pitches[i]), forms[i]), around };
      const { head, tip, rest } = placed;
      const middle = middleOf(tip.points);
      // The pointer is still where it clicked.
      if (!to && rest.every((at) => distance(at, middle) < pitches[i] / 2)) return { ...leg, options: [{ paths: head, cost: 0 }], around, isHeld: true };
      const options = draw(tip, rest, to, pitches[i]).map((one): Drawing => ({ ...one, paths: [0, 1].map((net) => [...head[net], ...one.paths[net].slice(1)]) as [Point[], Point[]] }));
      return { ...leg, options: withFirst(options, forms[i]), around: { ...around, head, rest } };
    }),
    vias: couples.map((couple, i) => couple[path[i + 1]]),
  };
}

/** Without the noise of the last decimals, which would make two equal ones different. */
const rounded = (_: string, value: unknown) => (typeof value === 'number' ? Math.round(value * 1e6) / 1e6 : value);
/** What a leg would be drawn from with those corners, and without an end if it is left half way. */
export function sourceOf({ source }: Leg, corners: Point[], isLoose: boolean): string {
  const [points, , end, ...rest] = JSON.parse(source!);
  return JSON.stringify([points, corners, isLoose ? null : end, ...rest], rounded);
}

const endOf = ({ points, heading, keep }: Ends): AroundEnd => ({ points, heading, is_pad: !heading && !keep });

/** The option of that form goes first, unless another one is clearly better. */
function withFirst(options: Drawing[], form?: string): Drawing[] {
  const first = form && options.find((one) => one.form === form);
  return first && first.cost <= options[0].cost + STAY ? [first, ...options.filter((one) => one !== first)] : options;
}

export const turnOf = ({ points: [n, p] }: Ends): Point => minus(p, n);
/** Whether it goes that way, however far its vias are. */
function isTurned(couple: Ends, turn?: Point): boolean {
  return !!turn && isAlong(turnOf(couple), turn);
}

const isAlong = (one: Point, other: Point) => distance(headingOf([0, 0], one), headingOf([0, 0], other)) < 1e-3;

/** From the center of a via to a track of the other net. */
function keepOf({ width, via }: Measures, { clearance }: PairRules, layers: number[]): number {
  return (via + Math.max(...layers.map(width))) / 2 + clearance;
}

/** From the center of a via to the other one. Never less than the pair, which then goes straight through. */
function viaPitch({ width, gap, via, drill }: Measures, { via_gap, clearance, hole_to_hole }: PairRules, layers: number[]): number {
  return Math.max(via + Math.max(via_gap, clearance), drill + hole_to_hole, ...layers.map((layer) => width(layer) + gap(layer)));
}

const known = new Map<string, Drawing[]>();
const numbers = new WeakMap<readonly boolean[], number>();
let count = 0;

function numberOf(open?: readonly boolean[]): number {
  if (!open) return 0;
  if (!numbers.has(open)) numbers.set(open, ++count);
  return numbers.get(open)!;
}

function draw(start: Ends, corners: Point[], end: Ends | null, pitch: number, isVaried = true): Drawing[] {
  // Without anything after the vias there is nothing to draw yet.
  if (!corners.length && !end) return [];
  const key = JSON.stringify([start.points, start.heading, start.keep, numberOf(start.open), corners, end?.points, end?.heading, end?.keep, numberOf(end?.open), pitch, isVaried]);
  if (!known.has(key)) {
    if (known.size > MAX_KNOWN) known.clear();
    known.set(key, pitch > 0 ? drawPair(start, corners, end, pitch, isVaried) : []);
  }
  return known.get(key)!;
}

function costOf(start: Ends, corners: Point[], end: Ends | null, pitch: number): number {
  if (!corners.length && !end) return 0;
  return draw(start, corners, end, pitch, false)[0]?.cost ?? NO_WAY;
}

/** Two vias around a point, turned every 45 degrees, with N at each side. */
function couplesAt(at: Point, apart: number): Ends[] {
  return TURNS.flatMap(([dx, dy]) => [apart, -apart].map((r) => coupleAt(at, [-dx * r, -dy * r])));
}

function coupleAt([x, y]: Point, [dx, dy]: Point): Ends {
  return { points: [[x - dx / 2, y - dy / 2], [x + dx / 2, y + dy / 2]], heading: null };
}

/** Where a trace left half way ends: its vias or the tips of its tracks. */
export function tipOf({ vias }: Shape, paths: readonly ([Point[], Point[]] | null)[]): Ends | null {
  const last = paths[paths.length - 1];
  if (!last) return vias[vias.length - 1] ?? null;
  const [a, b] = last[0].slice(-2);
  return { points: [last[0][last[0].length - 1], last[1][last[1].length - 1]], heading: headingOf(a, b) };
}

/** Without that stop. Vias take with them the ones that would lead to the layer it is already in; null if the trace needs them. */
export function withoutStop(trace: Trace, index: number, endLayers: readonly number[] | null): Trace | null {
  let now = trace.layer;
  const stops = trace.stops.filter((_, i) => i !== index).filter(({ layer }) => {
    if (layer === undefined) return true;
    const changes = layer !== now;
    now = layer;
    return changes;
  });
  return endLayers && !endLayers.includes(now) ? null : { ...trace, stops };
}

/** Where a new corner goes: after how many stops. */
export function orderIn(trace: Trace, leg: number, before: number): number {
  let legs = 0;
  let first = 0;
  while (legs < leg) if (trace.stops[first++].layer !== undefined) legs++;
  return first + before;
}

export function cornersOf(trace: Trace, leg: number): Point[] {
  const first = orderIn(trace, leg, 0);
  const next = trace.stops.findIndex(({ layer }, i) => i >= first && layer !== undefined);
  return trace.stops.slice(first, next < 0 ? undefined : next).map(({ at }) => at);
}
