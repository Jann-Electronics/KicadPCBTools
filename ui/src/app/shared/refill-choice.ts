import { Component, computed, inject } from '@angular/core';

import { Refill, RefillMode } from '../core/refill';
import { Option, Segmented } from './segmented';

const HINTS: Record<RefillMode, string> = {
  all: 'Every zone of the board, as the B key does.',
  touched: 'Only the zones that the change touches. The others stay as they are.',
  none: 'No zone. Press B in KiCad before the DRC or the fabrication files.',
};

/** The choice that all the tools that change copper share. */
@Component({
  selector: 'app-refill-choice',
  imports: [Segmented],
  template: `
    <span class="label">Refill zones afterwards</span>
    <app-segmented label="Refill zones afterwards" [options]="options" [value]="refill.mode()" (valueChange)="refill.set($event)" />
    <p class="hint">{{ hint() }} The same in every tool.</p>
  `,
  styles: `
    :host { display: block; }
    .label { display: block; margin-bottom: 6px; }
    .hint { margin-top: 6px; }
  `,
})
export class RefillChoice {
  protected readonly refill = inject(Refill);
  protected readonly options: Option<RefillMode>[] = [{ value: 'all', label: 'All' }, { value: 'touched', label: 'Only touched' }, { value: 'none', label: 'None' }];
  protected readonly hint = computed(() => HINTS[this.refill.mode()]);
}
