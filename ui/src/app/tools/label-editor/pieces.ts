import { Point } from '../../core/geometry';
import {
  Around, boundsOf, boundsOfAll, flip, isBoxed, Item, MetricOf, middle, move, newId, overlap, Pose, resolve, rotate, round, turn,
} from './design';

/** What does not come from the items of a piece. */
export interface About {
  /** The 0 its items are stored from, measured like them. The lines of a hatch are counted from here. */
  zero: Point;
  cut: Around;
}

/**
 * Everything on both sides of the board. The positions are measured from `origin`, seen from the side being edited.
 * A piece is what KiCad has as one drawing: a group, or an item without one.
 */
export interface Scene {
  back: boolean;
  origin: Point;
  /** Component the origin came from, or ''. */
  reference: string;
  items: readonly Item[];
  /** Those of the other side, seen from there. */
  other: readonly Item[];
  about: Readonly<Record<string, About>>;
}

export interface Piece extends About {
  key: string;
  back: boolean;
  items: readonly Item[];
  /** Where its items are measured from, on the board. */
  origin: Point;
}

/** A piece as it is kept in KiCad: measured from its own 0, and only with the groups it has inside. */
export interface Stored {
  items: readonly Item[];
  origin: Point;
  back: boolean;
  cut: Around;
}

const NAMES: Record<Item['kind'], string> = { rect: 'Rectangle', ellipse: 'Ellipse', poly: 'Polygon', art: 'Imported drawing', line: 'Line', text: 'Text' };

export function keyOf(item: Item): string {
  return item.group ?? item.id;
}

/** For a new piece with these items. */
export function keyFor(items: readonly Item[]): string {
  return items.length === 1 ? items[0].id : newId();
}

export function kindOf(item: Item): string {
  return NAMES[item.kind];
}

/** Its texts, or what it is made of. */
export function nameOf(items: readonly Item[]): string {
  const words = items.map((item) => (item.kind === 'text' ? item.text.trim() : item.kind === 'art' ? item.name : '')).filter(Boolean);
  return words.join(', ') || (items.length === 1 ? kindOf(items[0]) : `Group of ${items.length}`);
}

/** Does it print something by itself? */
export function isInk(item: Item): boolean {
  if (item.kind === 'text') return item.look !== 'cut';
  return item.kind === 'line' || item.fill !== 'cut';
}

function sideOf(scene: Scene, back: boolean): { items: readonly Item[]; origin: Point } {
  const { origin: [x, y] } = scene;
  return back === scene.back ? { items: scene.items, origin: scene.origin } : { items: scene.other, origin: [round(-x), y] };
}

function withSide(scene: Scene, back: boolean, items: readonly Item[]): Scene {
  return back === scene.back ? { ...scene, items } : { ...scene, other: items };
}

export function piecesOf(scene: Scene): Piece[] {
  return [scene.back, !scene.back].flatMap((back) => {
    const { items, origin } = sideOf(scene, back);
    const pieces = new Map<string, Item[]>();
    for (const item of items) {
      const key = keyOf(item);
      const known = pieces.get(key);
      if (known) known.push(item);
      else pieces.set(key, [item]);
    }
    return [...pieces].map(([key, own]) => ({ key, back, items: own, origin, ...scene.about[key] }));
  });
}

const known = new WeakMap<Item, { x: number; y: number; text: string }>();

function textOf(item: Item, [x, y]: Point): string {
  const last = known.get(item);
  if (last?.x === x && last.y === y) return last.text;
  const text = JSON.stringify({ ...move(item, x, y), group: undefined });
  known.set(item, { x, y, text });
  return text;
}

/** What a piece looks like on the board, wherever it is measured from. */
export function contentOf({ items, origin, zero, back, cut }: Piece): string {
  const place = [round(origin[0] + zero[0]), round(origin[1] + zero[1])];
  return [back, ...place, JSON.stringify(cut), ...items.map((item) => textOf(item, origin))].join('\n');
}

export function toStored({ items, origin, zero: [x, y], back, cut }: Piece, metricOf: MetricOf): Stored {
  return {
    items: resolve(items, metricOf).map(({ inner, ...item }) => ({ ...move(item as Item, -x, -y), group: inner })),
    origin: [round(origin[0] + x), round(origin[1] + y)],
    back,
    cut,
  };
}

