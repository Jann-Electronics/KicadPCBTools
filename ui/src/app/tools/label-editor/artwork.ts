import { Point, toPath } from '../../core/geometry';
import { Hatch, hatchOf, Item, MetricOf, pathOf, ringsOf, textBox } from './design';

/**
 * Steps that add ink or cut what is already there. The preview paints them on a mask
 * and Python turns them into polygons: tools/label_editor/artwork.py.
 */
export type Step = { add: boolean; item: string } & (
  | ({ kind: 'area' } & Area)
  | ({ kind: 'border'; width: number } & Area)
  | ({ kind: 'hatch'; width: number } & Hatch & Area)
  | { kind: 'line'; points: Point[]; width: number }
  | { kind: 'text'; x: number; y: number; angle: number; text: string; font: string; size: number; bold: boolean }
);

/** Of several rings, what is inside an even number of them is a hole. */
type Area = { points: Point[] } | { rings: Point[][] };

/** Something a drawing is cut around. With 'line' only its stroke counts, of that width. */
export interface CutPath {
  d: string;
  transform?: string;
  line?: number;
}

/** About what these steps print, to cut another drawing around it before KiCad has it. */
export function inkOf(steps: readonly Step[], metricOf: MetricOf, [x, y]: Point): CutPath[] {
  const transform = `translate(${x} ${y})`;
  return steps.filter(({ add }) => add).map((step): CutPath => {
    if (step.kind === 'line') return { d: toPath(step.points), transform, line: step.width };
    if (step.kind === 'text') {
      return { d: metricOf({ ...step, id: step.item }).path, transform: `${transform} translate(${step.x} ${step.y}) rotate(${-step.angle})` };
    }
    const d = ('rings' in step ? step.rings : [step.points]).map((ring) => toPath(ring, true)).join('');
    return step.kind === 'border' ? { d, transform, line: step.width } : { d, transform };
  });
}

export function stepsOf(items: readonly Item[], metricOf: MetricOf): Step[] {
  return items.flatMap((item): Step[] => {
    if (item.kind === 'line') {
      return [{ kind: 'line', add: true, item: item.id, points: pathOf(item), width: item.width }];
    }
    if (item.kind === 'text') {
      if (!item.text.trim()) return [];
      const { x, y, angle, text, font, size, bold } = item;
      const letters: Step = { kind: 'text', add: item.look === 'plain', item: item.id, x, y, angle, text, font, size, bold };
      if (item.look !== 'boxed') return [letters];
      return [{ kind: 'area', add: true, item: item.id, points: textBox(item, metricOf(item)) }, letters];
    }
    const area: Area = item.kind === 'art' ? { rings: ringsOf(item) } : { points: pathOf(item) };
    switch (item.fill) {
      case 'outline':
        return [{ kind: 'border', add: true, item: item.id, ...area, width: item.stroke }];
      case 'hatch':
        return [{ kind: 'hatch', add: true, item: item.id, ...area, width: item.stroke, ...hatchOf(item) }];
      default:
        return [{ kind: 'area', add: item.fill === 'solid', item: item.id, ...area }];
    }
  });
}
