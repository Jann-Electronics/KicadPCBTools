import { distance, distanceToPath, distanceToSegment, Point } from '../../core/geometry';
import { along, cross, distanceBetween, dot, headingOf, joined, leftOf, leg, lengthOf, minus, opposite, parallel } from './lines';
import { Ends, middleOf } from './pairs';

/** A pair drawn by hand: N and P from the first pads on. */
export interface Drawing {
  paths: [Point[], Point[]];
  cost: number;
  /** How it leaves both ends: the same one has the same form wherever the corners are. */
  form?: string;
}

/** How the pair opens from its pads: how far it closes, and the path of each track until there. */
interface Fan {
  reach: number;
  paths: [Point[], Point[]];
  cost: number;
}

const HEADINGS: Point[] = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]]
  .map(([x, y]) => [x / Math.hypot(x, y), y / Math.hypot(x, y)]);
const FAN_STEP_MM = 0.05;
/** How much of what is placed counts, from where a pair goes on. */
const BEHIND_MM = 1;
/** The tracks go straight this much after closing. */
const STRAIGHT_MM = 0.3;
/** In mm of track, to compare drawings: bends of 45, 90, 135 and 180 degrees, and what cannot open. */
const BENDS = [0, 0.1, 1.5, 50, 500];
/** What touches something at the pads is only for when there is nothing else. */
export const BLOCKED = 20;
const MAX_OPTIONS = 64;
/** How many ways out are tried with other paths between corners. */
const MAX_BASES = 12;
/** How much farther each of the later openings closes. */
const LATER_MM = 0.4;
const MAX_LATER = 6;
/** Where the diagonal of a piece can start, besides its ends. */
const JOGS = [0.25, 0.5, 0.75];
const MAX_DETOUR = 3;
/** For each mm that one track of an opening is longer than the other. */
const UNEVEN = 1;
/** For each mm that the tracks go on their own after the first one: far pads come together at once, not in a wide triangle. */
const WIDE = 4;
const NARROW_MM = 1;
/** Pieces shorter than this look like a kink. */
const SHORT_MM = 0.4;
/** Where the lane of a pair without corners is tried, between both ends. */
const LANES = 21;

const bend = (a: Point, b: Point) => BENDS[Math.round((Math.acos(Math.max(-1, Math.min(1, dot(a, b)))) * 4) / Math.PI)];
export const turnsOf = (path: readonly Point[]) =>
  path.slice(2).reduce((sum, point, i) => sum + bend(headingOf(path[i], path[i + 1]), headingOf(path[i + 1], point)), 0);
export const kinksOf = (path: readonly Point[]) => path.slice(1).reduce((sum, point, i) => sum + Math.max(0, SHORT_MM - distance(path[i], point)), 0);

/**
 * The ways to draw the pair through these stops, the best first. It leaves the places on its own and turns in steps of 45 degrees.
 * Without an end, it stops at the last one. 'isVaried' adds other paths between the same corners, for what is beside them.
 */
