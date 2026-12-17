import { Component } from '@angular/core';

/** The silkscreen of an IC lifted over its pads, as a separate layer. */
@Component({
  selector: 'app-detach-silkscreen-art',
  template: `
    <svg class="board-art" viewBox="0 0 700 150" preserveAspectRatio="xMidYMid slice">
      <g [attr.transform]="'translate(350 101)' + plane">
        <rect class="copper" x="-62" y="-62" width="124" height="124" rx="5" />
        @for (pin of [0, 1, 2, 3]; track pin) {
          <rect class="gold" x="-50" [attr.y]="-45 + pin * 26" width="24" height="13" />
          <rect class="gold" x="26" [attr.y]="-45 + pin * 26" width="24" height="13" />
        }
        <path class="silk from" [attr.d]="outline" />
      </g>
      <path class="silk from" d="M291.500 54.500V112.500M322.500 67.500V125.500M408.500 31.500V89.500" />
      <g [attr.transform]="'translate(350 43)' + plane">
        <path class="silk" stroke-width="3" [attr.d]="outline" />
        <circle cx="-8" cy="-39" r="5" fill="var(--silk)" />
      </g>
    </svg>
  `,
  styles: '.from { stroke-dasharray: 4 5; opacity: 0.6; }',
})
export class DetachSilkscreenArt {
  protected readonly plane = ' matrix(0.86 0.36 -0.86 0.36 0 0)';
  protected readonly outline = 'M-18 -50H18V50H-18Z';
}
