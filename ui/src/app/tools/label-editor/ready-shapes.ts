import { Point } from '../../core/geometry';
import { ellipse, Item, poly, Poly, Rect, rect, round } from './design';

/** A drawing to start from. Once placed it is a common item. */
export interface ReadyShape {
  name: string;
  /** Keeps its proportions while it is drawn. */
  isEven: boolean;
  /** Side of the box when it is placed without dragging. */
  size: number;
  make: (box: Rect) => Item;
}

/** `points` go from -1 to 1 in each direction. */
const polygon = (points: Point[], bulges?: number[]) => ({ x, y, width, height }: Rect): Poly => {
  const placed = points.map(([px, py]): Point => [round(x + (px * width) / 2), round(y + (py * height) / 2)]);
  return { ...poly(placed), ...(bulges && { bulges }) };
};

const around = (count: number, radius: (i: number) => number): Point[] =>
  Array.from({ length: count }, (_, i): Point => {
    const angle = (2 * Math.PI * i) / count - Math.PI / 2;
    return [radius(i) * Math.cos(angle), radius(i) * Math.sin(angle)];
  });

/** Half the width of a stroke of the signs. */
const A = 0.3;
const QUARTER = Math.tan(Math.PI / 8);

export const READY_SHAPES: ReadyShape[] = [
  { name: 'Triangle', isEven: false, size: 2, make: polygon([[0, -1], [1, 1], [-1, 1]]) },
  { name: 'Hexagon', isEven: true, size: 2, make: polygon(around(6, () => 1)) },
  { name: 'Star', isEven: true, size: 2, make: polygon(around(10, (i) => (i % 2 ? 0.4 : 1))) },
  { name: 'Arrow', isEven: false, size: 2, make: polygon([[-1, -0.35], [0.1, -0.35], [0.1, -1], [1, 0], [0.1, 1], [0.1, 0.35], [-1, 0.35]]) },
  { name: 'Half circle', isEven: true, size: 2, make: polygon([[-1, 0.5], [0, -0.5], [1, 0.5]], [QUARTER, QUARTER, 0]) },
  { name: 'Plus', isEven: true, size: 2, make: polygon([[-A, -1], [A, -1], [A, -A], [1, -A], [1, A], [A, A], [A, 1], [-A, 1], [-A, A], [-1, A], [-1, -A], [-A, -A]]) },
  { name: 'Minus', isEven: true, size: 2, make: ({ x, y, width, height }) => rect({ x, y, width, height: round(height * A) }) },
  { name: 'Pin 1 dot', isEven: true, size: 1, make: ({ x, y, width, height }) => ellipse({ x, y, width, height }) },
];