export function drawPair(start: Ends, stops: readonly Point[], end: Ends | null, pitch: number, isVaried = true): Drawing[] {
  const [first, last] = [start, end ?? start].map(({ points }) => middleOf(points));
  const share = end ? distance(...start.points) / (distance(...start.points) + distance(...end.points)) : 1;
  const room = stops.length ? distance(first, stops[0]) : distance(first, last) * share;
  const goals = end ? portsOf(end, pitch, stops.length ? distance(last, stops[stops.length - 1]) : distance(first, last) * (1 - share)) : [];
  const options: Drawing[] = [];
  const bases: { from: Port; to: Port | null; corners: Point[]; cost: number }[] = [];
  for (const from of portsOf(start, pitch, room)) {
    // N is on the other side when the pair is looked at from the end.
    const ends = end ? goals.filter(({ side }) => side === -from.side) : [null];
    for (const to of ends) {
      const corners = cornersOf(from, stops, to, pitch);
      const drawing = corners && through(from, walk(corners, from.heading, to && opposite(to.heading)), to, pitch);
      if (!drawing) continue;
      options.push(drawing);
      bases.push({ from, to, corners, cost: drawing.cost });
    }
  }
  if (end && !stops.length) options.push(...inOneLane(start, end, pitch));
  for (const { from, to, corners } of isVaried ? bases.sort((a, b) => a.cost - b.cost).slice(0, MAX_BASES) : []) {
    for (const [i, [one, other]] of [...from.later.map((port) => [port, to] as const), ...(to?.later ?? []).map((port) => [from, port] as const)].entries()) {
      const around = cornersOf(one, stops, other, pitch);
      const drawing = around && through(one, walk(around, one.heading, other && opposite(other.heading)), other, pitch);
      if (drawing) options.push({ ...drawing, form: `${drawing.form}|later ${i}` });
    }
    for (let piece = 1; piece < corners.length; piece++) {
      for (const [i, way] of waysOf(corners[piece - 1], corners[piece]).entries()) {
        const before = walk(corners.slice(0, piece), from.heading, null);
        const heading = way.length > 1 ? headingOf(way[way.length - 2], way[way.length - 1]) : from.heading;
        const drawing = through(from, [...before, ...way, ...walk(corners.slice(piece), heading, to && opposite(to.heading))], to, pitch);
        if (drawing) options.push({ ...drawing, form: `${drawing.form}|${piece} ${i}` });
      }
    }
  }
  if (!options.length) return [];
  options.sort((a, b) => a.cost - b.cost);
  // Another one is only for something in the way, not to go around half the board.
  const near = options.filter(({ cost }) => cost <= options[0].cost + MAX_DETOUR);
  // Too close to the pads to turn: there is nothing to see yet.
  if (!end && stops.length === 1 && room < Math.max(pitch, distance(...start.points) / 4)) return [];
  return near.slice(0, MAX_OPTIONS);
}

/** From where the pair closes to where it opens, without the corners that are beside its ends; null if it cannot close before one. */
function cornersOf(from: Port, stops: readonly Point[], to: Port | null, pitch: number): Point[] | null {
  const last = stops.length - 1;
  if (last >= 0 && ((from.isLong && !isBefore(from, stops[0])) || (to?.isLong && !isBefore(to, stops[last])))) return null;
  const between = stops.filter((stop, i) => !(i === 0 && (from.isLong || ((to || last > 0) && isPassed(from, stop, pitch))))
    && !(to && i === last && (to.isLong || isPassed(to, stop, pitch))));
  return [from.lead, ...between, ...(to ? [to.lead] : [])];
}

function through(from: Port, walked: Point[], to: Port | null, pitch: number): Drawing | null {
  const middle = joined([from.tip, ...walked, ...(to ? [to.tip] : [])]);
  return middle.length < 2 ? null : { ...open(from, middle, to, pitch), form: [from, to].map((port) => (port ? `${port.heading} ${port.side}` : '')).join('|') };
}

/** From one point to another with a straight and a diagonal piece, in both orders, or with one of them split in two. */
function waysOf(a: Point, b: Point): Point[][] {
  const both = [0, 1].map((order) => leg(a, b, order));
  if (both[0].length < 3) return [];
  const split = (first: Point, share: number): Point[] => {
    const [out, over]: Point[] = [[(first[0] - a[0]) * share, (first[1] - a[1]) * share], minus(b, first)];
    const turn: Point = [a[0] + out[0], a[1] + out[1]];
    return joined([a, turn, [turn[0] + over[0], turn[1] + over[1]], b]);
  };
  return [...both, ...both.flatMap((path) => JOGS.map((share) => split(path[1], share)))];
}

