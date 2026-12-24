import { Point } from '../../core/geometry';
import { Outcome } from '../../core/job';
import { Drawn } from './frame';
import { nameOf } from './pairs';
import { layersOf } from './trace';

/** A route that is suggested. */
export interface Way {
  id: 'even' | 'beside' | 'apart';
  /** Of N and of P, in mm. */
  lengths: [number, number];
  /** What both tracks go side by side, in mm. */
  coupled: number;
  paths: [Point[], Point[]];
}

export interface Result {
  pairs: number;
  tracks: number;
  vias: number;
  refilled: boolean;
  refill_error: string;
}

/** What Apply does. */
export interface Changes {
  added: number;
  changed: number;
  deleted: number;
}

const mm = (value: number) => `${value.toFixed(2)} mm`;

export function lengthsOf(name: string, [n, p]: readonly number[]): string {
  return `${name}: N ${mm(n)}, P ${mm(p)}. Difference ${mm(Math.abs(n - p))}.`;
}

/** "1 new, 2 changed" */
export function textOf({ added, changed, deleted }: Changes): string {
  return [added ? `${added} new` : '', changed ? `${changed} changed` : '', deleted ? `${deleted} deleted` : ''].filter(Boolean).join(', ');
}

export function detailOf({ lengths: [n, p], coupled }: Way): string {
  const share = Math.round((200 * coupled) / (n + p));
  return `N ${mm(n)}, P ${mm(p)}. Difference ${mm(Math.abs(n - p))}. ${coupled ? `${Math.min(share, 100)}% side by side.` : 'Not side by side.'}`;
}

export function describe({ pairs, tracks, vias, refilled, refill_error }: Result, changes: Changes, hasZones: boolean): Outcome {
  const placed = `${tracks} tracks${vias ? ` and ${vias} vias` : ''}`;
  return {
    title: changes.changed + changes.deleted ? `Applied to KiCad: ${textOf(changes)}` : `${pairs > 1 ? `${pairs} pairs` : 'Pair'} placed with ${placed}`,
    detail: [
      refill_error ? `The zones were not refilled: ${refill_error}` : '',
      hasZones && !refilled ? 'Press B in KiCad to refill the zones.' : '',
      `To undo, press Ctrl+Z in KiCad ${refilled ? 'twice' : 'once'}.`,
    ].filter(Boolean).join('\n'),
    tone: refill_error ? 'warn' : 'ok',
  };
}

/** Which of its sizes is below what the board allows. KiCad would report it. */
export function smallOf({ pair, trace, measures, shape }: Drawn): string {
  const { rules } = pair;
  const name = nameOf(pair.nets);
  for (const layer of layersOf(trace)) {
    const [width, gap] = [measures.width(layer), measures.gap(layer)];
    if (!(width > 0 && gap > 0)) return `The net class of ${name} has no width or gap for differential pairs. Type them here.`;
    if (width < rules.least_width - 1e-6) return `The width of ${name} is below ${rules.least_width} mm, the minimum of the board.`;
    if (gap < rules.pair_clearance - 1e-6) return `The gap of ${name} is below ${rules.pair_clearance} mm, the least between its tracks.`;
  }
  if (!shape.vias.length) return '';
  if (measures.via < rules.least_via - 1e-6) return `The vias of ${name} are below ${rules.least_via} mm, the minimum of the board.`;
  if (measures.drill < rules.least_drill - 1e-6) return `The via hole of ${name} is below ${rules.least_drill} mm, the minimum of the board.`;
  if ((measures.via - measures.drill) / 2 < rules.least_ring - 1e-6) return `The vias of ${name} leave less than ${rules.least_ring} mm of copper around the hole.`;
  return '';
}
