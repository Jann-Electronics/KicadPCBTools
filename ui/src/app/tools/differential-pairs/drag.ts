import { distance, Point } from '../../core/geometry';
import { BLOCKED, kinksOf, turnsOf } from './draw';
import { blockedBy, Grip, heldIn, isCut, Moved, Obstacle, optionsOf } from './grip';
import { along, cross, crossingOf, distanceBetween, dot, headingOf, joined, leftOf, lengthOf, minus, opposite, parallel, rounded, tidied } from './lines';

const TINY = 1e-6;
/** What is lost by rounding a path. */
const ROUNDED_MM = 1e-5;
/** A piece beside the one that moves goes away when it gets shorter than this, in pitches. */
const LEAST = 0.75;
/** Unless it is the diagonal of a step between two parallel ones, which is only too small below this. */
const LEAST_STEP = 0.3;
/** A way out stays as it was unless another one is this much better, in mm of track. */
const STAY = 1;
/** And this much better if its line did not move, for the user may have left it like that, or if it is the one on screen. */
const KEPT = 1.5;
/** And only what does not fit or touches something takes the place of one that the user arranged. */
const ARRANGED = BLOCKED / 2;
/** For each mm of a track that is not beside the other one, besides its length. */
const APART = 1.5;
/** Where a line out of the pads can go: this far between being in line with N and with P, or this many mm past them. */
const [BETWEEN, PAST] = [[0, 0.25, 0.5, 0.75, 1], [0.25, 0.5]];
/** The shortest diagonal of a way out. */
const SHORTEST_MM = 0.05;
/** For each mm that one track is longer than the other. */
const UNEVEN = 1;
/** Where the diagonal of a way out can start, in mm: later is only for what is beside the pads. */
const OUTS = [0, 0.3, 0.6, 1, 1.5];
/** How long that diagonal can be when it does not go all the way. */
const DIAGONALS = [0.25, 0.5];
/** How much of what goes on after a way out counts for it. */
const AHEAD_MM = 0.5;
/** How much longer the diagonal that was there gets each time, until it fits. */
const LONGER_MM = 0.05;
const STEPS = 32;
const HALVINGS = 6;
/** How much farther than the closest piece the one that moves can be, in pitches. */
const NEXT = 1.5;

/** The piece to move from a point: the closest one, or the next one if it has no room. Null if the tracks never go side by side. */
export function gripOf(paths: readonly [Point[], Point[]], pitch: number, at: Point, isLoose: boolean, cuts: readonly Point[] = []): Grip | null {
  const options = optionsOf(paths, pitch, at, isLoose, cuts);
  const near = options.filter(({ far }) => far <= options[0].far + NEXT * pitch);
  return (near.find(({ one }) => canMove(one)) ?? near[0])?.one ?? null;
}

function canMove(grip: Grip): boolean {
  // A half does not move for less than what its step takes.
  const isHalf = isCut(grip.middle, grip.piece) || isCut(grip.middle, grip.piece + 1);
  const far = grip.pitch * (isHalf ? 0.6 : 0.25);
  return [far, -far].some((away) => {
    const found = farthest(away, (asked) => shifted(grip, asked, true));
    return !!found && Math.abs(found.far) > far / 2;
  });
}

/** Whether the pair can go there as it is, and move. */
export const fits = (grip: Grip) => !!shifted(grip, 0, true) && canMove(grip);

/**
 * The pair with that piece moved sideways, from one point to another, or as far as it can. The pieces beside it follow it without turning,
 * and next to the pads they open again as late as they can: everywhere else they are at their distance. Within 'reach' of being in line with another piece or with a pad, it is.
 * 'seen' has the ways out on screen, to keep them.
 */
