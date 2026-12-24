import { computed, signal } from '@angular/core';

import { Point } from './geometry';

export interface View {
  x: number;
  y: number;
  width: number;
  height: number;
}

const ZOOM_STEP = 1.2;
const MARGIN = 0.08;
// How far you can zoom in and out from the view that shows everything.
const MAX_ZOOM = 60;
const MIN_ZOOM = 0.25;
// A press that moves less than this is a click.
export const CLICK_PX = 4;

/** Zoom in, zoom out and drag an <svg> drawn in mm. */
export class ZoomView {
  private readonly all = signal<View>({ x: 0, y: 0, width: 100, height: 75 });
  /** How wide a view can be. */
  private widest = 100 / MIN_ZOOM;
  private readonly current = signal<View | null>(null);
  readonly view = computed(() => this.current() ?? this.all());
  readonly viewBox = computed(() => {
    const { x, y, width, height } = this.view();
    return `${x} ${y} ${width} ${height}`;
  });
  private dragging: Point | null = null;
  private pressed: Point | null = null;

  /** Rectangle that must be fully visible, as [min x, min y, max x, max y]. With 'around', it can be zoomed out to see that too. */
  show([x0, y0, x1, y1]: readonly number[], around: readonly number[] = [x0, y0, x1, y1]): void {
    const margin = Math.max(x1 - x0, y1 - y0, 0.1) * MARGIN;
    this.all.set({ x: x0 - margin, y: y0 - margin, width: x1 - x0 + 2 * margin, height: y1 - y0 + 2 * margin });
    this.widest = Math.max(this.all().width, around[2] - around[0], around[3] - around[1]) / MIN_ZOOM;
  }

  fit(): void {
    this.current.set(null);
  }

  /** Switches to view this part. */
  go(view: View): void {
    this.current.set(view);
  }

  zoom(direction: 1 | -1, around?: Point): void {
    const v = this.view();
    const wanted = v.width * (direction > 0 ? 1 / ZOOM_STEP : ZOOM_STEP);
    const width = Math.max(this.all().width / MAX_ZOOM, Math.min(this.widest, wanted));
    const scale = width / v.width;
    const [cx, cy] = around ?? [v.x + v.width / 2, v.y + v.height / 2];
    this.current.set({ x: cx - (cx - v.x) * scale, y: cy - (cy - v.y) * scale, width, height: v.height * scale });
  }

  wheel(event: WheelEvent): void {
    event.preventDefault();
    this.zoom(event.deltaY > 0 ? -1 : 1, toDrawing(event));
  }

  startPan(event: PointerEvent): void {
    (event.currentTarget as SVGSVGElement).setPointerCapture(event.pointerId);
    this.dragging = toDrawing(event);
    this.pressed = [event.clientX, event.clientY];
  }

  pan(event: PointerEvent): void {
    if (!this.dragging) return;
    const [x, y] = toDrawing(event);
    const v = this.view();
    this.current.set({ ...v, x: v.x + this.dragging[0] - x, y: v.y + this.dragging[1] - y });
  }

  /** Returns whether it was a click and not a drag. */
  endPan(event?: PointerEvent): boolean {
    const from = this.pressed;
    this.dragging = this.pressed = null;
    return !!event && !!from && Math.hypot(event.clientX - from[0], event.clientY - from[1]) < CLICK_PX;
  }
}

/** The pointer in drawing units. Only in events listened to on the <svg>. */
export function toDrawing(event: MouseEvent): Point {
  const matrix = (event.currentTarget as SVGSVGElement).getScreenCTM()!.inverse();
  const { x, y } = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix);
  return [x, y];
}
