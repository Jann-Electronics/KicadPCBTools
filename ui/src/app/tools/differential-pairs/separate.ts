import { distance, distanceToPath, Point } from '../../core/geometry';
import { farthest, fits, moved, snapped } from './drag';
import { blockedBy, Grip, Moved, Obstacle, optionsOf } from './grip';
import { along, cross, crossingOf, distanceBetween, dot, headingOf, joined, leftOf, leg, lengthOf, minus, opposite, rounded } from './lines';

/** One straight piece of only one track, where N and P go on their own. */
export interface Single {
  paths: readonly [Point[], Point[]];
  pitch: number;
  net: number;
  piece: number;
}

/** One straight piece of the way out of the pads of a pair, by the track that is held. */
export interface Exit extends Single {
  pair: Grip;
  isEnd: boolean;
  far: number;
}

const BEND = 0.2;
/** Where a track can turn out of its pad, in mm. */
const OUTS = [0, 0.3, 0.6, 1];
/** How long the diagonal can be when it does not go all the way. */
const DIAGONALS = [0.25, 0.5];
/** What is held looks like a kink if it is shorter than this, and each mm less or away from the pointer costs as much. */
const [HELD_MM, AWAY] = [1, 2];
const SHORTEST_MM = 0.1;
/** A track closer than this to being in line with its pad, in pitches, has no side to come from. */
const ALMOST = 0.5;
const CUT_MM = 0.15;
/** What is lost by rounding a path. */
const ROUNDED_MM = 1e-5;
const [TINY, SAME_MM] = [1e-6, 1e-4];

export function singleAt(paths: readonly [Point[], Point[]], pitch: number, at: Point): Single {
  const pieces = paths.flatMap((path, net) => path.slice(1).map((end, piece) => ({ net, piece, far: distanceToPath(at, [path[piece], end]) })));
  const { net, piece } = pieces.sort((a, b) => a.far - b.far)[0];
  return { paths, pitch, net, piece };
}

/** The piece of a way out of the pads there. Null if the pair is closer. */
export function exitAt(paths: readonly [Point[], Point[]], pitch: number, at: Point, isLoose: boolean): Exit | null {
  const options = optionsOf(paths, pitch, at, isLoose, []);
  const exits = [...new Set(options.map(({ whole }) => whole))].flatMap((pair) => [false, true].flatMap((isEnd): Exit[] => {
    if (isEnd ? pair.isAfter || pair.isLoose : pair.isBefore) return [];
    return (isEnd ? pair.tails : pair.heads).flatMap((part, net) => part.slice(1).map((end, i) => ({
      paths, pitch, net, piece: i + (isEnd ? paths[net].length - part.length : 0), pair, isEnd, far: distanceToPath(at, [part[i], end]),
    })));
  })).sort((a, b) => a.far - b.far);
  return exits.length && exits[0].far < options[0].far - TINY ? exits[0] : null;
}

/** Whether N and P do not come from the same side of the pair. Then both ways out can move at once. */
export function isFacing({ pair, isEnd }: Exit): boolean {
  const [a, b] = isEnd ? pair.middle.slice(-2) : pair.middle;
  const [n, p] = (isEnd ? pair.tails.map((tail) => [...tail].reverse()) : pair.heads).map((path) => dot(minus(path[0], path[path.length - 1]), leftOf(headingOf(a, b))));
  return n * p < TINY || Math.min(Math.abs(n), Math.abs(p)) < ALMOST * pair.pitch;
}

/** What to move when both come from the same side: that piece, or another one of its way out, with the other track beside it. If none fits, the closest one of the pair. */
export function besideOf(exit: Exit): Grip {
  const { pair, isEnd, net, piece } = exit;
  const count = (isEnd ? pair.tails : pair.heads)[net].length - 1;
  const first = isEnd ? exit.paths[net].length - 1 - count : 0;
  const pieces = Array.from({ length: count }, (_, i) => first + i).sort((a, b) => Math.abs(a - piece) - Math.abs(b - piece));
  return pieces.map((one) => pairedAt(exit, one)).find((grip) => grip && fits(grip)) ?? { ...pair, piece: isEnd ? pair.middle.length - 2 : 0 };
}

