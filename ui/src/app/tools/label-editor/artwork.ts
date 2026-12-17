import { Point } from '../../core/geometry';
import { Item, MetricOf, outline, pointsOf, textBox } from './design';

/**
 * Steps that add ink or cut what is already there. The preview paints them on a mask
 * and Python turns them into polygons: tools/label_editor/artwork.py.
 */
export type Step = { add: boolean; item: string } & (
  | { kind: 'area'; points: Point[] }
  | { kind: 'border' | 'hatch'; points: Point[]; width: number }
  | { kind: 'line'; points: Point[]; width: number }
  | { kind: 'text'; x: number; y: number; angle: number; text: string; font: string; size: number; bold: boolean }
);

/** Between centers of hatch lines, in line widths. */
export const HATCH_PITCH = 3;

export function stepsOf(items: readonly Item[], metricOf: MetricOf): Step[] {
  return items.flatMap((item): Step[] => {
    if (item.kind === 'line') {
      return [{ kind: 'line', add: true, item: item.id, points: item.points, width: item.width }];
    }
    if (item.kind === 'text') {
      if (!item.text.trim()) return [];
      const { x, y, angle, text, font, size, bold } = item;
      const letters: Step = { kind: 'text', add: item.look === 'plain', item: item.id, x, y, angle, text, font, size, bold };
      if (item.look !== 'boxed') return [letters];
      return [{ kind: 'area', add: true, item: item.id, points: textBox(item, metricOf(item)) }, letters];
    }
    const points = outline(pointsOf(item), item.corners);
    switch (item.fill) {
      case 'outline':
        return [{ kind: 'border', add: true, item: item.id, points, width: item.stroke }];
      case 'hatch':
        return [{ kind: 'hatch', add: true, item: item.id, points, width: item.stroke }];
      default:
        return [{ kind: 'area', add: item.fill === 'solid', item: item.id, points }];
    }
  });
}