export function moved(grip: Grip, from: Point, to: Point, reach: number, seen?: Moved['ways']): Moved | null {
  const { middle, piece, pitch, side, heads, tails, isLoose } = grip;
  const [heading, start] = [headingOf(middle[piece], middle[piece + 1]), middle[piece]];
  const normal = leftOf(heading);
  const asked = dot(minus(to, from), normal);
  const isHalf = isCut(middle, piece) || isCut(middle, piece + 1);
  // A step smaller than what goes away would be left without its middle piece.
  const near = Math.max(reach, (isHalf ? LEAST : LEAST_STEP) * pitch * Math.SQRT1_2);
  const lines = [piece - 2, piece + 2].filter((i) => i >= 0 && i < middle.length - 1 && Math.abs(cross(heading, headingOf(middle[i], middle[i + 1]))) < 1e-3)
    .map((i) => ({ line: dot(minus(middle[i], start), normal), near }));
  const pads = [...(piece < 2 ? heads : []), ...(piece > middle.length - 4 && !isLoose ? tails.map((tail) => [tail[tail.length - 1]]) : [])];
  lines.push(...pads.map(([pad], i) => ({ line: dot(minus(pad, start), normal) - ((i % 2 ? -side : side) * pitch) / 2, near: reach })), { line: 0, near: isHalf ? near : reach / 3 });
  return farthest(snapped(asked, lines), (far) => shifted(grip, far, false, seen));
}

/** What is asked, or the closest of those places if it is within its reach. */
export function snapped(asked: number, places: readonly { line: number; near: number }[]): number {
  const [closest] = places.map(({ line, near }) => ({ line, near, off: Math.abs(line - asked) })).filter(({ near, off }) => off < near).sort((a, b) => a.off - b.off);
  return closest?.line ?? asked;
}

/** What moves up to there, or as far as it can: right up to where it stops, for it not to shake while the pointer goes on. */
export function farthest<T>(wanted: number, at: (far: number) => T | null): T | null {
  const whole = at(wanted);
  if (whole) return whole;
  let best: T | null = null;
  let [free, blocked] = [0, wanted];
  for (let step = STEPS - 1; step > 0 && !best; step--) {
    free = (wanted * step) / STEPS;
    best = at(free);
    if (!best) blocked = free;
  }
  for (let i = 0; best && i < HALVINGS; i++) {
    const far = (free + blocked) / 2;
    const found = at(far);
    if (found) [best, free] = [found, far];
    else blocked = far;
  }
  return best;
}

/** Of a way out: as it was when the piece was taken, and with nothing to choose, for its pad is in line. */
const [OWN, IN_LINE] = ['own', 'in line'];
const wayOf = (line: string, n: string, p: string) => [line, n, p].join('/');

/** Whether both tracks go out as they did, straight to the piece. */
export const isAsItWas = (way: string) => way.startsWith('/') && way.slice(1).split('/').every((part) => part === OWN || part === IN_LINE);

/** Whether it is the way out on screen. */
function isSeen(way: string, seen: string): boolean {
  const parts = seen.split('/');
  return !!way && !!seen && way.split('/').every((part, i) => part === parts[i] || part === IN_LINE || parts[i] === IN_LINE);
}

/** That way, for a track in line with its pad to go on later as it was before. */
const goneOn = (way: string, seen: string) => (isSeen(way, seen) ? way.split('/').map((part, i) => (part === IN_LINE ? seen.split('/')[i] : part)).join('/') : way);

/** One way from an end of the pair to the line of the piece that moves. */
interface Link {
  tracks: [Point[], Point[]];
  /** Of the line in the middle, up to where both tracks are in that line. */
  corners: Point[];
  cost: number;
  /** Which one it is, for the same one to go on while the piece moves. Empty if the way out does not change. */
  way: string;
}

/** The ways out of the pads to the lines that do not move, worked out once for each piece that is held. */
const known = new WeakMap<Grip, Map<string, (Link & { line: number })[]>>();