/** The pair with that piece as one of its own. Null if it does not lead to the rest. */
function pairedAt({ paths, pitch, net, pair, isEnd }: Exit, piece: number): Grip | null {
  const turned = <T>(path: readonly T[]) => (isEnd ? [...path].reverse() : [...path]);
  const [middle, stays] = [turned(pair.middle), (isEnd ? pair.tails : pair.heads).map(turned)];
  const side = isEnd ? -pair.side : pair.side;
  const lane = headingOf(middle[0], middle[1]);
  const path = turned(paths[net]);
  const at = isEnd ? path.length - 2 - piece : piece;
  const heading = headingOf(path[at], path[at + 1]);
  const start = along(path[at], leftOf(heading), ((net ? side : -side) * pitch) / 2);
  const far = crossingOf(start, heading, middle[0], lane);
  if (far === null || far < pitch / 4 || dot(heading, lane) < -TINY) return null;
  const corner = along(start, heading, far);
  if (dot(minus(middle[1], corner), lane) < pitch / 4) return null;
  const heads = stays.map((stay, one) => (one === net ? path.slice(0, at + 1) : stay));
  const [line, ends] = [turned([start, corner, ...middle.slice(1)]), heads.map(turned) as Grip['heads']];
  return { ...pair, middle: line, piece: isEnd ? line.length - 2 : 0, ...(isEnd ? { tails: ends } : { heads: ends }) };
}

/** What moves with that piece, in both tracks. */
export function heldWith({ paths, net, piece, pair, isEnd }: Exit): Moved['held'] {
  const other = (isEnd ? pair.tails : pair.heads)[1 - net];
  const [own, beside] = [paths[net].slice(piece, piece + 2), isEnd ? other.slice(0, 2) : other.slice(-2)];
  return (net ? [beside, own] : [own, beside]) as Moved['held'];
}

/** The pair closing farther from the pads or closer to them, in both tracks: straight out of the pad or across, and then at 45 degrees. It stops before touching something. */
export function exitsMoved(exit: Exit, from: Point, to: Point, reach: number, obstacles: readonly Obstacle[] = []): Moved | null {
  const { paths, pitch, net, piece, pair, isEnd } = exit;
  const turned = <T>(path: readonly T[]) => (isEnd ? [...path].reverse() : [...path]);
  const [middle, stays] = [turned(pair.middle), (isEnd ? pair.tails : pair.heads).map(turned)];
  const lane = headingOf(middle[0], middle[1]);
  const ways = stays.map((stay, one) => {
    const [pad, joint] = [stay[0], stay[stay.length - 1]];
    const aside = dot(minus(joint, pad), leftOf(lane));
    // A tiny step stays where it is, unless it is the one that is held.
    return { stay, isStill: one !== net && Math.abs(aside) < ALMOST * pitch, pad, size: Math.abs(aside), across: aside < 0 ? opposite(leftOf(lane)) : leftOf(lane), ahead: dot(minus(joint, pad), lane) };
  });
  const [heading, by] = [headingOf(paths[net][piece], paths[net][piece + 1]), minus(to, from)];
  const { across } = ways[net];
  // A piece only moves to its sides.
  const asked = (Math.abs(dot(heading, across)) > TINY ? dot(by, lane) : 0) - (Math.abs(dot(heading, lane)) > TINY ? dot(by, across) : 0);
  const places = [...ways.filter(({ isStill }) => !isStill).map(({ size, ahead }) => ({ line: size - ahead, near: reach })), { line: 0, near: reach / 3 }];
  const [room, touched] = [least(paths, pitch), allBlocked(paths, obstacles)];
  return farthest(snapped(asked, places), (far) => {
    const heads = ways.map(({ stay, isStill, pad, size, across: aside, ahead }) => {
      if (isStill) return stay;
      // The one that gets to its end waits there for the other one.
      const reached = Math.max(Math.min(size, SHORTEST_MM), ahead + far);
      const diagonal = Math.min(size, reached);
      const turn = along(along(pad, aside, size - diagonal), lane, reached - diagonal);
      return joined([pad, turn, along(along(turn, aside, diagonal), lane, diagonal)]);
    });
    const next = paths.map((path, one) => turned(joined([...heads[one], ...turned(path).slice(stays[one].length)].map(rounded)))) as [Point[], Point[]];
    const start = Math.max(...heads.map((head) => dot(minus(head[head.length - 1], middle[0]), lane)));
    if (start > distance(middle[0], middle[1]) - pitch / 4 || distanceBetween(...next) < room || allBlocked(next, obstacles) > touched) return null;
    const line = turned([along(middle[0], lane, start), ...middle.slice(1, pair.isLoose ? undefined : -1)]).map(rounded);
    return { paths: next, corners: line, held: heads.map((head) => (head.length > 1 ? head.slice(-2) : [head[0], head[0]])) as Moved['held'], far };
  });
}

