import { Component, input } from '@angular/core';

import { ComponentScope } from '../core/component-scope';

@Component({
  selector: 'app-scope-picker',
  template: `
    <fieldset class="group">
      <legend>Apply to</legend>
      <label class="check">
        <input
          type="radio"
          name="scope"
          [checked]="scope().value() === 'selection'"
          [disabled]="!scope().selectedCount() && scope().value() !== 'selection'"
          (change)="scope().choose('selection')"
        />
        <span class="num">{{ noun() }} selected in KiCad ({{ scope().selectedCount() }})</span>
      </label>
      <label class="check">
        <input type="radio" name="scope" [checked]="scope().value() === 'all'" (change)="scope().choose('all')" />
        <span class="num">All {{ noun().toLowerCase() }} on the board ({{ total() }})</span>
      </label>
      <p class="hint">{{ noun() }} you select in KiCad get a white outline here.</p>
      <ng-content />
    </fieldset>
  `,
  styles: `:host { display: block; }`,
})
export class ScopePicker {
  readonly scope = input.required<ComponentScope>();
  readonly total = input.required<number>();
  readonly noun = input('Components');
}
