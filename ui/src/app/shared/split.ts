import { Component, computed, inject } from '@angular/core';

import { DEFAULT_PANEL_WIDTH, Panel } from '../core/panel';
import { elementWidth } from './element-size';
import { Resizer } from './resizer';

const MIN_OPTIONS = 310;
const MIN_PREVIEW = 300;

/** Options on the left and preview on the right; stacked if the window is narrow. */
@Component({
  selector: 'app-split',
  imports: [Resizer],
  host: { '[style.--options.px]': 'width()' },
  template: `
    <div class="options"><ng-content select="[options]" /></div>
    <div class="preview">
      <ng-content select="[preview]" />
      <app-resizer
        label="Width of the options panel"
        title="Drag to resize. Double-click to reset."
        [min]="min"
        [max]="max()"
        [value]="width()"
        (valueChange)="panel.width.set($event)"
        (fit)="reset()"
        (settled)="panel.save()"
      />
    </div>
  `,
  styles: `
    :host { display: grid; grid-template-columns: var(--options) minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); min-height: 0; }
    .options { min-width: 0; padding: 18px 20px; overflow-y: auto; }
    .preview { position: relative; display: grid; min-width: 0; min-height: 0; }
    app-resizer { left: 0; z-index: 3; }
    @media (max-width: 719px) {
      :host { grid-template-columns: minmax(0, 1fr); grid-template-rows: 230px minmax(0, 1fr); }
      .preview { order: -1; }
      .options { padding: 16px; }
      app-resizer { display: none; }
    }
  `,
})
export class Split {
  protected readonly panel = inject(Panel);
  protected readonly min = MIN_OPTIONS;
  private readonly room = elementWidth();
  protected readonly max = computed(() => Math.max(MIN_OPTIONS, (this.room() || 1000) - MIN_PREVIEW));
  protected readonly width = computed(() => Math.min(this.max(), Math.max(MIN_OPTIONS, this.panel.width())));

  protected reset(): void {
    this.panel.width.set(DEFAULT_PANEL_WIDTH);
    this.panel.save();
  }
}