/** Moves only that piece, and its track joins the pair closer to the pads or farther from them. What goes together stays in its line. */
export function exitMoved(exit: Exit, from: Point, to: Point, reach: number): Moved | null {
  const { paths, pitch, net, isEnd, pair } = exit;
  const turned = <T>(path: readonly T[]) => (isEnd ? [...path].reverse() : [...path]);
  const joint = (isEnd ? pair.tails : pair.heads)[net].length - 1;
  const [start, end, ...rest] = joined(turned(paths[net]).slice(joint));
  const heading = headingOf(start, end);
  const stays = [end, ...rest];
  const found = movedAlone(exit, from, to, reach, (track) => {
    const own = turned(track);
    const [last, next] = own.slice(-stays.length - 1);
    return own.length > stays.length && own.slice(-stays.length).every((point, i) => distance(point, stays[i]) < SAME_MM)
      && dot(headingOf(last, next), heading) > 1 - TINY && distance(last, next) > pitch / 2 && !!lineOf(track);
  });
  if (!found) return null;
  const line = lineOf(found.paths[net]);
  return line && { ...found, corners: line.slice(isEnd ? 1 : 0, isEnd || pair.isLoose ? undefined : -1).map(rounded) };

  /** The line in the middle with that track, if both still go together there. */
  function lineOf(track: Point[]): Point[] | null {
    const next: [Point[], Point[]] = net ? [paths[0], track] : [track, paths[1]];
    return optionsOf(next, pitch, end, pair.isLoose, [])[0]?.whole.middle ?? null;
  }
}

export function heldAlone({ paths, net, piece }: Single): Moved['held'] {
  return heldIn(net, paths[net].slice(piece, piece + 2));
}

const heldIn = (net: number, line: Point[]): Moved['held'] => (net ? [[], line] : [line, []]);
const least = (paths: readonly [Point[], Point[]], pitch: number) => Math.min(pitch, distanceBetween(...paths)) - ROUNDED_MM;

/** Moves that piece of its track sideways, up to the other track, which stays as it is. Within 'reach' of being in line with a pad or another piece, it is.
 * 'isGood' is for what else has to stay. */
export function movedAlone({ paths, net, piece, pitch }: Single, from: Point, to: Point, reach: number, isGood: (track: Point[]) => boolean = () => true): Moved | null {
  const path = paths[net];
  const [heading, start] = [headingOf(path[piece], path[piece + 1]), path[piece]];
  const normal = leftOf(heading);
  const beside = [piece - 2, piece + 2].filter((i) => i >= 0 && i < path.length - 1 && Math.abs(cross(heading, headingOf(path[i], path[i + 1]))) < 1e-3).map((i) => path[i]);
  const places = [path[0], path[path.length - 1], ...beside].map((point) => ({ line: dot(minus(point, start), normal), near: reach }));
  const wanted = snapped(dot(minus(to, from), normal), [...places, { line: 0, near: reach / 3 }]);
  const room = least(paths, pitch);
  return farthest(wanted, (far) => {
    const track = through(path, piece, far, along(from, normal, far)).find((one) => distanceBetween(one, paths[1 - net]) >= room && isGood(one));
    return track ? { paths: net ? [paths[0], track] : [track, paths[1]], corners: [], held: heldIn(net, pieceOn(track, along(start, normal, far), heading)), far } : null;
  });
}

/** The piece of a track that is in that line. */
function pieceOn(track: Point[], on: Point, heading: Point): Point[] {
  const isOn = (point: Point) => Math.abs(cross(minus(point, on), heading)) < 1e-4;
  const at = Math.max(1, track.findIndex((point, i) => i > 0 && isOn(point) && isOn(track[i - 1])));
  return track.slice(at - 1, at + 1);
}

