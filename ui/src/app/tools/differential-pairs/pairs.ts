import { distance, distanceToPath, distanceToSegment, Point } from '../../core/geometry';

/** Where N and P are at one end. */
export interface Ends {
  points: [Point, Point];
  /** Where its loose tracks go. */
  heading: Point | null;
  /** Which of its openings are free on the board, in the order of openingsOf. Without it, all count as free. */
  open?: readonly boolean[];
  /** If they are vias, how far the center of the other track stays from each one, in mm. */
  keep?: number;
}

/** Where an end of N and one of P go together. */
export interface Place extends Ends {
  label: string;
  /** Of N and P. */
  keys: [string, string];
  layers: number[];
  /** Of N and P: those with the same number are already joined. */
  parts: [number, number];
}

/** What the net class gives and the least the board allows, in mm. */
export interface PairRules {
  net_classes: string[];
  width: number;
  gap: number;
  via: number;
  drill: number;
  via_gap: number;
  clearance: number;
  /** Between N and P: KiCad lets them be as close as the gap of the net class. */
  pair_clearance: number;
  hole_to_hole: number;
  least_width: number;
  least_via: number;
  least_drill: number;
  least_ring: number;
}

export interface BoardPair {
  /** N and P. */
  nets: [string, string];
  places: Place[];
  /** Places to join, by index. */
  missing: [number, number][];
  /** Nets that miss a track the other one has. */
  alone: string[];
  rules: PairRules;
}

/** Two places to join. */
export interface Link {
  /** Those of the places, by index in the pair. */
  places: [number, number];
  keys: string[];
  label: string;
  line: [Point, Point];
  points: Point[];
}

/** "/CAN/CAN_N" and "/CAN/CAN_P" are CAN. */
export function nameOf([n, p]: readonly [string, string]): string {
  const at = [...n].findIndex((letter, i) => letter !== p[i]);
  const name = n.slice(0, at) + n.slice(at + 1);
  return name.slice(name.lastIndexOf('/') + 1).replace(/[_.-]+$/, '') || n;
}

export function middleOf([a, b]: readonly [Point, Point]): Point {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

function linkOf(pair: BoardPair, places: [number, number]): Link {
  const [a, b] = places.map((at) => pair.places[at]);
  return {
    places,
    keys: [...a.keys, ...b.keys],
    label: `${a.label} to ${b.label}`,
    line: [middleOf(a.points), middleOf(b.points)],
    points: [...a.points, ...b.points],
  };
}

export function linksOf(pair: BoardPair): Link[] {
  return pair.missing.map((places) => linkOf(pair, places));
}

/** The one under the pointer. Its pads win over the lines that cross them. */
export function linkAt(links: readonly Link[], at: Point, reach: number): Link | null {
  const nearest = (measure: (link: Link) => number) => {
    const found = links.map((link) => ({ link, far: measure(link) })).sort((a, b) => a.far - b.far)[0];
    return found && found.far <= reach ? found.link : null;
  };
  return nearest(({ points }) => Math.min(...points.map((point) => distance(point, at)))) ?? nearest(({ line }) => distanceToSegment(at, ...line));
}

export function isOnRoute(paths: readonly (readonly Point[])[], at: Point, reach: number): boolean {
  return paths.some((path) => distanceToPath(at, path) <= reach);
}

/** Where a new point goes among the others, by how far along the route each one is. */
export function orderOf(path: readonly Point[], through: readonly Point[], at: Point): number {
  const here = progressOf(path, at);
  const next = through.findIndex((point) => progressOf(path, point) > here);
  return next < 0 ? through.length : next;
}

function progressOf(path: readonly Point[], at: Point): number {
  let travelled = 0;
  let best = { far: Infinity, along: 0 };
  for (let i = 1; i < path.length; i++) {
    const [a, b] = [path[i - 1], path[i]];
    const length = distance(a, b) || 1;
    const far = distanceToSegment(at, a, b);
    const part = ((at[0] - a[0]) * (b[0] - a[0]) + (at[1] - a[1]) * (b[1] - a[1])) / length;
    if (far < best.far) best = { far, along: travelled + Math.max(0, Math.min(length, part)) };
    travelled += length;
  }
  return best.along;
}
