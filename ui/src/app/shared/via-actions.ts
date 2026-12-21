import { Component, computed, input, output } from '@angular/core';

import { JobStatus } from './job-status';
import { ViaSession } from './via-session';

@Component({
  selector: 'app-via-actions',
  imports: [JobStatus],
  template: `
    @let s = session();
    @let state = s.job.state();
    @let plan = s.plan();
    <app-job-status [job]="s.job">
      @if (hint()) {
        <p>{{ hint() }}</p>
      } @else if (!s.valid()) {
        <p>Check the values marked in red.</p>
      } @else if (plan.problem) {
        <p class="problem">{{ plan.problem }}</p>
      } @else if (plan.vias.length) {
        <p class="num">
          {{ plan.vias.length }} {{ plan.vias.length === 1 ? 'via' : 'vias' }} will
          @if (s.editing(); as group) { replace the {{ group.vias }} of this group, } @else { be placed, }
          {{ plan.skipped }} skipped.
        </p>
      } @else if (s.updating()) {
        <p>Reading the board...</p>
      } @else if (plan.reason) {
        <p class="problem">{{ plan.reason }}</p>
      } @else {
        <p>No new via fits with these values.</p>
      }
    </app-job-status>
    @if (state.kind === 'running') {
      <button class="btn" type="button" [disabled]="!state.canCancel" (click)="s.job.cancel()">Cancel</button>
    } @else {
      <button class="btn" type="button" (click)="s.reload()">Reload board</button>
      @if (s.editing()) {
        <button class="btn" type="button" (click)="s.cancelEdit()">Cancel edit</button>
      }
      <button class="btn primary" type="button" [disabled]="!ready()" (click)="place.emit()">
        {{ s.editing() ? 'Replace group' : 'Place vias' }}
      </button>
    }
  `,
  styles: `
    :host { display: contents; }
    .problem { color: var(--warn); }
  `,
})
export class ViaActions {
  readonly session = input.required<ViaSession<any>>();
  /** What is missing before vias can be placed. */
  readonly hint = input.required<string>();
  readonly place = output();

  protected readonly ready = computed(() => this.session().valid() && !this.hint());
}