/** The ways of a track with that piece moved to the left, the best first. */
function through(path: Point[], piece: number, far: number, pointer: Point): Point[][] {
  const heading = headingOf(path[piece], path[piece + 1]);
  const on = along(path[piece], leftOf(heading), far);
  const starts = sidesOf(path, piece, on, heading);
  const ends = sidesOf([...path].reverse(), path.length - 2 - piece, on, opposite(heading));
  const costOf = (track: Point[]) => {
    const held = pieceOn(track, on, heading);
    return lengthOf(track) + BEND * track.length + AWAY * (distanceToPath(pointer, held) + Math.max(0, HELD_MM - lengthOf(held)));
  };
  return starts.flatMap((start) => ends.filter((end) => dot(minus(end[end.length - 1], start[start.length - 1]), heading) > SHORTEST_MM)
    .map((end) => joined([...start, ...[...end].reverse()].map(rounded))))
    .map((track) => ({ track, cost: costOf(track) })).sort((a, b) => a.cost - b.cost).map(({ track }) => track);
}

/** From an end of a track to that line: with the closest piece that still gets to it, longer or shorter, or out of the pad again if none does. */
function sidesOf(path: Point[], piece: number, on: Point, heading: Point): Point[][] {
  for (let k = piece - 1; k >= 0; k--) {
    const beside = headingOf(path[k], path[k + 1]);
    const length = crossingOf(path[k], beside, on, heading) ?? 0;
    // Never 90 degrees where there was a diagonal in between: a short one stays.
    const cut = k < piece - 1 && Math.abs(cross(beside, heading)) > 0.99 ? CUT_MM : 0;
    if (length - cut <= SHORTEST_MM || dot(beside, heading) < -1e-3) continue;
    const corner = along(path[k], beside, length);
    return [[...path.slice(0, k + 1), along(corner, beside, -cut), along(corner, heading, cut)]];
  }
  const [pad, normal] = [path[0], leftOf(heading)];
  const aside = dot(minus(on, pad), normal);
  const [size, across] = [Math.abs(aside), aside < 0 ? opposite(normal) : normal];
  if (size < ROUNDED_MM) return [[pad]];
  const diagonal = (turn: Point, length: number) => [pad, turn, along(along(turn, across, length), heading, length)];
  return [...OUTS.map((out) => diagonal(along(pad, heading, out), size)), ...DIAGONALS.filter((length) => length < size).map((length) => diagonal(along(pad, across, size - length), length))];
}

/** Each track straight from pad to pad, on the side that touches the least. Null if they do not fit beside each other. */
export function apartOf(paths: readonly [Point[], Point[]], pitch: number, obstacles: readonly Obstacle[]): Moved | null {
  const [n, p] = paths.map((path) => [0, 1].map((order) => leg(path[0], path[path.length - 1], order)));
  const room = Math.min(pitch, ...[0, -1].map((end) => distanceBetween([paths[0].at(end)!], [paths[1].at(end)!]))) - ROUNDED_MM;
  const ways = n.flatMap((one) => p.map((other): [Point[], Point[]] => [one, other])).filter((way) => distanceBetween(...way) >= room);
  const [best] = ways.map((way) => ({ way, blocked: allBlocked(way, obstacles) })).sort((a, b) => a.blocked - b.blocked);
  return best ? { paths: best.way, corners: [], held: [[], []], far: 0 } : null;
}

const allBlocked = (paths: readonly [Point[], Point[]], obstacles: readonly Obstacle[]) => blockedBy(paths[0], 0, obstacles) + blockedBy(paths[1], 1, obstacles);

/** N and P side by side, with the held piece where it is. Null if the pair does not fit between its ends. */
export function togetherAt({ paths, net, piece, pitch }: Single, obstacles: readonly Obstacle[]): Moved | null {
  const [a, b] = paths[net].slice(piece, piece + 2);
  const heading = headingOf(a, b);
  const [first, last] = [0, -1].map((end) => paths.map((path) => [path.at(end)!]) as [Point[], Point[]]);
  const ways = [1, -1].flatMap((side) => {
    const on = along(a, leftOf(heading), ((net ? side : -side) * pitch) / 2);
    const middle = [first, last].map((ends) => along(on, heading, dot(minus(ends[net][0], on), heading)));
    if (dot(minus(middle[1], middle[0]), heading) < pitch) return [];
    return moved({ paths, middle, piece: 0, pitch, side, obstacles, isLoose: false, isBefore: false, isAfter: false, heads: first, tails: last }, on, on, 0) ?? [];
  });
  const costOf = ({ paths: way }: Moved) => way.reduce((sum, path) => sum + lengthOf(path), 0) + Math.abs(lengthOf(way[0]) - lengthOf(way[1])) + 5 * allBlocked(way, obstacles);
  return ways.sort((one, other) => costOf(one) - costOf(other))[0] ?? null;
}
