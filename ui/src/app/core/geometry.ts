export type Point = readonly [number, number];

export function distance(a: Point, b: Point): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

export function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const length2 = dx * dx + dy * dy;
  const t = length2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length2)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

export function distanceToPath(p: Point, path: readonly Point[]): number {
  let best = Infinity;
  for (let i = 1; i < path.length; i++) best = Math.min(best, distanceToSegment(p, path[i - 1], path[i]));
  return best;
}

/** Points spread every `step` along a path, with the normal of the segment. */
export function samplePath(path: readonly Point[], step: number): { point: Point; normal: Point }[] {
  const samples: { point: Point; normal: Point }[] = [];
  let next = 0;
  let travelled = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    const length = distance(a, b);
    if (!length) continue;
    const ux = (b[0] - a[0]) / length;
    const uy = (b[1] - a[1]) / length;
    while (next <= travelled + length) {
      const d = next - travelled;
      samples.push({ point: [a[0] + ux * d, a[1] + uy * d], normal: [uy, -ux] });
      next += step;
    }
    travelled += length;
  }
  return samples;
}

export function toPath(points: readonly Point[], close = false): string {
  return points.map((p, i) => `${i ? 'L' : 'M'}${p[0]} ${p[1]}`).join('') + (close ? 'Z' : '');
}
