import { distance, distanceToPath, Point } from '../../core/geometry';
import { along, crossingOf, cross, distanceBetween, dot, headingOf, joined, leftOf, leg, minus, rounded, sharpest, tidied } from './lines';
import { middleOf } from './pairs';

/** A straight piece of a pair, held by any of its two tracks. */
export interface Grip {
  paths: readonly [Point[], Point[]];
  /** The line between N and P while they are side by side, and which of its pieces is held. */
  middle: Point[];
  piece: number;
  pitch: number;
  /** 1 if N is on the left. */
  side: number;
  /** What stays: each track before and after that part. */
  heads: [Point[], Point[]];
  tails: [Point[], Point[]];
  /** Whether the pair ends in the middle of nowhere, and that end can move too. */
  isLoose: boolean;
  /** Whether N and P are side by side somewhere else before or after that part. */
  isAfter: boolean;
  isBefore: boolean;
  /** What is near its ends, for the ways out of the pads not to touch it. */
  obstacles?: readonly Obstacle[];
  /** Whether the user arranged the way out of the pads at each end. */
  arranged?: readonly [boolean, boolean];
}

/** Copper of something else, and how far from it the center of a track has to be. */
export interface Obstacle {
  points: Point[];
  keep: number;
  /** If it is a pad or via of the pair: of N (0) or of P (1), and only the other one stays away. */
  net?: number;
}

export interface Moved {
  paths: [Point[], Point[]];
  /** Of the line in the middle. If the end is loose, it is the last one. */
  corners: Point[];
  /** What is held, in N and P. */
  held: [Point[], Point[]];
  /** How far it got, to the left. */
  far: number;
  /** Which ways out of the pads it has. */
  ways?: [string, string];
}

const TINY = 1e-6;
/** How different the distance between the tracks can be, with what is lost by rounding. */
const SAME_MM = 2e-3;
/** The tracks have to be side by side for at least this much to count. */
const SEEN_MM = 0.01;
/** How much farther apart than the pitch they can go in the middle of a pair, in pitches. */
const WIDEST = 1.6;
/** Where they stop going together for longer than this many pitches, it is another part. */
const BREAK = 4;
/** What has to stay on each side of a cut for it to count, in pitches. A new one leaves twice as much. */
const BESIDE = 0.5;
const NEAR_MM = 3;

interface Couple {
  n: number;
  p: number;
  heading: Point;
  /** From P to N, to the left. */
  apart: number;
  from: Point;
  to: Point;
}

/** Every piece, the closest one first, and the pair without its cuts. */
export function optionsOf(paths: readonly [Point[], Point[]], pitch: number, at: Point, isLoose: boolean, cuts: readonly Point[]): { one: Grip; whole: Grip; far: number }[] {
  return runsOf(paths, pitch).flatMap((run, i, runs) => {
    const whole: Grip = { ...gripIn(paths, run, pitch, isLoose), isBefore: i > 0, isAfter: i < runs.length - 1 };
    const all = withCuts(whole.middle, cuts, pitch);
    return all.slice(1).map((_, piece) => {
      // Only the cuts of the piece that is held matter.
      const middle = all.filter((_, k) => k === piece || k === piece + 1 || !isCut(all, k));
      const one: Grip = { ...whole, middle, piece: middle.indexOf(all[piece]) };
      return { one, whole, far: Math.min(...heldBy(one).map((line) => distanceToPath(at, line))) };
    });
  }).sort((a, b) => a.far - b.far);
}

/** Whether the line goes on straight at that point. */
export function isCut(middle: readonly Point[], i: number): boolean {
  if (i < 1 || i > middle.length - 2) return false;
  const [before, after] = [headingOf(middle[i - 1], middle[i]), headingOf(middle[i], middle[i + 1])];
  return Math.abs(cross(before, after)) < 1e-3 && dot(before, after) > 0;
}

function withCuts(middle: Point[], cuts: readonly Point[], pitch: number): Point[] {
  return cuts.reduce((line, cut) => {
    const spot = spotOf(line, cut, pitch);
    return spot ? [...line.slice(0, spot.piece + 1), spot.at, ...line.slice(spot.piece + 1)] : line;
  }, middle);
}

