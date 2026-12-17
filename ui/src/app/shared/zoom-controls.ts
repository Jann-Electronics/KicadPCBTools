import { Component, input } from '@angular/core';

import { ZoomView } from '../core/zoom-view';

@Component({
  selector: 'app-zoom-controls',
  template: `
    <button class="btn small" type="button" aria-label="Zoom out" (click)="view().zoom(-1)">-</button>
    <button class="btn small" type="button" aria-label="Zoom in" (click)="view().zoom(1)">+</button>
    <button class="btn small" type="button" (click)="view().fit()">Fit</button>
  `,
  styles: `
    :host { position: absolute; top: 12px; right: 12px; display: flex; gap: 6px; }
    .btn { border-color: #52677f; background: #0c2036; color: #e3ebf5; }
    .btn:hover:not(:disabled) { background: #1b3552; }
  `,
})
export class ZoomControls {
  readonly view = input.required<ZoomView>();
}
