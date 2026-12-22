import { afterRenderEffect, Component, DestroyRef, ElementRef, inject, input, signal, viewChild } from '@angular/core';

import { Field } from './field-solver';
import { Cut, topWidth } from './profile';

type Color = [number, number, number];

// The KiCad editor colors; the canvas is dark in both themes.
const BACKGROUND: Color = [0, 16, 35];
const POSITIVE: Color = [200, 52, 52];
const NEGATIVE: Color = [77, 127, 196];
const CONTOUR: Color = [208, 210, 205];
const COPPER = '#d98e4f';
const MASK = 'rgb(27 133 113 / 50%)';
const TEXT = '#e7efec';
const QUIET = '#a9bbd0';

const PLANE_PX = 10;
const MARGIN_PX = 14;

/** Cross section of the line, with its dimensions and the electric potential. */
@Component({
  selector: 'app-cross-section',
  template: `<canvas #canvas role="img" [attr.aria-label]="label()"></canvas>`,
  styles: `
    :host { position: relative; display: block; min-width: 0; min-height: 0; overflow: hidden; background: var(--kc-bg); }
    canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
  `,
})
export class CrossSection {
  readonly cut = input.required<Cut>();
  readonly field = input<Field | null>(null);
  readonly label = input('');

  private readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  private readonly size = signal({ width: 0, height: 0 });

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const observer = new ResizeObserver(() => {
      if (host.clientWidth) this.size.set({ width: host.clientWidth, height: host.clientHeight });
    });
    observer.observe(host);
    inject(DestroyRef).onDestroy(() => observer.disconnect());
    afterRenderEffect(() => {
      const { width, height } = this.size();
      if (width && height) draw(this.canvas().nativeElement, width, height, this.cut(), this.field());
    });
  }
}

function draw(canvas: HTMLCanvasElement, width: number, height: number, cut: Cut, field: Field | null): void {
  const { section, mirrored } = cut;
  const { W1, T, ys } = section;
  const yt = ys + T;
  const top = section.slabs.at(-1)!.y1;
  const recess = (W1 - topWidth(section)) / 2;
  const pair = section.kind === 'diff';
  const inner = pair ? section.gap! / 2 : 0;
  const outer = pair ? inner + W1 : W1 / 2;
  const ground = section.coplanar ? outer + section.clr! : 0;
  const reference = Math.min(ys, section.gndTop ? top - yt : Infinity);

  // What is visible: half width in x, and in y from the bottom plane.
  const halfView = section.coplanar
    ? ground + Math.max(0.5 * ground, 1.2 * reference)
    : outer + Math.max(0.9 * outer, 2.2 * reference);
  const contentTop = section.gndTop ? top : yt + Math.max(1.2 * reference, 2 * T);
  const bands = PLANE_PX * (section.gndTop ? 2 : 1);
  const scale = Math.min(width / (2 * halfView), (height - bands) / contentTop);
  const spare = height - bands - contentTop * scale;
  const floor = height - PLANE_PX - (section.gndTop ? spare / 2 : 0);
  const px = (x: number) => width / 2 + x * scale;
  const py = (y: number) => (mirrored ? height - (floor - y * scale) : floor - y * scale);

  const ratio = Math.min(2, devicePixelRatio || 1);
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const g = canvas.getContext('2d')!;
  const toX = (column: number) => (column / ratio - width / 2) / scale;
  const toY = (row: number) => (floor - (mirrored ? height - row / ratio : row / ratio)) / scale;
  g.putImageData(paintField(g, canvas, field, toX, toY), 0, 0);
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  g.font = `12px ${getComputedStyle(canvas).fontFamily}`;
  g.textBaseline = 'middle';

  const lines = (...paths: [number, number][][]) => {
    g.beginPath();
    for (const path of paths) path.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.stroke();
  };
  const fill = (points: [number, number][]) => {
    g.beginPath();
    for (const [x, y] of points) g.lineTo(px(x), py(y));
    g.closePath();
    g.fill();
  };
  const edge = (width + height) / scale;
  const strip = (y0: number, y1: number) => fill([[-edge, y0], [edge, y0], [edge, y1], [-edge, y1]]);

  g.setLineDash([3, 4]);
  g.strokeStyle = QUIET;
  g.globalAlpha = 0.5;
  for (const { y1 } of section.slabs) lines([[0, py(y1)], [width, py(y1)]]);
  g.setLineDash([]);
  g.globalAlpha = 1;

  // A conductor between a and b, measured at its wide base, with `cover` extra on the sides and on top.
  const conductor = (a: number, b: number, cover = 0) => {
    const [low, high] = section.baseBottom ? [0, recess] : [recess, 0];
    fill([[a + low - cover, ys], [a + high - cover, yt + cover], [b - high + cover, yt + cover], [b - low + cover, ys]]);
  };
  const tracks: [number, number][] = pair ? [[inner, outer], [-outer, -inner]] : [[-outer, outer]];
  const grounds: [number, number][] = section.coplanar ? [[ground, edge], [-edge, -ground]] : [];
  if (section.mask) {
    g.fillStyle = MASK;
    strip(ys, ys + section.mask.c1);
    for (const [a, b] of [...tracks, ...grounds]) conductor(a, b, section.mask.c2);
  }
  g.fillStyle = COPPER;
  strip(-edge, 0);
  if (section.gndTop) strip(top, top + edge);
  for (const [a, b] of [...tracks, ...grounds]) conductor(a, b);

  const text = (value: string, x: number, y: number, align: CanvasTextAlign, color = TEXT) => {
    g.textAlign = align;
    g.lineWidth = 4;
    g.strokeStyle = 'rgb(0 16 35 / 80%)';
    g.strokeText(value, x, y);
    g.fillStyle = color;
    g.fillText(value, x, y);
  };
  for (const { y0, y1, er } of section.slabs) {
    if (y0 === ys || (y1 - y0) * scale < 15) continue;
    text(`Dk ${+er.toFixed(2)}`, width - MARGIN_PX, py((y0 + y1) / 2), 'right', QUIET);
  }

  // `side` 1 puts the dimension on the side away from the bottom reference; -1, between the track and it.
  const across = (name: string, a: number, b: number, y: number, side: 1 | -1, lift = 0) => {
    const away = mirrored ? side : -side;
    const at = py(y) + away * 9;
    g.strokeStyle = TEXT;
    g.lineWidth = 1;
    lines([[px(a), at], [px(b), at]], [[px(a), at - 4], [px(a), at + 4]], [[px(b), at - 4], [px(b), at + 4]]);
    text(`${name} ${short(b - a)}`, (px(a) + px(b)) / 2, at + away * (12 + lift), 'center');
  };
  const clear = yt + (section.mask?.c2 ?? 0);
  across('Width', tracks[0][0], tracks[0][1], ys, -1);
  if (pair) across('Gap', -inner, inner, clear, 1);
  // Side by side, the two texts need about 80 px between their centers.
  const crowded = pair && ((outer + ground) / 2) * scale < 80;
  if (section.coplanar) across('Ground', outer, ground, clear, 1, crowded ? 15 : 0);

  const upright = (y0: number, y1: number) => {
    const [a, b] = [py(y0), py(y1)];
    g.strokeStyle = TEXT;
    g.lineWidth = 1;
    lines([[MARGIN_PX, a], [MARGIN_PX, b]], [[MARGIN_PX - 4, a], [MARGIN_PX + 4, a]], [[MARGIN_PX - 4, b], [MARGIN_PX + 4, b]]);
    text(short(y1 - y0), MARGIN_PX + 8, (a + b) / 2, 'left');
  };
  upright(0, ys);
  if (section.gndTop) upright(yt, top);
}

