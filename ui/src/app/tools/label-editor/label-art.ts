import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { toPath } from '../../core/geometry';
import { CutPath, Step } from './artwork';
import { Box, MetricOf } from './design';

export interface Cut {
  /** Apart, because they can overlap. */
  paths: CutPath[];
  transform: string;
  clearance: number;
}

export interface Inside {
  d: string;
  transform: string;
  /** Space left along its edge. */
  clearance: number;
}

const MARGIN = 5;
let nextId = 0;

/** The drawing as it will be printed: each step paints the mask white, or black if it cuts. */
@Component({
  selector: 'g[appLabelArt]',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg:defs>
      @for (hatch of hatches(); track hatch.key) {
        <svg:pattern
          [id]="id + '-hatch-' + $index"
          patternUnits="userSpaceOnUse"
          [attr.patternTransform]="'rotate(' + (90 - hatch.angle) + ')'"
          [attr.width]="hatch.width + hatch.gap"
          [attr.height]="hatch.width + hatch.gap"
        >
          <svg:path [attr.d]="stripes(hatch)" fill="#fff" />
        </svg:pattern>
      }
      @for (mark of marks(); track $index) {
        @if (mark.isInside) {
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
          @if (mark.isInside) {
            <svg:g [attr.clip-path]="'url(#' + id + '-clip-' + $index + ')'">
              @if (mark.hatch >= 0) {
                <svg:path [attr.d]="mark.d" fill-rule="evenodd" [attr.fill]="'url(#' + id + '-hatch-' + mark.hatch + ')'" />
              }
              @if (mark.border) {
                <svg:path [attr.d]="mark.d" fill="none" stroke="#fff" stroke-miterlimit="5" [attr.stroke-width]="mark.border" />
              }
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
        @if (board(); as board) {
          <svg:path
            class="rim"
            [attr.d]="board.d"
            [attr.transform]="board.transform"
            fill="none"
            stroke="#000"
            stroke-linejoin="round"
            [attr.stroke-width]="2 * board.clearance"
          />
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
            @for (path of cut.paths; track $index) {
              <svg:path
                [attr.d]="path.d"
                [attr.transform]="path.transform"
                [attr.fill]="path.line ? 'none' : null"
                [attr.stroke-width]="path.line ? path.line + 2 * cut.clearance : null"
              />
            }
          </svg:g>
        }
      </svg:mask>
      @if (board(); as board) {
        <svg:clipPath [id]="id + '-board'">
          <svg:path [attr.d]="board.d" [attr.transform]="board.transform" clip-rule="evenodd" />
        </svg:clipPath>
      }
    </svg:defs>
    @if (board()) {
      <svg:rect
        class="outside"
        fill="currentColor"
        fill-opacity="0.25"
        [attr.mask]="'url(#' + id + ')'"
        [attr.x]="area().x"
        [attr.y]="area().y"
        [attr.width]="area().width"
        [attr.height]="area().height"
      />
    }
    <svg:rect
      fill="currentColor"
      [attr.clip-path]="board() ? 'url(#' + id + '-board)' : null"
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

  /** What is outside is drawn faint, because it is not printed. */
  readonly board = input<Inside | null>(null);

  protected readonly id = `label-art-${nextId++}`;
  protected readonly area = computed(() => {
    const [x0, y0, x1, y1] = this.bounds() ?? [0, 0, 0, 0];
    return { x: x0 - MARGIN, y: y0 - MARGIN, width: x1 - x0 + 2 * MARGIN, height: y1 - y0 + 2 * MARGIN };
  });
  protected readonly hatches = computed(() => {
    const steps = this.steps().filter((step) => step.kind === 'hatch');
    return [...new Map(steps.map((step) => [keyOf(step), { ...step, key: keyOf(step) }])).values()];
  });
  protected readonly marks = computed(() =>
    this.steps().map((step) => {
      const mark = { d: '', color: step.add ? '#fff' : '#000', transform: null as string | null, isInside: false, border: 0, line: 0, hatch: -1 };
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
          mark.d = ('rings' in step ? step.rings : [step.points]).map((ring) => toPath(ring, true)).join('');
          // Centered on the edge and clipped by it, the stroke ends up with the requested width inward.
          mark.isInside = step.kind !== 'area';
          if (step.kind === 'border' || (step.kind === 'hatch' && step.outline)) mark.border = step.width * 2;
          if (step.kind === 'hatch') mark.hatch = this.hatches().findIndex(({ key }) => key === keyOf(step));
      }
      return mark;
    }),
  );

  /** Lines centered on the joint between one tile and the next. */
  protected stripes({ width, gap, crossed }: HatchStep): string {
    const [tile, half, end] = [width + gap, width / 2, width / 2 + gap];
    const lines = `M0 0H${half}V${tile}H0ZM${end} 0H${tile}V${tile}H${end}Z`;
    return crossed ? `${lines}M0 0H${tile}V${half}H0ZM0 ${end}H${tile}V${tile}H0Z` : lines;
  }
}

type HatchStep = Extract<Step, { kind: 'hatch' }>;

function keyOf({ width, gap, angle, crossed }: HatchStep): string {
  return [width, gap, angle, crossed].join();
}