/** Where a cut is in that line. Null if the line does not go there, or turns too close. */
function spotOf(middle: readonly Point[], cut: Point, pitch: number): { piece: number; at: Point; heading: Point } | null {
  const spots = middle.slice(1).map((end, piece) => {
    const heading = headingOf(middle[piece], end);
    const [far, length] = [dot(minus(cut, middle[piece]), heading), distance(middle[piece], end)];
    const at = along(middle[piece], heading, far);
    return { piece, at, heading, isIn: Math.min(far, length - far) > BESIDE * pitch - TINY, off: distance(at, cut) };
  }).filter(({ isIn, off }) => isIn && off < pitch / 2).sort((a, b) => a.off - b.off);
  return spots[0] ?? null;
}

/** The cuts that are on a pair, with its heading there. */
export function cutsOn(paths: readonly [Point[], Point[]], pitch: number, cuts: readonly Point[]): { cut: Point; at: Point; heading: Point }[] {
  if (!cuts.length) return [];
  const middles = runsOf(paths, pitch).map((run) => gripIn(paths, run, pitch, false).middle);
  return cuts.flatMap((cut) => {
    const spot = middles.map((middle) => spotOf(middle, cut, pitch)).find(Boolean);
    return spot ? [{ cut, at: spot.at, heading: spot.heading }] : [];
  });
}

/** Where the piece at a point can be cut in two, or why it cannot. */
export function cutAt(paths: readonly [Point[], Point[]], pitch: number, at: Point, isLoose: boolean, cuts: readonly Point[]): Point | string {
  const [closest] = optionsOf(paths, pitch, at, isLoose, cuts);
  if (!closest) return 'Not side by side';
  if (Math.min(...[...closest.whole.heads, ...closest.whole.tails].map((path) => distanceToPath(at, path))) < closest.far - TINY) return 'Way out of the pads';
  const { middle, piece } = closest.one;
  const [start, length] = [middle[piece], distance(middle[piece], middle[piece + 1])];
  const least = 2 * BESIDE * pitch;
  if (length < 2 * least) return 'Too short';
  const heading = headingOf(start, middle[piece + 1]);
  return rounded(along(start, heading, Math.max(least, Math.min(length - least, dot(minus(at, start), heading)))));
}

/** The parts where N and P go together, from one piece at the right distance to another. In between they can be a bit farther apart, as after a corner. */
function runsOf([n, p]: readonly [Point[], Point[]], pitch: number): Couple[][] {
  const isTrue = ({ apart }: Couple) => Math.abs(Math.abs(apart) - pitch) < Math.max(SAME_MM, pitch * 0.05);
  const runs: Couple[][] = [];
  for (let i = 1; i < n.length; i++) {
    for (let j = 1; j < p.length; j++) {
      const couple = coupleOf(n, p, i, j);
      if (!couple || (!isTrue(couple) && (Math.abs(couple.apart) < pitch || Math.abs(couple.apart) > pitch * WIDEST))) continue;
      const run = runs[runs.length - 1];
      const last = run?.[run.length - 1];
      if (last && couple.p < last.p) continue;
      if (last && last.apart * couple.apart > 0 && distance(last.to, couple.from) < BREAK * pitch) run.push(couple);
      else runs.push([couple]);
    }
  }
  return runs.map((run) => {
    const right = run.map(isTrue);
    return run.slice(Math.max(0, right.indexOf(true)), right.lastIndexOf(true) + 1);
  }).filter((run) => run.length);
}

function gripIn([n, p]: readonly [Point[], Point[]], run: Couple[], pitch: number, isLoose: boolean): Omit<Grip, 'isBefore' | 'isAfter'> {
  const [first, last] = [run[0], run[run.length - 1]];
  const middle: Point[] = [first.from];
  run.slice(1).forEach((next, i) => {
    const one = run[i];
    const far = crossingOf(one.from, one.heading, next.from, next.heading);
    const turn = far && far > 0 && along(one.from, one.heading, far);
    if (turn && dot(minus(next.to, turn), next.heading) > 0) return void middle.push(turn);
    const ways = [0, 1].map((order) => joined([one.from, ...leg(one.to, next.from, order), next.to]));
    middle.push(...(sharpest(ways[1]) > sharpest(ways[0]) + TINY ? ways[1] : ways[0]).slice(1, -1));
  });
  middle.push(last.to);
  const grip = {
    paths: [n, p] as const, middle: joined(middle), piece: 0, pitch: Math.abs(Math.abs(first.apart) - pitch) < SAME_MM ? Math.abs(first.apart) : pitch, side: Math.sign(first.apart),
    heads: [n.slice(0, first.n), p.slice(0, first.p)] as Grip['heads'], tails: [n.slice(last.n), p.slice(last.p)] as Grip['tails'],
    isLoose: isLoose && last.n === n.length - 1 && last.p === p.length - 1,
  };
  // Without the tiny pieces that the search leaves.
  const clean = tidied(grip.middle, pitch / 4, joined);
  return { ...grip, middle: clean };
}