/** Gives other ids to the items that repeat one of `taken`: KiCad copies a drawing with its design. */
export function withFreshIds(items: readonly Item[], taken: ReadonlySet<string>): Item[] {
  const ids = new Map(items.map((item) => [item.id, taken.has(item.id) ? newId() : item.id]));
  return items.map((item) => {
    const fresh = { ...item, id: ids.get(item.id)! };
    return isBoxed(fresh) && fresh.fit ? { ...fresh, fit: { ...fresh.fit, text: ids.get(fresh.fit.text) ?? fresh.fit.text } } : fresh;
  });
}

export function has(scene: Scene, key: string): boolean {
  return [...scene.items, ...scene.other].some((item) => keyOf(item) === key);
}

export function without(scene: Scene, key: string): Scene {
  if (!has(scene, key)) return scene;
  const rest = (items: readonly Item[]) => items.filter((item) => keyOf(item) !== key);
  return { ...scene, items: rest(scene.items), other: rest(scene.other) };
}

/** Puts a piece where it says, in place of the one with that key if there is one. */
export function put(scene: Scene, key: string, { items, origin, back, cut }: Stored): Scene {
  const side = sideOf(scene, back);
  const zero: Point = [round(origin[0] - side.origin[0]), round(origin[1] - side.origin[1])];
  const isAlone = items.length === 1 && items[0].id === key;
  // A group with everything inside says nothing.
  const isDivided = items.some((item) => item.group !== items[0].group);
  const own = items.map((item) => ({ ...move(item, ...zero), group: isAlone ? undefined : key, inner: isDivided ? item.group : undefined }));
  const at = side.items.findIndex((item) => keyOf(item) === key);
  const cleared = without(scene, key);
  const rest = sideOf(cleared, back).items;
  const start = at < 0 ? rest.length : at;
  const placed = withSide(cleared, back, [...rest.slice(0, start), ...own, ...rest.slice(start)]);
  return { ...placed, about: { ...scene.about, [key]: { zero, cut } } };
}

/** Moves and turns a piece as KiCad did with its drawing, without changing its side. */
export function follow(scene: Scene, key: string, from: Pose, to: Pose): Scene {
  const side = sideOf(scene, from.back);
  if (!side.items.some((item) => keyOf(item) === key)) return scene;
  const angle = (to.angle - from.angle + 360) % 360;
  const centre: Point = [from.x - side.origin[0], from.y - side.origin[1]];
  const [dx, dy] = [to.x - from.x, to.y - from.y];
  const items = side.items.map((item) => (keyOf(item) === key ? move(angle ? rotate(item, angle, centre) : item, dx, dy) : item));
  const { zero, cut } = scene.about[key];
  const [x, y] = angle ? turn(zero, angle, centre) : zero;
  return { ...withSide(scene, from.back, items), about: { ...scene.about, [key]: { zero: [round(x + dx), round(y + dy)], cut } } };
}

/** The same drawings, measured from another point. */
export function measuredFrom(scene: Scene, origin: Point, reference: string): Scene {
  const [dx, dy] = [scene.origin[0] - origin[0], scene.origin[1] - origin[1]];
  const others = new Set(scene.other.map(keyOf));
  const about = Object.entries(scene.about).map(([key, { zero: [x, y], cut }]): [string, About] => [
    key, { zero: [round(x + (others.has(key) ? -dx : dx)), round(y + dy)], cut },
  ]);
  return {
    ...scene,
    origin,
    reference,
    items: scene.items.map((item) => move(item, dx, dy)),
    other: scene.other.map((item) => move(item, -dx, dy)),
    about: Object.fromEntries(about),
  };
}

/** Looks at the other side. */
export function turnedOver({ back, origin: [x, y], items, other, ...rest }: Scene): Scene {
  return { ...rest, back: !back, origin: [round(-x), y], items: other, other: items };
}

/** Moves those pieces to the other side and looks at it: each item stays in place, next to its pad. */
export function moveOver(scene: Scene, keys: ReadonlySet<string>): Scene {
  const isMoving = (item: Item) => keys.has(keyOf(item));
  const moved = scene.items.filter(isMoving).map(flip);
  const about = { ...scene.about };
  for (const key of keys) about[key] = { ...about[key], zero: [round(-about[key].zero[0]), about[key].zero[1]] };
  return turnedOver({ ...scene, items: scene.items.filter((item) => !isMoving(item)), other: [...scene.other, ...moved], about });
}

