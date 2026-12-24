import { distance, distanceToPath, Point } from '../../core/geometry';
import { lengthOf } from './lines';
import { BoardPair, Ends, middleOf } from './pairs';
import { Measures, measuresOf, Shape, shapeOf, Sizes, Stop, Trace } from './trace';

/** What a routed pair has on one layer. */
export interface RouteLeg {
  layer: number;
  width: number;
  /** Null if N and P never go side by side in it. */
  gap: number | null;
  /** Of N and P. */
  paths: [Point[], Point[]];
  /** Of the line in the middle, and where it starts and ends. */
  corners: Point[];
  first: Point;
  last: Point;
}

/** What is needed to draw it again. */
export interface Route {
  legs: RouteLeg[];
  vias: [Point, Point][];
  via: number;
  drill: number;
  is_curved: boolean;
  /** Several widths or gaps on a layer. */
  is_uneven: boolean;
}

/** A pair that is on the board, from the pads of one end to those of the next. */
export interface BoardSection {
  id: string;
  nets: [string, string];
  label: string;
  /** Of N, 0, and of P, 1. */
  tracks: { net: 0 | 1; layer: number; width: number; path: Point[] }[];
  vias: { net: 0 | 1; at: Point; diameter: number; drill: number }[];
  lengths: [number, number];
  /** The keys of its ends. The second one is empty if it is loose, and then 'tip' is the place that it is. */
  ends: string[];
  tip: string;
  /** Null if it can only be deleted, and 'reason' says why. */
  route: Route | null;
  reason: string;
  locked: boolean;
  /** Ground vias beside its own. */
  grounds: number;
}

/** A routed pair as something drawn: its trace, and what is on the board. */
export interface Taken {
  trace: Trace;
  shape: Shape;
  paths: [Point[], Point[]][];
  /** As it is on the board. */
  measures: Measures;
  /** What drawing it again would change, in sentences. */
  losses: string[];
}

/** The number of the trace that a routed pair would be, until it is changed. */
export const TAKEN = 0;
/** Tracks this many times farther apart than the net class asks are not side by side: they only go to the same place. */
const APART = 3;
const DIFFERENCE_MM = 0.5;
const DIFFERENCE = 0.05;

/** Whether its tracks have to be drawn again to change them: they have curves or several widths, or are far apart. */
export function isRough({ is_curved, is_uneven, legs }: Route, { rules }: BoardPair): boolean {
  return is_curved || is_uneven || legs.some(({ gap }) => isApart(gap, rules.gap));
}

const isApart = (gap: number | null, usual: number) => gap !== null && usual > 0 && gap > APART * usual;

/** With the corners that leave it closest to what is on the board. */
export function takenOf(section: BoardSection, pair: BoardPair, start: Ends, end: Ends | null): Taken | null {
  const { route } = section;
  if (!route) return null;
  const base: Sizes = { layers: {}, via: route.via || undefined, drill: route.drill || undefined };
  for (const { layer, width, gap } of route.legs) base.layers[layer] ??= gap === null || isApart(gap, pair.rules.gap) ? { width } : { width, gap };
  const apart = route.legs.find(({ gap }) => isApart(gap, pair.rules.gap))?.gap;
  const measures = measuresOf(pair.rules, base);
  const traceWith = (extra: readonly number[]): Trace => ({
    id: TAKEN, nets: section.nets, start: section.ends[0], layer: route.legs[0].layer, stops: stopsOf(route, extra, section), end: section.ends[1] || null, base, replaces: section.id,
  });
  const draw = (trace: Trace) => shapeOf(trace, start, end, measures, pair.rules);
  const paths = route.legs.map((leg) => leg.paths);
  const extra = route.legs.map(() => 0);
  let best = { trace: traceWith(extra), far: Infinity };
  route.legs.forEach((_, i) => {
    let chosen = extra[i];
    for (const option of [0, 1, 2, 3]) {
      extra[i] = option;
      const trace = traceWith(extra);
      const far = farOf(route, draw(trace));
      if (far < best.far - 1e-3) [best, chosen] = [{ trace, far }, option];
    }
    extra[i] = chosen;
  });
  const shape: Shape = {
    legs: route.legs.map(({ layer, width, paths }) => ({ layer, width, options: [{ paths, cost: 0 }] })),
    vias: route.vias.map((points) => ({ points, heading: null })),
  };
  const drawn = draw(best.trace);
  const loss = lossOf(route, drawn);
  // One with several widths is only the same if it is drawn again, or left alone whole.
  const kept = route.is_uneven ? undefined : Object.fromEntries(drawn.legs.map(({ source }, i) => [source!, paths[i]]));
  const losses = [
    loss ? `What you change is drawn again with straight tracks${route.vias.length ? ', up to the next vias' : ''}: it can lose ${loss}.` : '',
    apart ? `Its tracks go ${+apart.toFixed(2)} mm apart. Changing it brings them together, to the ${pair.rules.gap} mm of the net class.` : '',
  ].filter(Boolean);
  const gap = (layer: number) => route.legs.find((leg) => leg.layer === layer)?.gap ?? measures.gap(layer);
  return { trace: { ...best.trace, kept }, shape, paths, measures: { ...measures, gap }, losses };
}

/** 'extra' says for each leg if it also stops where the pair starts (1) or ends (2) being side by side. */
function stopsOf({ legs, vias }: Route, extra: readonly number[], { tip }: BoardSection): Stop[] {
  return legs.flatMap(({ corners, first, last, paths }, i): Stop[] => {
    const isLoose = !!tip && !vias[i] && i === legs.length - 1;
    const points = [...(extra[i] & 1 ? [first] : []), ...corners, ...(extra[i] & 2 && !isLoose ? [last] : [])];
    if (isLoose) points.push(middleOf([paths[0].at(-1)!, paths[1].at(-1)!]));
    const stops: Stop[] = points.filter((at, n) => !n || distance(at, points[n - 1]) > 1e-3).map((at) => ({ at }));
    // Vias with nothing after them: any other layer will do.
    return vias[i] ? [...stops, { at: middleOf(vias[i]), across: [vias[i][1][0] - vias[i][0][0], vias[i][1][1] - vias[i][0][1]], layer: legs[i + 1]?.layer ?? (legs[i].layer === 34 ? 3 : 34) }] : stops;
  });
}

function farOf({ legs }: Route, shape: Shape): number {
  return Math.max(...legs.map(({ paths }, i) => {
    const drawn = shape.legs[i].options[0]?.paths;
    return drawn ? Math.max(...[0, 1].flatMap((net) => [...paths[net].map((at) => distanceToPath(at, drawn[net])), ...drawn[net].map((at) => distanceToPath(at, paths[net]))])) : 1e6;
  }));
}

function lossOf(route: Route, shape: Shape): string {
  const lost = [route.is_curved ? 'its curves' : ''];
  const [before, after] = [route.legs.map(({ paths }) => paths), shape.legs.map(({ options }) => options[0]?.paths)]
    .map((legs) => legs.reduce((sum, paths) => sum + (paths ? lengthOf(paths[0]) + lengthOf(paths[1]) : 0), 0) / 2);
  if (before - after > Math.max(DIFFERENCE_MM, before * DIFFERENCE)) lost.push(`${(before - after).toFixed(1)} mm of its length`);
  if (route.is_uneven) lost.push('its different widths or gaps');
  return lost.filter(Boolean).join(', ').replace(/, ([^,]*)$/, ' and $1');
}
