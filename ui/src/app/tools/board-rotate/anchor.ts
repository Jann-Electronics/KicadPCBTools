import { itemAt, Pickable } from '../../core/board-picker';
import { distance, Point } from '../../core/geometry';
import { Side } from './turn';

/** A place on the board that can be turned around. */
export interface Target {
  /** '' if it does not belong to an object that can be found again when the board is read again. */
  id: string;
  name: string;
  point: Point;
  /** Component id, at its center and at its pads. */
  component?: string;
}

/** The rectangle around its pads. */
export interface Component extends Pickable {
  name: string;
}

/** What the next click on the board chooses; '' if it is not waiting for one. */
export type Picking = '' | 'any' | 'component' | 'pad';

export interface Places {
  middle: Point | null;
  grid: Point;
  drill: Point;
  components: Component[];
  pads: { id: string; number: string; component: string; x: number; y: number }[];
  sides: Side[];
}

export const CENTER = 'center';
const SAME_PLACE = 1e-3;
const FREE_STEP = 0.5;

/** Where two match, the first one wins. */
export function targetsOf({ middle, grid, drill, components, pads, sides }: Places): Target[] {
  const names = new Map(components.map((c) => [c.id, c.name]));
  return [
    ...(middle ? [{ id: CENTER, name: 'Board center', point: middle }] : []),
    ...components.map((c) => ({ id: c.id, name: `${c.name} center`, point: [c.x, c.y] as Point, component: c.id })),
    ...pads.map((p) => ({
      id: p.id,
      name: `${names.get(p.component) ?? ''} ${padName(p.number)}`.trim(),
      point: [p.x, p.y] as Point,
      component: p.component,
    })),
    ...sides.flatMap(({ from, to }) => [from, to].map((point) => ({ id: '', name: 'Corner', point }))),
    ...sides.map(({ from, to }) => ({
      id: '',
      name: 'Middle of a side',
      point: [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2] as Point,
    })),
    { id: 'grid', name: 'Grid origin', point: grid },
    { id: 'drill', name: 'Drill origin', point: drill },
  ];
}

function padName(number: string): string {
  return number ? `pad ${number}` : 'pad without number';
}

/** The pad that covers this point. */
export function padUnder(at: Point, pads: readonly Pickable[], targets: readonly Target[]): Target | undefined {
  const pad = itemAt(pads, at);
  return pad && targets.find((t) => t.id === pad.id);
}

/** What a click chooses without asking for it first: a pad, or the component if it is between its pads. */
export function objectUnder(at: Point, { components, pads }: Pick<Places, 'components'> & { pads: readonly Pickable[] }, targets: readonly Target[]): Target | undefined {
  const component = itemAt(components, at);
  return padUnder(at, pads, targets) ?? (component && targets.find((t) => t.id === component.id));
}

/** Only one kind, the one under the pointer or the closest within reach. */
export function pickKind(kind: 'component' | 'pad', at: Point, places: Parameters<typeof objectUnder>[1], targets: readonly Target[], reach: number): Target | null {
  const under = objectUnder(at, places, targets);
  const found = kind === 'component' ? targets.find((t) => under && t.id === under.component) : under && kindOf(under) === 'pad' ? under : undefined;
  return found ?? nearest(at, targets.filter((t) => kindOf(t) === kind), reach);
}

/** 'component', 'pad', the id of a fixed place, or '' for a place that is not an object. */
export function kindOf({ id, component }: Target): string {
  return component ? (id === component ? 'component' : 'pad') : id;
}

/** The place closest to the pointer, the pad under it if none is within reach, or a free point. */
export function pick(at: Point, targets: readonly Target[], reach: number, pads: readonly Pickable[] = []): Target {
  return nearest(at, targets, reach) ?? padUnder(at, pads, targets) ?? free([toStep(at[0]), toStep(at[1])]);
}

/** The chosen one, on the board as it is now. */
export function locate(chosen: Target, targets: readonly Target[]): Target {
  const find = (id: string) => targets.find((t) => t.id === id);
  if (chosen.id) return find(chosen.id) ?? find(CENTER) ?? chosen;
  return { ...(nearest(chosen.point, targets, SAME_PLACE) ?? free(chosen.point)), point: chosen.point };
}

export function turnPoint([x, y]: Point, [cx, cy]: Point, degrees: number): Point {
  const angle = (degrees * Math.PI) / 180;
  const [dx, dy] = [x - cx, y - cy];
  return [cx + dx * Math.cos(angle) + dy * Math.sin(angle), cy + dy * Math.cos(angle) - dx * Math.sin(angle)];
}

/** Rectangle with all the circles of this radius and, if given, one more point. */
export function frame(centers: readonly Point[], radius: number, extra: Point | null): number[] {
  const xs = centers.flatMap(([x]) => [x - radius, x + radius]);
  const ys = centers.flatMap(([, y]) => [y - radius, y + radius]);
  if (extra) {
    xs.push(extra[0]);
    ys.push(extra[1]);
  }
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

function free(point: Point): Target {
  return { id: '', name: 'Point', point };
}

function nearest(at: Point, targets: readonly Target[], reach: number): Target | null {
  let best: Target | null = null;
  let shortest = reach;
  for (const target of targets) {
    const away = distance(target.point, at);
    if (away > shortest || (best && away > shortest - SAME_PLACE)) continue;
    best = target;
    shortest = away;
  }
  return best;
}

function toStep(value: number): number {
  return Math.round(value / FREE_STEP) * FREE_STEP;
}
