import { Component, inject } from '@angular/core';

import { OnTop } from '../core/on-top';
import { Glyph } from './glyph';

const BODY = 'M5 11h14v9H5ZM12 14.5v2';

@Component({
  selector: 'app-on-top-button',
  imports: [Glyph],
  template: `
    <button
      type="button"
      class="btn small"
      aria-label="Keep the window on top"
      [attr.aria-pressed]="onTop.on()"
      [title]="onTop.on() ? 'The window stays on top. Click to let others cover it.' : 'Keep the window on top'"
      (click)="onTop.toggle()"
    >
      <app-glyph [path]="onTop.on() ? locked : unlocked" />
    </button>
  `,
  styles: `
    :host { display: block; }
    .btn { width: 28px; padding: 0; }
    .btn[aria-pressed='true'] { border-color: var(--accent); background: var(--accent-soft); color: var(--accent); }
    app-glyph { zoom: 0.75; }
  `,
})
export class OnTopButton {
  protected readonly onTop = inject(OnTop);
  protected readonly locked = `${BODY}M8 11V8a4 4 0 0 1 8 0v3`;
  protected readonly unlocked = `${BODY}M8 11V7a4 4 0 0 1 7.7-1.5`;
}