/** Makes one piece of several of the same side, that remembers the groups it had. */
export function grouped(scene: Scene, keys: ReadonlySet<string>): Scene {
  const isCutting = ({ items }: Piece) => !items.every(isInk);
  // Those with cuts go behind: in front, they would also cut the others.
  const pieces = piecesOf(scene).filter((piece) => keys.has(piece.key)).sort((a, b) => Number(isCutting(b)) - Number(isCutting(a)));
  const group = newId();
  const own = pieces.flatMap(({ key, items }) => items.map((item) => ({ ...item, group, inner: items.length > 1 ? key : undefined })));
  const { zero, cut } = pieces[0];
  const { back } = pieces[0];
  const items = [...sideOf(scene, back).items.filter((item) => !keys.has(keyOf(item))), ...own];
  return { ...withSide(scene, back, items), about: { ...scene.about, [group]: { zero, cut } } };
}

/** What is left of a piece when it is ungrouped. What cuts stays with what it cuts: it cannot be printed alone. */
export function partsOf(items: readonly Item[], metricOf: MetricOf): Item[][] {
  const units = items.map((item) => item.inner ?? item.id);
  const join = (a: number, b: number) => {
    const [to, from] = [units[a], units[b]];
    units.forEach((unit, i) => unit === from && (units[i] = to));
  };
  const sized = resolve(items, metricOf);
  const boxes = sized.map((item) => boundsOf(item, metricOf));
  sized.forEach((item, i) => {
    if (isInk(item)) return;
    const isOver = sized.map((other, n) => n < i && isInk(other) && overlap(boxes[i], boxes[n]));
    const under = isOver.flatMap((over, n) => (over ? [n] : []));
    for (const n of under.length ? under : [sized.findIndex(isInk)].filter((first) => first >= 0)) join(n, i);
  });
  return [...new Set(units)].map((unit) => {
    const part = sized.filter((_, i) => units[i] === unit);
    const ids = part.map((item) => item.id);
    const group = part.length > 1 ? newId() : undefined;
    const isDivided = part.some((item) => item.inner !== part[0].inner);
    return part.map((item): Item => {
      const free = { ...item, group, inner: isDivided ? item.inner : undefined };
      // Away from its text, it keeps the size it had.
      return isBoxed(free) && free.fit && !ids.includes(free.fit.text) ? { ...free, fit: null } : free;
    });
  });
}

/** Adds a piece to another one, in front of it. */
export function joinedTo(scene: Scene, key: string, target: string): Scene {
  const isMoving = (item: Item) => keyOf(item) === key;
  const moving = scene.items.filter(isMoving);
  const rest = scene.items.filter((item) => !isMoving(item)).map((item) => (keyOf(item) === target ? { ...item, group: target } : item));
  const inner = moving.length > 1 ? key : undefined;
  return { ...scene, items: [...rest, ...moving.map((item) => ({ ...item, group: target, inner }))] };
}

/** A piece that only cuts joins the one it is over: alone it would not print anything. */
export function withCutsJoined(scene: Scene, metricOf: MetricOf): Scene {
  let next = scene;
  for (const { key, items, back } of piecesOf(scene)) {
    if (back !== scene.back || items.some(isInk)) continue;
    const [x0, y0, x1, y1] = boundsOfAll(items, metricOf)!;
    const [x, y] = middle([x0, y0], [x1, y1]);
    const [under] = resolve(next.items, metricOf).filter((item) => {
      if (keyOf(item) === key || !isInk(item)) return false;
      const box = boundsOf(item, metricOf);
      return x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3];
    }).slice(-1);
    if (under) next = joinedTo(next, key, keyOf(under));
  }
  return next;
}

/** Prints what was left with nothing to cut, so it does not disappear. */
export function withInk(scene: Scene, keys: ReadonlySet<string>): Scene {
  const inked = new Set(scene.items.filter(isInk).map(keyOf));
  const isLost = (item: Item) => keys.has(keyOf(item)) && !inked.has(keyOf(item));
  if (!scene.items.some(isLost)) return scene;
  const show = (item: Item): Item => (item.kind === 'text' ? { ...item, look: 'plain' } : item.kind === 'line' ? item : { ...item, fill: 'solid' });
  return { ...scene, items: scene.items.map((item) => (isLost(item) ? show(item) : item)) };
}
