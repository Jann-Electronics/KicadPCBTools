import { distance, Point } from '../../core/geometry';
import { BoardPair, Ends, middleOf, Place } from './pairs';
import { Measures, Shape, sourceOf, Stop, tipOf, Trace, turnOf } from './trace';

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
export interface Carried {
  at: Point;
  over: string | null;
  viaTo: number | null;
}

/** A trace as it was measured. It is the only thing that is drawn, and what a click places. */
export interface Frame {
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

export function pathsOf({ legs }: Shape, { ways, picks }: Measured): Frame['paths'] {
  // Without any way, what is already placed stays there.
  return legs.map(({ options, around }, i) => ways[i] ?? (options[picks[i]] ?? options.at(0))?.paths ?? around?.head ?? null);
}

/** The trace with what was measured placed as it is. If it is left half way, its last corner goes to where the pair gets. */
export function placed({ trace: drawn, shape, paths, measured }: Frame): Trace {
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
    return [[isLast ? sourceOf(leg, [...(measured.is_far ? leg.around.stops : leg.around.stops.slice(0, -1)), tip], true) : leg.source, paths[i]] as const];
  });
  const isApart = !!measured.is_apart || (!!trace.isApart && shape.legs.some(({ isHeld, around }) => isHeld || around?.head));
  return { ...trace, stops, held: { ...trace.held, ...Object.fromEntries(added) }, isApart };
}

export function isPlaced({ legs }: Shape, { ways }: Measured): boolean {
  return legs.every(({ around, isHeld }, i) => !around || (isHeld && !ways[i]));
}

export function formsOf({ shape, measured }: Pick<Frame, 'shape' | 'measured'>): (string | undefined)[] {
  return shape.legs.map(({ options }, i) => (measured.ways[i] ? undefined : options[measured.picks[i]]?.form));
}

export function keyOf(place: Place): string {
  return place.keys.join();
}

export function targetOf(place: Place, pair: BoardPair): Target {
  const { points, heading, label, layers } = place;
  return { points, heading, label, layers, pair, key: keyOf(place) };
}
