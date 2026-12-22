import { listNames } from '../../core/losses';
import { Item } from './design';

/** What the drawing runs into, by component reference. Python finds it: tools/label_editor/collisions.py. */
export interface Clash {
  pads: string[];
  /** Vias without solder mask, or openings drawn in it. */
  bare: boolean;
  silk: string[];
  label: boolean;
  loose: boolean;
  outside: boolean;
  /** The board's edge does not close, so it was not checked. */
  openEdge: boolean;
  /** Something was taken out around pads or silkscreen. */
  cut: boolean;
  /** Nothing is left of it after the cut. */
  empty: boolean;
  /** An imported drawing has parts too thin to print well. */
  fine: boolean;
  /** Area in common, seen from the side being edited. */
  mark: string;
}

/** Common limits. Each manufacturer has its own. */
export const FINE_LINE_MM = 0.15;
export const FINE_TEXT_MM = 0.8;

export function isFine(item: Item): boolean {
  if (item.kind === 'text') return item.size < FINE_TEXT_MM;
  if (item.kind === 'line') return item.width < FINE_LINE_MM;
  return (item.fill === 'outline' || item.fill === 'hatch') && item.stroke < FINE_LINE_MM;
}

export function clashWarnings(clash: Clash): string[] {
  const silk = [
    clash.silk.length ? `the silkscreen of ${listNames(clash.silk)}` : '',
    clash.label ? 'another drawing' : '',
    clash.loose ? 'loose silkscreen' : '',
  ].filter(Boolean);
  return [
    clash.pads.length ? `It covers pads of ${listNames(clash.pads)}: that part is not printed.` : '',
    clash.bare ? 'It covers places without solder mask: that part is not printed.' : '',
    clash.empty && clash.cut ? 'Nothing is left of it after cutting it.' : '',
    clash.outside ? 'Part of it is outside the board.' : '',
    silk.length ? `It is over ${silk.join(', ').replace(/, (another|loose)([^,]*)$/, ' and $1$2')}.` : '',
    clash.fine ? `Parts of the imported drawing are thinner than ${FINE_LINE_MM} mm, and many manufacturers do not print them well. Make it larger.` : '',
    clash.openEdge ? 'The lines on Edge.Cuts do not close, so the edge of the board is not checked.' : '',
  ].filter(Boolean);
}

export function fineWarning(items: readonly Item[]): string {
  const fine = items.filter(isFine);
  const what = [
    fine.some((item) => item.kind !== 'text') ? `lines under ${FINE_LINE_MM} mm` : '',
    fine.some((item) => item.kind === 'text') ? `texts under ${FINE_TEXT_MM} mm` : '',
  ].filter(Boolean);
  return what.length ? `It has ${what.join(' and ')}. Many manufacturers do not print them well: check with yours.` : '';
}
