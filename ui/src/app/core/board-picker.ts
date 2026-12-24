import { signal } from '@angular/core';

import { Point } from './geometry';
import { CLICK_PX, toDrawing, ZoomView } from './zoom-view';

export interface Pick {
  id: string;
  /** What is selected with it. Without them, only itself. */
  ids?: readonly string[];
}

/** Something of the board that covers a rectangle around its center, turned as in SVG. */
export interface Pickable extends Pick {
  x: number;
  y: number;
  width: number;
  height: number;
  angle?: number;
}

export interface Selectable {
  selectedIds(): ReadonlySet<string>;
  select(ids: readonly string[]): void;
}

/** Finds what is on screen. */
export interface Finder {
  at(point: Point): Pick | undefined;
  inside(box: readonly [Point, Point]): readonly Pick[];
}

export const amongBoxes = (items: () => readonly Pickable[]): Finder => ({
  at: (point) => itemAt(items(), point),
  inside: (box) => itemsInside(items(), box),
});

/** From x, y, width and height. */
export const centered = ([x, y, width, height]: readonly [number, number, number, number]) => ({ x: x + width / 2, y: y + height / 2, width, height });

/**
 * Selects in KiCad with the pointer, as KiCad does: a click or a rectangle, with Shift to add and Ctrl to add or
 * take away. The other mouse buttons move the view.
 */
export class BoardPicker {
  readonly box = signal<[Point, Point] | null>(null);
  readonly isOver = signal(false);
  private pressed: Point = [0, 0];

  constructor(
    private readonly zoom: ZoomView,
    private readonly selection: Selectable,
    private readonly finder: Finder,
  ) {}

  press(event: PointerEvent): void {
    if (event.button) return this.zoom.startPan(event);
    (event.currentTarget as SVGSVGElement).setPointerCapture(event.pointerId);
    const point = toDrawing(event);
    this.pressed = [event.clientX, event.clientY];
    this.box.set([point, point]);
  }

  move(event: PointerEvent): void {
    const [box, point] = [this.box(), toDrawing(event)];
    if (box) this.box.set([box[0], point]);
    else this.zoom.pan(event);
    if (!event.buttons) this.isOver.set(!!this.finder.at(point));
  }

  release(event: PointerEvent): void {
    const box = this.box();
    this.cancel();
    if (!box) return;
    const isClick = Math.hypot(event.clientX - this.pressed[0], event.clientY - this.pressed[1]) < CLICK_PX;
    const under = isClick && this.finder.at(toDrawing(event));
    const found = isClick ? (under ? [under] : []) : this.finder.inside(box);
    const groups = found.map((item) => item.ids ?? [item.id]);
    const adding = addingOf(event);
    if (adding) {
      if (groups.length) this.selection.select(combined(this.selection.selectedIds(), groups, adding));
    } else this.selection.select(groups.flat());
  }

  cancel(): void {
    this.zoom.endPan();
    this.box.set(null);
  }
}

/** How it joins what was selected: with Shift it is added, with Ctrl it is added or taken away. '' starts again. */
export type Adding = '' | 'add' | 'toggle';

export function addingOf(event: MouseEvent): Adding {
  return event.shiftKey ? 'add' : event.ctrlKey || event.metaKey ? 'toggle' : '';
}

/** With 'toggle', the groups that were already whole are taken away. */
export function combined(selected: ReadonlySet<string>, groups: readonly (readonly string[])[], adding: Adding): string[] {
  if (!adding) return [...new Set(groups.flat())];
  const result = new Set(selected);
  for (const ids of groups) {
    const isWhole = ids.every((id) => selected.has(id));
    for (const id of ids) {
      if (adding === 'toggle' && isWhole) result.delete(id);
      else result.add(id);
    }
  }
  return [...result];
}

/** The smallest one there: a part can be inside another one. */
export function itemAt<T extends Pickable>(items: readonly T[], [x, y]: Point): T | undefined {
  return items
    .filter((item) => {
      const angle = ((item.angle ?? 0) * Math.PI) / 180;
      const [dx, dy] = [x - item.x, y - item.y];
      const [along, across] = [dx * Math.cos(angle) + dy * Math.sin(angle), dy * Math.cos(angle) - dx * Math.sin(angle)];
      return Math.abs(along) <= item.width / 2 && Math.abs(across) <= item.height / 2;
    })
    .reduce<T | undefined>((best, item) => (best && best.width * best.height <= item.width * item.height ? best : item), undefined);
}

/** The ones with their center in the rectangle between two corners. */
export function itemsInside<T extends Pickable>(items: readonly T[], [a, b]: readonly [Point, Point]): T[] {
  const isBetween = (value: number, one: number, other: number) => value >= Math.min(one, other) && value <= Math.max(one, other);
  return items.filter(({ x, y }) => isBetween(x, a[0], b[0]) && isBetween(y, a[1], b[1]));
}
