import { Component, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';

import { toolById } from '../core/tools';
import { Warning, Warnings } from '../core/warnings';

/** The warnings of several tools, each with the way to it. */
@Component({
  selector: 'app-warning-list',
  imports: [RouterLink],
  template: `
    <ul aria-label="Warnings of other tools">
      @for (warning of warnings(); track warning.tool + warning.key) {
        <li>
          <span><a [routerLink]="'/' + warning.tool">{{ nameOf(warning) }}</a>: {{ warning.text }}</span>
          <button type="button" class="btn small" [attr.aria-label]="'Ignore: ' + warning.text" title="Hides it until it changes" (click)="service.ignore(warning)">Ignore</button>
        </li>
      }
    </ul>
  `,
  styles: `
    ul { display: grid; gap: 4px; max-height: 118px; margin: 0; padding: 8px 20px; overflow-y: auto; border-bottom: 1px solid var(--line); list-style: none; }
    li { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    span { min-width: 0; color: var(--warn); overflow-wrap: anywhere; }
    a { color: inherit; font-weight: 600; }
  `,
})
export class WarningList {
  readonly warnings = input.required<readonly Warning[]>();
  protected readonly service = inject(Warnings);

  protected nameOf({ tool }: Warning): string {
    return toolById(tool).name;
  }
}