/** With 'isQuick', only straight from the pads to that line. */
function shifted(grip: Grip, far: number, isQuick = false, seen?: Moved['ways']): Moved | null {
  const { paths: [n, p], middle, piece, pitch, side, heads, tails, isLoose, obstacles = [], arranged = [false, false] } = grip;
  const heading = headingOf(middle[piece], middle[piece + 1]);
  const on = along(middle[piece], leftOf(heading), far);
  const back = [...middle].reverse();
  // Where it was taken, it is as it was.
  const [first, last] = (Math.abs(far) > TINY && seen) || ['', ''];
  const outs = isQuick ? null : (known.get(grip) ?? new Map<string, (Link & { line: number })[]>());
  if (outs) known.set(grip, outs);
  const start: End = { middle, piece, pitch, side, stays: heads, isLoose: false, obstacles, outs, seen: first, isArranged: arranged[0] };
  const end: End = { middle: back, piece: middle.length - 2 - piece, pitch, side: -side, stays: tails.map((tail) => [...tail].reverse()) as Grip['tails'], isLoose, obstacles, outs, seen: last, isArranged: arranged[1] };
  // The step from a cut depends on where the other end turns.
  const isFirst = isCut(middle, piece) && !isCut(middle, piece + 1);
  const turnsAt = (links: Link[]) => links.map(({ corners }) => corners[corners.length - 1]);
  let after = isFirst ? linksOf(end, on, opposite(heading)) : [];
  const before = linksOf(start, on, heading, turnsAt(after));
  if (!isFirst) after = linksOf(end, on, opposite(heading), isCut(middle, piece) ? [] : turnsAt(before));
  // A route that turns around can run into itself.
  const least = Math.min(pitch, distanceBetween(n, p)) - ROUNDED_MM;
  const room = Math.min(pitch / 4, distance(middle[piece], middle[piece + 1]) / 2);
  let best: { cost: number; found: Moved } | null = null;
  // With the best first, few of them have to be measured.
  [before, after].forEach((links) => links.sort((a, b) => a.cost - b.cost));
  for (const one of before) {
    for (const other of after) {
      let cost = one.cost + other.cost;
      const [a, b] = [one.corners[one.corners.length - 1], other.corners[other.corners.length - 1]];
      if ((best && cost >= best.cost) || dot(minus(b, a), heading) < room) continue;
      if (one.tracks.some((track, net) => dot(minus(other.tracks[net][other.tracks[net].length - 1], track[track.length - 1]), heading) <= 0)) continue;
      const paths = one.tracks.map((track, net) => joined([...track, ...[...other.tracks[net]].reverse()].map(rounded))) as [Point[], Point[]];
      if (distanceBetween(...paths) < least) continue;
      // The whole piece, and not only next to its ends.
      cost += BLOCKED * one.tracks.reduce((sum, track, net) => sum + blockedBy([track[track.length - 1], other.tracks[net][other.tracks[net].length - 1]], net, obstacles), 0);
      if (best && cost >= best.cost) continue;
      const corners = joined([middle[0], ...one.corners, ...[...other.corners].reverse(), ...(isLoose ? [] : [back[0]])]).slice(1, isLoose ? undefined : -1).map(rounded);
      best = { cost, found: { paths, corners, held: heldIn(paths, a, b, pitch * side, Math.abs(far) < TINY ? [isCut(middle, piece), isCut(middle, piece + 1)] : undefined), far, ways: [goneOn(one.way, first), goneOn(other.way, last)] } };
    }
  }
  return best?.found ?? null;
}

interface End extends Pick<Grip, 'middle' | 'piece' | 'pitch' | 'side' | 'isLoose'> {
  /** Each track from its pad to where they go together. */
  stays: [Point[], Point[]];
  obstacles: readonly Obstacle[];
  outs: Map<string, (Link & { line: number })[]> | null;
  /** The way out on screen. */
  seen: string;
  isArranged: boolean;
}

