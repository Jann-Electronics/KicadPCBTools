import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { toPath } from '../../core/geometry';
import { HATCH_PITCH, Step } from './artwork';
import { Box, MetricOf } from './design';

export interface Cut {
  /** Apart, because they can overlap. */
  paths: string[];
  transform: string;
  clearance: number;
}

const MARGIN = 5;
let nextId = 0;

/** The label as it will be printed: each step paints the mask white, or black if it cuts. */
@Component({
  selector: 'g[appLabelArt]',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg:defs>
      @for (width of hatches(); track width) {
        <svg:pattern
          [id]="id + '-hatch-' + $index"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(45)"
          [attr.width]="width * pitch"
          [attr.height]="width * pitch"
        >
          <svg:path [attr.d]="stripes(width)" fill="#fff" />
        </svg:pattern>
      }
      @for (mark of marks(); track $index) {
        @if (mark.border) {
          <svg:clipPath [id]="id + '-clip-' + $index">
            <svg:path [attr.d]="mark.d" clip-rule="evenodd" />
          </svg:clipPath>
        }
      }
      <svg:mask
        [id]="id"
        maskUnits="userSpaceOnUse"
        [attr.x]="area().x"
        [attr.y]="area().y"
        [attr.width]="area().width"
        [attr.height]="area().height"
      >
        @for (mark of marks(); track $index) {
          @if (mark.border) {
            <svg:g [attr.clip-path]="'url(#' + id + '-clip-' + $index + ')'">
              @if (mark.hatch >= 0) {
                <svg:path [attr.d]="mark.d" fill-rule="evenodd" [attr.fill]="'url(#' + id + '-hatch-' + mark.hatch + ')'" />
              }
              <svg:path [attr.d]="mark.d" fill="none" stroke="#fff" stroke-miterlimit="5" [attr.stroke-width]="mark.border" />
            </svg:g>
          } @else if (mark.line) {
            <svg:path
              [attr.d]="mark.d"
              fill="none"
              stroke="#fff"
              stroke-linecap="round"
              stroke-linejoin="round"
              [attr.stroke-width]="mark.line"
            />
          } @else {
            <svg:path [attr.d]="mark.d" fill-rule="evenodd" [attr.fill]="mark.color" [attr.transform]="mark.transform" />
          }
        }
        @if (cut(); as cut) {
          <svg:g
            [attr.transform]="cut.transform"
            [attr.stroke-width]="2 * cut.clearance"
            fill="#000"
            fill-rule="evenodd"
            stroke="#000"
            stroke-linejoin="round"
          >
            @for (d of cut.paths; track $index) {
              <svg:path [attr.d]="d" />
            }
          </svg:g>
        }
      </svg:mask>
    </svg:defs>
    <svg:rect
      fill="currentColor"
      [attr.mask]="'url(#' + id + ')'"
      [attr.x]="area().x"
      [attr.y]="area().y"
      [attr.width]="area().width"
      [attr.height]="area().height"
    />
  `,
})
export class LabelArt {
  readonly steps = input.required<readonly Step[]>();
  readonly metricOf = input.required<MetricOf>();
  readonly bounds = input.required<Box | null>();
  /** What is taken out of the finished drawing, with some space around. */
  readonly cut = input<Cut | null>(null);

  protected readonly id = `label-art-${nextId++}`;
  protected readonly pitch = HATCH_PITCH;
  protected readonly area = computed(() => {
    const [x0, y0, x1, y1] = this.bounds() ?? [0, 0, 0, 0];
    return { x: x0 - MARGIN, y: y0 - MARGIN, width: x1 - x0 + 2 * MARGIN, height: y1 - y0 + 2 * MARGIN };
  });
  protected readonly hatches = computed(() => [
    ...new Set(this.steps().flatMap((step) => (step.kind === 'hatch' ? [step.width] : []))),
  ]);
  protected readonly marks = computed(() =>
    this.steps().map((step) => {
      const mark = { d: '', color: step.add ? '#fff' : '#000', transform: null as string | null, border: 0, line: 0, hatch: -1 };
      switch (step.kind) {
        case 'text':
          mark.d = this.metricOf()({ ...step, id: step.item }).path;
          mark.transform = `translate(${step.x} ${step.y}) rotate(${-step.angle})`;
          break;
        case 'line':
          mark.d = toPath(step.points);
          mark.line = step.width;
          break;
        default:
          mark.d = toPath(step.points, true);
          // Centered on the edge and clipped by it, the stroke ends up with the requested width inward.
          if (step.kind !== 'area') mark.border = step.width * 2;
          if (step.kind === 'hatch') mark.hatch = this.hatches().indexOf(step.width);
      }
      return mark;
    }),
  );

  /** A line centered on the joint between one tile and the next. */
  protected stripes(width: number): string {
    const tile = width * this.pitch;
    return `M0 0H${width / 2}V${tile}H0ZM${tile - width / 2} 0H${tile}V${tile}H${tile - width / 2}Z`;
  }
}