/** The pair straight from end to end, opening at 45 degrees at both. Each track leaves its lane on its own, which needs less room. */
function inOneLane(start: Ends, end: Ends, pitch: number): Drawing[] {
  const found: Drawing[] = [];
  for (const heading of HEADINGS) {
    const left = leftOf(heading);
    const [from, to] = [start, end].map(({ points }) => dot(middleOf(points), left));
    for (let i = 0; i < LANES; i++) {
      const lane = from + ((to - from) * i) / (LANES - 1);
      for (const side of [1, -1]) {
        const paths = [0, 1].map((net) => {
          const goes = lane + ((net ? -side : side) * pitch) / 2;
          const [a, b] = [start.points[net], end.points[net]];
          const [out, back] = [goes - dot(a, left), goes - dot(b, left)];
          return [a, along(along(a, left, out), heading, Math.abs(out)), along(along(b, left, back), heading, -Math.abs(back)), b];
        });
        const coupled = Math.min(...paths.map((path) => dot(path[2], heading))) - Math.max(...paths.map((path) => dot(path[1], heading)));
        if (coupled < STRAIGHT_MM || paths.some((path) => dot(minus(path[2], path[1]), heading) <= 0)) continue;
        const [n, p] = paths.map(joined);
        const follows = [n, p].every((path) => (!start.heading || bend(start.heading, headingOf(path[0], path[1])) <= BENDS[2])
          && (!end.heading || bend(end.heading, headingOf(path[path.length - 1], path[path.length - 2])) <= BENDS[2]));
        if (!follows || distanceBetween(n, p) < pitch - 1e-4 || hits(start, [n, p]) || hits(end, [n, p])) continue;
        found.push({ paths: [n, p], form: `${heading} ${side} ${i}`, cost: wideOf([n.slice(0, 2), p.slice(0, 2)]) + wideOf([n.slice(-2), p.slice(-2)]) + UNEVEN * Math.abs(lengthOf(n) - lengthOf(p)) + [n, p].reduce((sum, path) => sum + (lengthOf(path) + turnsOf(path) + kinksOf(path)) / 2, 0) });
      }
    }
  }
  // Those beside the best one are almost the same.
  return found.sort((a, b) => a.cost - b.cost).filter((_, i) => i % 3 === 0).slice(0, 4);
}

/** A way out of a place: where the pair is closed, and after its straight piece. */
interface Port {
  place: Ends;
  heading: Point;
  side: number;
  fan: Fan;
  tip: Point;
  lead: Point;
  /** It closes after the next corner: there is no room to do it before. */
  isLong: boolean;
  isBlocked: boolean;
  /** The same way out, closing farther: past something that is beside the pads. */
  later: Port[];
}

/** A corner this close to where the pair closes is already behind. */
function isPassed({ tip, lead }: Port, stop: Point, pitch: number): boolean {
  return distanceToSegment(stop, tip, lead) < pitch * 0.75;
}

/** Whether a corner is beside the opening, which goes past it. */
function isBefore({ place, heading, lead }: Port, stop: Point): boolean {
  const middle = middleOf(place.points);
  const [x, y] = minus(stop, middle);
  return distanceToSegment(stop, middle, lead) <= distance(...place.points) / 2 && dot([x, y], heading) >= 0;
}

/** The ways out of a place: for each heading, the best free one that closes within this distance, or the shortest one that does not. */
function portsOf(place: Ends, pitch: number, room: number): Port[] {
  const middle = middleOf(place.points);
  let first = 0;
  return sidesOf(place).flatMap(({ heading, side }) => {
    const fans = fansOf(place, heading, pitch, side);
    const isFree = (i: number) => place.open?.[first + i] ?? true;
    const [near, free] = [fans.filter(({ reach }) => reach <= room - STRAIGHT_MM), fans.filter((_, i) => isFree(i))];
    const best = (some: Fan[]) => (some.length ? [some.reduce((one, fan) => (fan.cost < one.cost ? fan : one))] : []);
    const good = best(near.filter((fan) => free.includes(fan)));
    first += fans.length;
    const port = (fan: Fan, isLong: boolean, isBlocked: boolean): Port => {
      const tip = along(middle, heading, fan.reach);
      const paths = fan.paths.map((path) => path.map(([x, y]): Point => [x + middle[0], y + middle[1]])) as [Point[], Point[]];
      return { place, heading, side, fan: { ...fan, paths }, tip, lead: along(tip, heading, STRAIGHT_MM), isLong, isBlocked, later: [] };
    };
    if (good.length) {
      const later: Fan[] = [];
      for (let { reach } = good[0]; later.length < MAX_LATER; { reach } = later[later.length - 1]) {
        const next = free.find((fan) => fan.reach >= reach + LATER_MM);
        if (!next) break;
        later.push(...best(free.filter((fan) => fan.reach >= next.reach && fan.reach < next.reach + LATER_MM)));
      }
      return [{ ...port(good[0], false, false), later: later.map((fan) => port(fan, !near.includes(fan), false)) }];
    }
    return [...free.slice(0, 1).map((fan) => port(fan, true, false)), ...best(near.length ? near : fans.slice(0, 1)).map((fan) => port(fan, false, !free.includes(fan)))];
  });
}