/** The ways to go from an end to that line, the best first: with the pieces that still fit, or with another way out of the pads. */
function linksOf(end: End, on: Point, heading: Point, turns: readonly Point[] = []): Link[] {
  const { middle, piece, pitch, side, isLoose, isArranged } = end;
  if (isLoose && !piece) {
    const tip = along(on, heading, dot(minus(middle[0], on), heading));
    return [{ tracks: [1, -1].map((net) => [along(tip, leftOf(heading), (net * side * pitch) / 2)]) as Link['tracks'], corners: [tip], cost: 0, way: '' }];
  }
  if (isCut(middle, piece) && Math.abs(dot(minus(on, middle[piece]), leftOf(heading))) > 1e-4) return stepsOf(end, on, heading, turns);
  for (let k = piece - 1; k >= 0; k--) {
    const [start, next] = [middle[k], middle[k + 1]];
    const beside = headingOf(start, next);
    const far = crossingOf(start, beside, on, heading);
    const isInLine = far === null;
    if (dot(beside, heading) < -1e-3 || (isInLine && Math.abs(dot(minus(on, start), leftOf(heading))) > 1e-4)) continue;
    const corner = isInLine ? next : along(start, beside, far);
    // Never 90 degrees where there was a diagonal in between: a short one stays.
    const cut = k < piece - 1 && !isInLine && Math.abs(cross(beside, heading)) > 0.99 ? LEAST * pitch * Math.SQRT1_2 : 0;
    const length = dot(minus(corner, start), beside) - cut;
    const isStep = k === piece - 1 && k > 0 && Math.abs(cross(headingOf(middle[k - 1], start), heading)) < 1e-3;
    if (length < Math.min((isStep ? LEAST_STEP : LEAST) * pitch, k === piece - 1 ? distance(start, next) / 2 : Infinity) - TINY) continue;
    const turned = along(corner, heading, cut);
    const kept = tidied([...middle.slice(0, k + 1), along(corner, beside, -cut)], LEAST_STEP * pitch, (part) => joined([...part, turned, along(turned, heading, 1)]));
    if (cut) kept.push(turned);
    const tracks = tracksOf(end, joined([...kept, along(turned, heading, pitch)]));
    if (!tracks) continue;
    const link: Link = { tracks, corners: isInLine ? [...kept.slice(1, -1), corner] : kept.slice(1), cost: 0, way: '' };
    if (k || isLoose) return [link];
    const cost = costOf(link.tracks, on, heading, length) + blockedOf(end, link.tracks, heading) - (isArranged ? ARRANGED : KEPT);
    return preferred([{ ...link, cost, way: wayOf('', OWN, OWN) }, ...bendsOf(end, on, heading), ...outsOf(end, on, heading)], end);
  }
  if (isLoose) return [];
  const outs = outsOf(end, on, heading).map((link) => (isArranged && isAsItWas(link.way) ? { ...link, cost: link.cost - ARRANGED } : link));
  return preferred([...bendsOf(end, on, heading), ...outs], end);
}

/** The way on screen stays unless another one is clearly better: two that are almost as good would take turns. */
const preferred = (links: Link[], { seen }: End) => links.map((link) => (isSeen(link.way, seen) ? { ...link, cost: link.cost - KEPT } : link));

/** Both tracks along a line, after what stays. The last point of the line is only for its heading. Null if what stays does not get to its first turn. */
function tracksOf({ pitch, side, stays, isLoose }: End, line: Point[]): Link['tracks'] | null {
  const tracks = [1, -1].map((net) => parallel(line, (net * side * pitch) / 2));
  const isShort = tracks.some((track, net) => {
    const last = stays[net][stays[net].length - 1];
    return track.slice(isLoose ? 0 : 1).some((point, i) => {
      const at = isLoose ? i : i + 1;
      return at > 0 && dot(minus(point, at === 1 && !isLoose ? last : track[at - 1]), headingOf(line[at - 1], line[at])) < -TINY;
    });
  });
  return isShort ? null : tracks.map((track, net) => (isLoose ? track.slice(0, -1) : [...stays[net], ...track.slice(1, -1)])) as Link['tracks'];
}