function short(mm: number): string {
  return String(+mm.toFixed(4));
}

/** Color by potential, with a line every 10%. */
function paintField(
  g: CanvasRenderingContext2D,
  { width, height }: HTMLCanvasElement,
  field: Field | null,
  toX: (column: number) => number,
  toY: (row: number) => number,
): ImageData {
  const potential = new Float32Array(width * height);
  if (field) samplePotential(potential, width, height, field, toX, toY);
  const image = g.createImageData(width, height);
  const data = image.data;
  const tenth = (o: number) => Math.floor(Math.abs(potential[o]) * 10);
  for (let o = 0; o < potential.length; o++) {
    const v = potential[o];
    const amount = Math.min(1, Math.abs(v)) ** 0.75 * 0.85;
    const target = v >= 0 ? POSITIVE : NEGATIVE;
    // Comparing with the neighbours gives a one pixel line even where the field changes slowly.
    const right = (o + 1) % width ? o + 1 : o;
    const below = o + width < potential.length ? o + width : o;
    const contour = tenth(o) !== tenth(right) || tenth(o) !== tenth(below) ? 0.35 : 0;
    for (let n = 0; n < 3; n++) {
      const color = BACKGROUND[n] + (target[n] - BACKGROUND[n]) * amount;
      data[o * 4 + n] = color + (CONTOUR[n] - color) * contour;
    }
    data[o * 4 + 3] = 255;
  }
  return image;
}

function samplePotential(
  potential: Float32Array,
  width: number,
  height: number,
  { xs, ys, phi, odd }: Field,
  toX: (column: number) => number,
  toY: (row: number) => number,
): void {
  const nx = xs.length;
  const columns = Array.from({ length: width }, (_, c) => locate(xs, Math.abs(toX(c))));
  for (let r = 0; r < height; r++) {
    const y = toY(r);
    if (y < ys[0] || y > ys.at(-1)!) continue;
    const [j, fy] = locate(ys, y);
    for (let c = 0; c < width; c++) {
      const [i, fx] = columns[c];
      const k = j * nx + i;
      const v = (phi[k] * (1 - fx) + phi[k + 1] * fx) * (1 - fy) + (phi[k + nx] * (1 - fx) + phi[k + nx + 1] * fx) * fy;
      potential[r * width + c] = odd && toX(c) < 0 ? -v : v;
    }
  }
}

/** Interval of `axis` that holds v, and where in it. */
function locate(axis: Float64Array, v: number): [number, number] {
  const last = axis.length - 1;
  if (v <= axis[0]) return [0, 0];
  if (v >= axis[last]) return [last - 1, 1];
  let low = 0;
  let high = last;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (axis[middle] <= v) low = middle;
    else high = middle;
  }
  return [low, (v - axis[low]) / (axis[high] - axis[low])];
}
