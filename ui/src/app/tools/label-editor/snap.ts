import { distance, Point } from '../../core/geometry';
import { round } from './design';

export interface Snap {
  point: Point;
  /** Coordinates lined up with another point, to draw its guide. */
  guideX: number | null;
  guideY: number | null;
  /** Centers it lined up with, to mark them. */
  marks?: Point[];
}

/**
 * Snaps the point to a target if it is almost on top of it. Otherwise it snaps each axis separately
 * to the grid, or to a neighbour if one is close.
 */
export function snap(at: Point, step: number, neighbours: readonly Point[], targets: readonly Point[], reach: number): Snap {
  const target = targets.find((p) => distance(p, at) <= reach / 2);
  if (target) return { point: target, guideX: target[0], guideY: target[1] };
  const [x, y] = at;
  // With half the step, the neighbours would always win over the grid.
  const near = Math.min(reach, step / 4);
  const guideX = closest(x, neighbours.map((p) => p[0]), near);
  const guideY = closest(y, neighbours.map((p) => p[1]), near);
  const toGrid = (value: number) => round(Math.round(value / step) * step);
  return { point: [guideX ?? toGrid(x), guideY ?? toGrid(y)], guideX, guideY };
}

/** The closest target on each axis, or null if none is within reach. */
export function align(at: Point, targets: readonly Point[], reach: number): { x: Point | null; y: Point | null } {
  const best = (axis: 0 | 1) => {
    const away = (p: Point) => Math.abs(p[axis] - at[axis]);
    return targets
      .filter((p) => away(p) <= reach)
      // Among the ones in the same row, the closest one is marked.
      .reduce<Point | null>((a, b) => {
        if (!a) return b;
        const difference = away(b) - away(a);
        return Math.abs(difference) > 1e-4 ? (difference < 0 ? b : a) : distance(b, at) < distance(a, at) ? b : a;
      }, null);
  };
  return { x: best(0), y: best(1) };
}

function closest(value: number, options: number[], reach: number): number | null {
  let best: number | null = null;
  for (const option of options) {
    const distance = Math.abs(option - value);
    if (distance <= reach && (best === null || distance < Math.abs(best - value))) best = option;
  }
  return best;
}
