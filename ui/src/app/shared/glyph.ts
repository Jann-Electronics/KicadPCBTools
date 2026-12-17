import { Component, input } from '@angular/core';

@Component({
  selector: 'app-glyph',
  template: `
    <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
      <path [attr.d]="path()" />
    </svg>
  `,
  styles: `
    :host { display: grid; }
    path { fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linejoin: round; stroke-linecap: round; }
  `,
})
export class Glyph {
  readonly path = input.required<string>();
}