/** From a cut to that line: at 45 degrees, and with a piece straight across when that needs more room than there is. The other half stays. 'turns' is where the piece can end. */
function stepsOf(end: End, on: Point, heading: Point, turns: readonly Point[]): Link[] {
  const { middle, piece, pitch } = end;
  const cut = middle[piece];
  const [normal, own, other] = [leftOf(heading), distance(cut, middle[piece + 1]), distance(middle[piece - 1], cut)];
  const aside = dot(minus(on, cut), normal);
  const size = Math.abs(aside);
  const least = LEAST * pitch * Math.SQRT2;
  const lengths = [size, ...[0.75, 0.5, 0.25].map((part) => own * part), least].filter((length) => length === size || (length >= least && length < size));
  // It starts at the cut, or as much before it as the half that moves needs.
  const backsOf = (length: number) => (turns.length ? turns.flatMap((turn) => [1, 0.25].map((left) => Math.max(0, dot(minus(cut, turn), heading) + length + left * pitch))) : [0, length / 2, length]);
  return [...new Set(lengths)].flatMap((length) => [...new Set([0, ...backsOf(length)])].flatMap((early): Link[] => {
    if (other - early < pitch / 4) return [];
    const start = along(cut, heading, -early);
    const rise = (Math.sign(aside) * length) / 2;
    const first = along(along(start, heading, length / 2), normal, rise);
    const second = along(first, normal, aside - 2 * rise);
    const kept = joined([...middle.slice(0, piece), start, first, second, along(along(second, heading, length / 2), normal, rise)]);
    const tracks = tracksOf(end, joined([...kept, along(kept[kept.length - 1], heading, pitch)]));
    // A tiny piece across is only for when nothing else fits.
    const tiny = size - length > TINY && size - length < LEAST * pitch ? 1 : 0;
    return tracks ? [{ tracks, corners: kept.slice(1), cost: length * (Math.SQRT2 - 1) + size - length + early / 5 + tiny, way: '' }] : [];
  }));
}

/** Out of the pads to a line at 45 degrees, and together along it to the one that moves. */
function bendsOf(end: End, on: Point, heading: Point): Link[] {
  const { pitch, side, stays, outs, seen } = end;
  if (!outs) return [];
  return [1, -1].flatMap((turn) => {
    const beside: Point = [(heading[0] - turn * heading[1]) * Math.SQRT1_2, (heading[1] + turn * heading[0]) * Math.SQRT1_2];
    const key = [side, ...stays[0][0], ...beside.map((part) => part.toFixed(3))].join();
    if (!outs.has(key)) outs.set(key, linesOf(end, beside).flatMap((line, at) => outsOf(end, line, beside).map((link) => ({ ...link, line: at, way: `${turn} ${at}${link.way}` })).sort((a, b) => a.cost - b.cost)));
    const done = new Set<number>();
    return outs.get(key)!.flatMap(({ tracks: out, corners: [start], line, way }): Link[] => {
      if (done.has(line) && !isSeen(way, seen)) return [];
      const length = crossingOf(start, beside, on, heading)!;
      if (length < pitch / 2) return [];
      done.add(line);
      const corner = along(start, beside, length);
      const tracks = [1, -1].map((net, i) => joined([...out[i], ...parallel([start, corner, along(corner, heading, pitch)], (net * side * pitch) / 2).slice(1, -1)])) as Link['tracks'];
      return [{ tracks, corners: [start, corner], cost: costOf(tracks, on, heading, length) + blockedOf(end, tracks, heading), way }];
    });
  });
}

/** A point of each line with that heading that can go out between the pads. */
function linesOf({ pitch, side, stays: [[n], [p]] }: End, heading: Point): Point[] {
  const normal = leftOf(heading);
  const [a, b] = [dot(n, normal) - (side * pitch) / 2, dot(p, normal) + (side * pitch) / 2];
  const [low, high] = [Math.min(a, b), Math.max(a, b)];
  const places = [...BETWEEN.map((part) => a + (b - a) * part), ...PAST.flatMap((far) => [low - far, high + far])];
  return places.map((place) => along(along([0, 0], normal, place), heading, dot(n, heading)));
}

