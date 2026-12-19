import { Component, input } from '@angular/core';

import { NumberField } from './number-field';
import { CROSS_LABEL, ViaSession } from './via-session';

@Component({
  selector: 'app-via-options',
  imports: [NumberField],
  template: `
    @let s = session();
    <section class="group">
      <h2>Via</h2>
      <app-number-field label="Copper diameter" [(value)]="s.copper" [error]="s.copperError()" />
      <app-number-field label="Drill diameter" [(value)]="s.drill" [error]="s.drillError()" />
      <app-number-field label="Clearance" [step]="0.01" [(value)]="s.clearance" [error]="s.clearanceError()" />
    </section>

    <section class="group">
      <h2>{{ placement() }}</h2>
      <div class="row">
        <label [for]="s.toolId + '-net'">Net</label>
        <select class="select" [id]="s.toolId + '-net'" (change)="s.net.set($any($event.target).value)">
          @if (!s.nets().includes(s.net())) {
            <option value="" selected disabled>Choose a net</option>
          }
          @for (name of s.nets(); track name) {
            <option [value]="name" [selected]="name === s.net()">{{ name }}</option>
          }
        </select>
      </div>
      <ng-content />
      <label class="check">
        <input type="checkbox" [checked]="s.refill()" (change)="s.refill.set($any($event.target).checked)" />
        Refill zones after placing
      </label>
      <label class="check">
        <input type="checkbox" [checked]="s.cross()" (change)="s.cross.set($any($event.target).checked)" />
        {{ crossLabel }}
      </label>
      <ng-content select="[note]" />
    </section>
  `,
})
export class ViaOptions {
  readonly session = input.required<ViaSession<any>>();
  readonly placement = input.required<string>();
  protected readonly crossLabel = CROSS_LABEL;
}
