import { Point } from '../../core/geometry';
import { keyOf } from './frame';
import { BoardPair, Link, nameOf } from './pairs';
import { Sketch, Status } from './sketch';

/** A line of the list: something to route, or what is routed. */
export interface Row {
  id: string;
  label: string;
  points: Point[];
  state: string;
  isDone: boolean;
  /** What marks it in the drawing. */
  mark: string;
  link: { ends: [string, string]; isOpen: boolean } | null;
  section: string;
  /** What is drawn there, if the link does not tell. */
  trace?: number;
}

/** What joins two places of a pair, by their keys. */
export interface PairLink extends Link {
  id: string;
  ends: [string, string];
  pair: BoardPair;
  status: Status;
}

const STATUS: Record<Status, string> = { '': '', half: 'Half way', done: 'Drawn' };

export function allLinksOf(sketch: Sketch): PairLink[] {
  return sketch.links().flatMap(({ pair, links }) => links.map((link) => {
    const ends = link.places.map((at) => keyOf(pair.places[at])) as [string, string];
    return { ...link, pair, id: ends.join(), ends };
  }));
}

/** By pair: what is missing, and what is routed. */
export function rowsOf(sketch: Sketch, links: readonly PairLink[]): { name: string; note: string; rows: Row[] }[] {
  const [routed, changed] = [sketch.routed(), sketch.drawn().filter(({ trace }) => sketch.isChange(trace))];
  return sketch.pairs().map((pair) => {
    const nets = pair.nets.join();
    const own = routed.filter(({ section }) => section.nets.join() === nets);
    const isBetween = (ends: readonly (string | null)[], link: { ends: string[] }) => link.ends.every((key) => ends.includes(key));
    const missing = links.filter((link) => link.pair === pair);
    const rows: Row[] = missing.map((link) => {
      const deleted = own.find(({ section, isGone }) => isGone && isBetween(section.ends, link));
      const change = changed.find(({ trace }) => isBetween([trace.start, trace.end], link))?.trace.replaces;
      const label = deleted?.section.label ?? sketch.sections().find((section) => section.id === change)?.label ?? link.label;
      return {
        id: link.id, label, points: link.points, mark: link.keys.join(), isDone: link.status === 'done', section: deleted?.section.id ?? '',
        state: change ? 'Changed' : link.status ? STATUS[link.status] : deleted ? 'Deleted' : '', link: { ends: link.ends, isOpen: link.status !== 'done' },
      };
    });
    const listed = new Set(rows.map(({ section }) => section));
    for (const { section, isGone } of own.filter(({ section }) => !listed.has(section.id))) {
      rows.push({ id: section.id, label: section.label, points: section.tracks.flatMap(({ path }) => path).concat(section.vias.map(({ at }) => at)), mark: section.id, isDone: false, state: isGone ? 'Deleted' : 'In KiCad', link: null, section: section.id });
    }
    // Its ends can be joined through other tracks too.
    for (const { trace, paths } of changed.filter((one) => one.pair === pair && !missing.some((link) => isBetween([one.trace.start, one.trace.end], link)))) {
      const label = sketch.sections().find(({ id }) => id === trace.replaces)!.label;
      rows.push({ id: trace.replaces!, label, points: paths.flatMap((both) => both?.flat() ?? []), mark: '', isDone: true, state: 'Changed', link: null, section: '', trace: trace.id });
    }
    const note = pair.alone.length ? `Only ${pair.alone.join(' and ')} is missing a track. Route it in KiCad.` : rows.length ? '' : 'Routed';
    return { name: nameOf(pair.nets), note, rows };
  });
}