/** The ways out of the pads to that line, each track on its own until they are together. */
function outsOf(end: End, on: Point, heading: Point): Link[] {
  const { pitch, side, stays } = end;
  const normal = leftOf(heading);
  const options = stays.map((stay, net) => {
    const lane = along(on, normal, ((net ? -side : side) * pitch) / 2);
    const pad = stay[0];
    const aside = dot(minus(lane, pad), normal);
    const [size, away] = [Math.abs(aside), opposite(normal)];
    const across = aside < 0 ? away : normal;
    if (size < TINY * 10) return [{ track: [pad], way: IN_LINE }];
    const diagonal = (from: Point, length: number) => along(along(from, across, length), heading, length);
    // The outer track turns a bit later, to stay apart.
    const found = OUTS.flatMap((out) => [out, out + pitch * Math.tan(Math.PI / 8)]).map((out, i) => {
      const turn = along(pad, heading, out);
      return { track: [pad, turn, diagonal(turn, size)], way: `out ${i}` };
    });
    for (const [i, length] of [...DIAGONALS, size / 2].entries()) {
      if (length >= size) continue;
      const turn = along(pad, across, size - length);
      found.push({ track: [pad, turn, diagonal(turn, length)], way: `across ${i}` });
    }
    // As it was, longer or shorter: first the piece across, to close at the same place.
    const last = stay.length - 1;
    const kept = last === 2 && Math.abs(dot(headingOf(pad, stay[1]), heading)) < 1e-3 ? dot(minus(stay[2], stay[1]), heading) : 0;
    if (kept > SHORTEST_MM) {
      const own = (length: number) => [pad, along(pad, across, size - length), diagonal(along(pad, across, size - length), length)];
      const lengths = Array.from({ length: Math.max(0, Math.ceil((size - kept) / LONGER_MM)) }, (_, i) => kept + i * LONGER_MM);
      // Beside something it closes farther from the pads, as little as it can.
      const track = [...lengths, size].map(own).find((one) => !blockedBy(goingOn(one, heading), net, end.obstacles)) ?? own(Math.min(kept, size));
      return [...found, { track, way: OWN }];
    }
    const before = last ? headingOf(stay[last - 1], stay[last]) : heading;
    const rate = dot(before, normal);
    if (last && Math.abs(rate) > 1e-3 && dot(before, heading) > 1e-3) {
      const length = dot(minus(lane, stay[last - 1]), normal) / rate;
      if (length > SHORTEST_MM) found.push({ track: [...stay.slice(0, -1), along(stay[last - 1], before, length)], way: OWN });
    }
    return found;
  });
  // Each track on its own: every couple of them would measure the same again.
  const [ns, ps] = options.map((found, net) => found.map(({ track, way }) => {
    const path = joined(track);
    return { path, way, blocked: BLOCKED * blockedBy(goingOn(path, heading), net, end.obstacles) };
  }));
  return ns.flatMap((n) => ps.map((p): Link => {
    const tracks: Link['tracks'] = [n.path, p.path];
    const reached = Math.max(...tracks.map((track) => dot(minus(track[track.length - 1], on), heading)));
    return { tracks, corners: [along(on, heading, reached)], cost: costOf(tracks, on, heading) + n.blocked + p.blocked - (n.way === OWN && p.way === OWN ? STAY : 0), way: wayOf('', n.way, p.way) };
  })).filter(({ tracks }) => {
    const [n, p] = tracks.map((track) => [...track, along(track[track.length - 1], heading, pitch)]);
    return distanceBetween(n, p) > Math.min(pitch, distance(stays[0][0], stays[1][0])) - ROUNDED_MM;
  });
}

/** With a bit of what goes on after it. */
const goingOn = (track: Point[], heading: Point) => [...track, along(track[track.length - 1], heading, AHEAD_MM)];

/** What it costs to touch something, with a bit of what goes on after it. */
const blockedOf = ({ obstacles }: End, tracks: Link['tracks'], heading: Point) =>
  BLOCKED * tracks.reduce((sum, track, net) => sum + blockedBy(goingOn(track, heading), net, obstacles), 0);

/** In mm of track, without what it goes forward: that is track that the rest saves. 'coupled' is how much of it both go together: far from each other they are not a pair. */
export function costOf(tracks: Link['tracks'], on: Point, heading: Point, coupled = 0): number {
  const ends = tracks.map((track) => dot(minus(track[track.length - 1], on), heading));
  const together = Math.max(...ends);
  const wholes = tracks.map((track, net) => joined([...track, along(track[track.length - 1], heading, together - ends[net] + AHEAD_MM)]));
  const lengths = wholes.map(lengthOf);
  return lengths[0] + lengths[1] - 2 * together + APART * (lengths[0] + lengths[1] - 2 * coupled) + UNEVEN * Math.abs(lengths[0] - lengths[1])
    + wholes.reduce((sum, path) => sum + turnsOf(path) + (path.length - 2) * 0.1 + kinksOf(path), 0);
}
