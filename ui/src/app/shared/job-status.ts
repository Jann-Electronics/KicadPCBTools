import { Component, input } from '@angular/core';

import { Job } from '../core/job';

/** What happens with the current operation. When idle it shows the content it gets. */
@Component({
  selector: 'app-job-status',
  template: `
    @let state = job().state();
    <div class="status" role="status">
      @switch (state.kind) {
        @case ('running') {
          <span class="bar" aria-hidden="true"></span>
          <p>{{ state.step }}</p>
        }
        @case ('done') {
          <p class="title" [class]="state.tone">{{ state.title }}</p>
          @if (state.detail) {
            <p class="detail hint">{{ state.detail }}</p>
          }
        }
        @default {
          <ng-content />
        }
      }
    </div>
  `,
  styles: `
    :host { flex: 1; min-width: 0; }
    @media (max-width: 519px) { :host { flex-basis: 100%; } }
    .status { max-height: 132px; overflow-y: auto; overflow-wrap: anywhere; }
    .title { font-weight: 600; white-space: pre-line; }
    .title.ok { color: var(--accent); }
    .title.warn { color: var(--warn); }
    .title.error { color: var(--danger); }
    .detail { max-width: 90ch; white-space: pre-line; }
    .bar {
      display: block;
      width: min(240px, 100%);
      height: 3px;
      margin-bottom: 6px;
      border-radius: 2px;
      background: linear-gradient(90deg, var(--line) 0 35%, var(--accent) 50%, var(--line) 65%) 0 0 / 300% 100%;
      animation: slide 1.2s linear infinite;
    }
    @keyframes slide { from { background-position: 100% 0; } to { background-position: 0 0; } }
  `,
})
export class JobStatus {
  readonly job = input.required<Job>();
}
