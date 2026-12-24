import { computed, inject, Injectable } from '@angular/core';

import { Point } from '../../core/geometry';
import {
  asPoly, canRemovePoint, Corner, cornerAngle, cornerLimit, CornerShape, curveOf, isByCurve, isClosed, isOutline, Outline, pointsOf, round, sideLength, sideTilt, SMALLEST_MM,
  spanning, withCornerAngle, withCornerSize, withCurve, withSide, withTilt,
} from './design';
import { Editor } from './editor';

const RECT_CORNERS = ['Top left corner', 'Top right corner', 'Bottom right corner', 'Bottom left corner'];
const RECT_SIDES = ['Top side', 'Right side', 'Bottom side', 'Left side'];

/** What can be seen and changed on the chosen corner or side. Used by the drawing dimensions, the menu and the card. */
@Injectable()
export class SpotEdit {
  private readonly editor = inject(Editor);

  /** The shape with something chosen, or null. The rest only makes sense if it is not null. */
  readonly target = computed((): Outline | null => {
    const item = this.editor.single();
    const spot = this.editor.spot();
    return item && spot && isOutline(item) && spot.index < pointsOf(item).length ? item : null;
  });
  readonly item = computed(() => this.target()!);
  readonly spot = computed(() => this.editor.spot()!);
  readonly points = computed(() => pointsOf(this.item()));
  readonly name = computed(() => {
    const { kind, index } = this.spot();
    const count = this.points().length;
    if (this.item().kind === 'rect') return (kind === 'corner' ? RECT_CORNERS : RECT_SIDES)[index];
    if (kind === 'side') return `Side ${index + 1} to ${((index + 1) % count) + 1}`;
    return `${this.item().kind === 'line' ? 'Point' : 'Corner'} ${index + 1}`;
  });

  readonly corner = computed(() => {
    const item = this.item();
    // An arc and a cut corner do not share a point.
    return item.kind === 'line' || isByCurve(item, this.spot().index) ? null : item.corners[this.spot().index];
  });
  readonly limit = computed(() => {
    const corner = this.corner();
    return corner ? Math.floor(cornerLimit(this.points(), this.spot().index, corner) * 100) / 100 : 0;
  });
  /** Are all corners equal to this one? */
  readonly matches = computed(() => {
    const item = this.item();
    const corner = this.corner();
    return item.kind === 'line' || !corner || item.corners.every((c) => same(c, corner));
  });
  readonly angle = computed(() => cornerAngle(this.points(), this.spot().index, isClosed(this.item())));
  readonly point = computed(() => this.points()[this.spot().index]);
  readonly canRemove = computed(() => canRemovePoint(this.item()));

  readonly ends = computed((): [Point, Point] => {
    const points = this.points();
    const { index } = this.spot();
    return [points[index], points[(index + 1) % points.length]];
  });
  readonly length = computed(() => sideLength(...this.ends()));
  readonly tilt = computed(() => sideTilt(...this.ends()));
  readonly curve = computed(() => curveOf(this.item(), this.spot().index));
  readonly at = computed(() => {
    const spot = this.spot();
    return spot.kind === 'side' ? spot.at : 0;
  });
  readonly followed = computed(() => {
    const item = this.item();
    return item.kind === 'rect' && !!item.fit;
  });
  readonly isFittedLength = computed(() => {
    const item = this.item();
    return item.kind === 'rect' && this.editor.fittedSide(item) === this.spot().index % 2;
  });

  setShape(shape: CornerShape): void {
    const limit = cornerLimit(this.points(), this.spot().index, { ...this.corner()!, shape });
    const size = Math.min(this.corner()!.size, Math.max(0.01, Math.floor(limit * 100) / 100));
    this.setCorner(shape === 'square' ? { shape } : { shape, size });
  }

  /** A square corner with a size becomes round, and with 0 it is square again. */
  setSize(size: number): void {
    const item = this.item();
    if (item.kind === 'line') return;
    this.editor.replace([item.id], () => withCornerSize(item, [this.spot().index], size));
  }

  setCorner(values: Partial<Corner>): void {
    const item = this.item();
    if (item.kind === 'line') return;
    const { index } = this.spot();
    const corners = item.corners.map((corner, i) => (i === index ? { ...corner, ...values } : corner));
    this.editor.set(item.id, { corners }, `corner ${index} ${Object.keys(values)}`);
  }

  useOnAll(): void {
    this.editor.set(this.item().id, { corners: this.points().map(() => this.corner()!) }, '');
  }

  setAngle(angle: number): void {
    this.reshape(withCornerAngle(this.points(), this.spot().index, angle, isClosed(this.item())));
  }

  setPosition(axis: 0 | 1, value: number): void {
    const item = this.item();
    const { index } = this.spot();
    const [x, y] = this.point();
    const moved: Point = axis ? [x, value] : [value, y];
    if (item.kind === 'rect') {
      const next = spanning(this.points()[(index + 2) % 4], moved);
      if (Math.min(next.width, next.height) < SMALLEST_MM) return;
      this.editor.set(item.id, { x: next.x, y: next.y, width: next.width, height: next.height }, '');
    } else {
      this.reshape(item.points.map((p, i) => (i === index ? moved : p)));
    }
  }

  setLength(length: number): void {
    const item = this.item();
    const { index } = this.spot();
    if (item.kind === 'rect') this.editor.set(item.id, index % 2 ? { height: length } : { width: length }, '');
    else this.reshape(withSide(item.points, index, length));
    this.setAt(this.at());
  }

  setTilt(angle: number): void {
    this.reshape(withTilt(this.points(), this.spot().index, angle));
  }

  /** 0 makes it straight, and a negative one curves it the other way. */
  setCurve(curve: number): void {
    const item = this.item();
    this.editor.replace([item.id], () => withCurve(item, this.spot().index, curve));
  }

  setAt(at: number): void {
    const { index } = this.spot();
    const end = Math.max(SMALLEST_MM, round(this.length() - SMALLEST_MM));
    this.editor.spot.set({ kind: 'side', index, at: Math.min(end, Math.max(SMALLEST_MM, at)) });
  }

  /** Goes through the corners and sides in order, to also choose them with the keyboard. */
  step(direction: 1 | -1): void {
    const count = this.points().length;
    const total = isClosed(this.item()) ? count * 2 : count * 2 - 1;
    const { kind, index } = this.spot();
    const next = (index * 2 + (kind === 'side' ? 1 : 0) + direction + total) % total;
    const at = Math.floor(next / 2);
    if (next % 2) this.editor.spot.set({ kind: 'side', index: at, at: round(sideLength(this.points()[at], this.points()[(at + 1) % count]) / 2) });
    else this.editor.spot.set({ kind: 'corner', index: at });
  }

  private reshape(points: Point[]): void {
    const item = this.item();
    this.editor.replace([item.id], () => ({ ...(item.kind === 'rect' ? asPoly(item) : item), points }));
  }
}

function same(a: Corner, b: Corner): boolean {
  if (a.shape !== b.shape) return false;
  return a.shape === 'square' || (a.size === b.size && (a.shape === 'round' || a.angle === b.angle));
}