function coupleOf(n: Point[], p: Point[], i: number, j: number): Couple | null {
  const [a, b, c, d] = [n[i - 1], n[i], p[j - 1], p[j]];
  if (distance(a, b) < TINY || distance(c, d) < TINY) return null;
  const [heading, other] = [headingOf(a, b), headingOf(c, d)];
  if (dot(heading, other) <= 0 || Math.abs(cross(heading, other)) > 0.01) return null;
  const apart = dot(minus(a, middleOf([c, d])), leftOf(heading));
  const [from, to] = [Math.max(0, dot(minus(c, a), heading)), Math.min(distance(a, b), dot(minus(d, a), heading))];
  const inMiddle = (far: number) => along(along(a, heading, far), leftOf(heading), -apart / 2);
  return to - from > SEEN_MM ? { n: i, p: j, heading, apart, from: inMiddle(from), to: inMiddle(to) } : null;
}

/** What is held as it is: the straight piece of each track. */
export function heldBy(grip: Grip): Moved['held'] {
  const { paths, middle, piece, pitch, side } = grip;
  return heldIn(paths, middle[piece], middle[piece + 1], pitch * side, [isCut(middle, piece), isCut(middle, piece + 1)]);
}

/** With 'ends', up to where it is cut. */
export function heldIn(paths: readonly [Point[], Point[]], a: Point, b: Point, apart: number, ends = [false, false]): Moved['held'] {
  const heading = headingOf(a, b);
  const [normal, length] = [leftOf(heading), distance(a, b)];
  return paths.map((path, net) => {
    const lane = (net ? -apart : apart) / 2;
    const found = path.slice(1).map((end, i) => {
      const start = path[i];
      const [from, to] = [start, end].map((point) => dot(minus(point, a), heading));
      const isAlong = distance(start, end) > TINY && dot(headingOf(start, end), heading) > 0.99;
      return { line: [start, end], off: Math.abs(dot(minus(start, a), normal) - lane), shared: isAlong ? Math.min(to, length) - Math.max(from, 0) : -1 };
    }).filter(({ off, shared }) => shared > 0 && off < Math.abs(apart) / 2).sort((one, other) => other.shared - one.shared)[0];
    const [start, end] = found?.line ?? [along(a, normal, lane), along(b, normal, lane)];
    const cut = (far: number) => along(start, heading, far - dot(minus(start, a), heading));
    return [ends[0] ? cut(0) : start, ends[1] ? cut(length) : end];
  }) as Moved['held'];
}

/** The pads and vias beside the ends of the pair. 'keep' is for the center of its tracks. */
export function obstaclesOf({ paths }: Pick<Grip, 'paths'>, copper: readonly Obstacle[], keep: number, near = NEAR_MM): Obstacle[] {
  const ends = paths.map((path) => [path[0], path[path.length - 1]]);
  return copper.filter(({ points }) => ends.flat().some((end) => distanceToPath(end, points) < near)).map(({ points, keep: radius }) => {
    const net = ends.findIndex((own) => own.some((end) => distanceToPath(end, points) < radius + TINY || isInside(end, points)));
    return { points, keep: radius + keep, ...(net >= 0 && { net }) };
  });
}

/** How many things a track of N (0) or P (1) is too close to. */
export const blockedBy = (path: readonly Point[], own: number, obstacles: readonly Obstacle[]) =>
  obstacles.filter(({ points, keep, net }) => own !== net && distanceBetween(path, points) < keep).length;

function isInside([x, y]: Point, area: readonly Point[]): boolean {
  return area.slice(1).filter(([bx, by], i) => {
    const [ax, ay] = area[i];
    return ay > y !== by > y && x < ax + ((y - ay) / (by - ay)) * (bx - ax);
  }).length % 2 === 1;
}
