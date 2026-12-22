import { Component, computed, input } from '@angular/core';

import { stepsOf } from './artwork';
import { boundsOfAll, Box, Item, MetricOf, resolve } from './design';
import { LabelArt } from './label-art';

/** So that a straight line, without height, is also seen. */
const MARGIN_MM = 0.2;

/** A drawing in small, as it is printed. */
@Component({
  selector: 'svg[appThumbnail]',
  imports: [LabelArt],
  host: { 'aria-hidden': 'true', '[attr.viewBox]': 'viewBox()' },
  template: `<svg:g appLabelArt [steps]="steps()" [metricOf]="metricOf()" [bounds]="bounds()" />`,
  styles: `:host { flex: none; width: 76px; height: 40px; padding: 4px; border-radius: 4px; background: var(--kc-bg); color: var(--kc-silk); }`,
})
export class Thumbnail {
  readonly items = input.required<readonly Item[]>();
  readonly metricOf = input.required<MetricOf>();

  /** The list is made again with each change on the board: only the drawing that changed is painted. */
  private readonly own = computed(() => this.items(), { equal: (a, b) => a.length === b.length && a.every((item, i) => item === b[i]) });
  private readonly sized = computed(() => resolve(this.own(), this.metricOf()));
  protected readonly steps = computed(() => stepsOf(this.sized(), this.metricOf()));
  protected readonly bounds = computed((): Box => boundsOfAll(this.sized(), this.metricOf()) ?? [0, 0, 1, 1]);
  protected readonly viewBox = computed(() => {
    const [x0, y0, x1, y1] = this.bounds();
    return [x0 - MARGIN_MM, y0 - MARGIN_MM, x1 - x0 + 2 * MARGIN_MM, y1 - y0 + 2 * MARGIN_MM].join(' ');
  });
}