const sidesOf = (place: Ends) => HEADINGS.flatMap((heading) => [1, -1].map((side) => ({ heading, side }))).filter(({ heading, side }) => isOnSide(place, heading, side));

/** Every way to open from a place, with its straight piece, to know which ones are free on the board. */
export function openingsOf(place: Ends, pitch: number): [Point[], Point[]][] {
  const [x, y] = middleOf(place.points);
  return sidesOf(place).flatMap(({ heading, side }) => fansOf(place, heading, pitch, side).map(({ paths }) => paths.map((path) => (
    joined([...path, along(path[path.length - 1], heading, STRAIGHT_MM)]).map(([a, b]): Point => [a + x, b + y]))) as [Point[], Point[]]));
}

/** The pair along 'middle', with its fans. */
function open(from: Port, middle: Point[], to: Port | null, pitch: number): Drawing {
  const paths = [0, 1].map((net) => {
    const beside = parallel(middle, ((net ? -1 : 1) * from.side * pitch) / 2);
    return joined([...from.fan.paths[net].slice(0, -1), ...beside, ...(to ? to.fan.paths[net].slice(0, -1).reverse() : [])]);
  }) as [Point[], Point[]];
  const uneven = [from, to].reduce((sum, port) => sum + (port ? unevenOf(port.fan.paths) + wideOf(port.fan.paths) + (port.isBlocked ? BLOCKED : 0) : 0), 0);
  const cost = uneven + paths.reduce((sum, path) => sum + (lengthOf(path) + turnsOf(path) + kinksOf(path)) / 2, 0);
  return { paths, cost };
}

/** Whether N is on that side of the pads (1: left) for a pair that goes this way. */
function isOnSide(place: Ends, heading: Point, side: number): boolean {
  const lean = cross(heading, minus(place.points[0], middleOf(place.points)));
  return Math.abs(lean) < 0.01 || lean < 0 === side > 0;
}

/** From stop to stop, each with a straight and a diagonal piece, in the order that turns less. */
function walk(stops: Point[], heading: Point, arrive: Point | null): Point[] {
  const path = [stops[0]];
  for (let i = 1; i < stops.length; i++) {
    const legs = [0, 1].map((order) => leg(path[path.length - 1], stops[i], order));
    const costs = legs.map((points) => {
      if (points.length < 2) return 0;
      const last = headingOf(points[points.length - 2], points[points.length - 1]);
      return bend(heading, headingOf(points[0], points[1])) + (arrive && i === stops.length - 1 ? bend(last, arrive) : 0);
    });
    const chosen = legs[costs[1] < costs[0] ? 1 : 0];
    if (chosen.length < 2) continue;
    path.push(...chosen.slice(1));
    heading = headingOf(path[path.length - 2], path[path.length - 1]);
  }
  return path;
}

/** By how the pads are from each other, wherever they are. */
const fans = new Map<string, Fan[]>();
const MAX_FANS = 5000;

