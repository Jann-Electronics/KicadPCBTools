import { Component, computed, input } from '@angular/core';

import { NumberField } from './number-field';
import { ViaSession } from './via-session';

@Component({
  selector: 'app-via-options',
  styles: ':host { display: block; }',
  imports: [NumberField],
  template: `
    @let s = session();
    <section class="group">
      <div class="row">
        <h2><label [for]="s.toolId + '-net'">Net</label></h2>
        <select class="select" [id]="s.toolId + '-net'" (change)="s.chooseNet($any($event.target).value)">
          @if (!s.net()) {
            <option value="" selected disabled>Choose a net</option>
          }
          @for (net of nets(); track net) {
            <option [value]="net" [selected]="net === s.net()">{{ net }}</option>
          }
        </select>
      </div>
    </section>

    <section class="group">
      <h2>{{ placement() }}</h2>
      <ng-content />
      @if (!compact()) {
        <label class="check">
          <input type="checkbox" [checked]="s.refill()" (change)="s.refill.set($any($event.target).checked)" />
          Refill zones after placing
        </label>
      }
      <ng-content select="[check]" />
      <ng-content select="[note]" />
    </section>

    <section class="group">
      <h2>Via</h2>
      <app-number-field label="Copper diameter" [(value)]="s.copper" [error]="s.copperError()" />
      <app-number-field label="Drill diameter" [(value)]="s.drill" [error]="s.drillError()" />
      @if (!compact()) {
        <app-number-field label="Clearance" [step]="0.01" [(value)]="s.clearance" [error]="s.clearanceError()" />
      }
    </section>
  `,
})
export class ViaOptions {
  readonly session = input.required<ViaSession<any>>();
  readonly placement = input.required<string>();
  /** Leaves the clearance and the refill to the tool. */
  readonly compact = input(false);

  /** Only the nets with copper zones, if the tool lists zones. */
  protected readonly nets = computed(() => {
    const s = this.session();
    const zones = s.plan().netZones;
    return zones ? s.nets().filter((name) => zones[name] || name === s.net()) : s.nets();
  });
}