function fansOf(place: Ends, away: Point, pitch: number, side: number): Fan[] {
  const middle = middleOf(place.points);
  const around: Ends = { keep: place.keep, points: place.points.map((point) => minus(point, middle)) as [Point, Point], heading: place.heading };
  const key = [...around.points.flat(), ...(place.heading ?? []), ...away].map((n) => n.toFixed(5)).concat(`${pitch} ${side} ${place.keep ?? 0}`).join();
  if (!fans.has(key)) {
    if (fans.size > MAX_FANS) fans.clear();
    fans.set(key, findFans(around, away, pitch, side));
  }
  return fans.get(key)!;
}

const wideOf = ([n, p]: [Point[], Point[]]) => WIDE * Math.max(0, (lengthOf(n) + lengthOf(p)) / 2 - NARROW_MM);
const unevenOf = ([n, p]: [Point[], Point[]]) => UNEVEN * Math.abs(lengthOf(n) - lengthOf(p));

/** The openings that keep the tracks apart, around the middle of the place. Those that close first go first. */
function findFans(place: Ends, away: Point, pitch: number, side: number): Fan[] {
  const middle = middleOf(place.points);
  const wide = distance(...place.points);
  // Pads closer than the pair cannot keep its distance.
  const apart = Math.min(pitch, wide) - 1e-4;
  const left = leftOf(away);
  const tipsAt = (reach: number) => [1, -1].map((net) => along(along(middle, away, reach), left, (net * side * pitch) / 2));
  const found: Fan[] = [];
  const steps = Math.ceil((wide * 1.5 + 1) / FAN_STEP_MM);
  const limit = steps * FAN_STEP_MM;
  // Where a track gets there in a single piece, which the steps would miss by a hair.
  const exact = tipsAt(0).flatMap((tip, net) => {
    const [x, y] = minus(tip, place.points[net]);
    return [-x / away[0], -y / away[1], (y - x) / (away[0] - away[1]), (-x - y) / (away[0] + away[1])];
  });
  const reaches = [...exact, ...Array.from({ length: steps }, (_, i) => i * FAN_STEP_MM)].filter((reach) => reach >= 0 && reach <= limit).sort((a, b) => a - b);
  for (const reach of reaches) {
    const tips = tipsAt(reach);
    const ahead = tips.map((tip) => [tip, along(tip, away, STRAIGHT_MM)]);
    const options = tips.map((tip, net) => [0, 1].map((order) => leg(place.points[net], tip, order)).filter((path) => {
      const arrives = path.length < 2 || bend(headingOf(path[path.length - 2], path[path.length - 1]), away) <= BENDS[1];
      return arrives && (!place.heading || bend(place.heading, path.length < 2 ? away : headingOf(path[0], path[1])) <= BENDS[2]);
    }));
    for (const n of options[0]) {
      for (const p of options[1]) {
        // What it advances is track that the rest saves.
        const cost = unevenOf([n, p]) + wideOf([n, p]) - reach + [n, p].reduce((sum, path, net) =>
          sum + (lengthOf(path) + turnsOf(joined([...path, ahead[net][1]])) + kinksOf(path)) / 2, 0);
        if (hits(place, [n, p].map((path, net) => [...path, ahead[net][1]])) || distanceBetween(n, p) < apart || distanceBetween(n, ahead[1]) < apart || distanceBetween(p, ahead[0]) < apart) continue;
        found.push({ reach, paths: [n, p], cost });
      }
    }
  }
  return found;
}

/** Whether a track is too close to the via of the other one, or crosses what is already placed of it. */
function hits({ points, keep, heading }: Ends, paths: readonly (readonly Point[])[]): boolean {
  if (keep) return paths.some((path, net) => distanceToPath(points[1 - net], path) < keep - 1e-4);
  return !!heading && paths.some((path, net) => distanceBetween(path, [points[1 - net], along(points[1 - net], heading, -BEHIND_MM)]) < 1e-4);
}

/** The one whose pads are under the pointer. */
export function placeAt<T extends Ends>(places: readonly T[], at: Point, reach: number): T | null {
  const found = places.map((place) => ({ place, far: distanceToSegment(at, ...place.points) })).sort((a, b) => a.far - b.far)[0];
  return found && found.far <= reach ? found.place : null;
}
