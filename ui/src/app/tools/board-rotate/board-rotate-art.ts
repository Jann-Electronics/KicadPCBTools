import { Component } from '@angular/core';

/** The board straightened, with the outline of how it was before turning it. */
@Component({
  selector: 'app-board-rotate-art',
  template: `
    <svg class="board-art" viewBox="0 0 700 150" preserveAspectRatio="xMidYMid slice">
      <path class="silk" stroke-dasharray="5 6" opacity="0.6" transform="translate(335 76) rotate(-28)" [attr.d]="outline" />
      <g transform="translate(335 76)">
        <path class="copper" stroke="var(--silk)" stroke-width="2.500" stroke-linejoin="round" [attr.d]="outline" />
        <path class="track gap" stroke-width="4" d="M-15 22H18V10H36M-15 12H5V-18H20" />
        @for (y of [-15, -2, 11]; track y) {
          <rect class="gold" x="-50" [attr.y]="y" width="8" height="8" />
          <rect class="gold" x="-16" [attr.y]="y" width="8" height="8" />
        }
        <rect class="drill" x="-43" y="-20" width="28" height="43" rx="2" />
        @for (hole of holes; track $index) {
          <circle class="gold" [attr.cx]="hole[0]" [attr.cy]="hole[1]" r="6.500" />
          <circle class="drill" [attr.cx]="hole[0]" [attr.cy]="hole[1]" r="3" />
        }
      </g>
      <path class="silk turn" d="M430 32A105 105 0 0 1 440 72M430 64L440 74L449 62" />
      <text class="angle" x="478" y="60">28°</text>
    </svg>
  `,
  styles: `
    .board-art .turn { stroke-width: 3; stroke-linecap: round; }
    .angle { font-size: 20px; }
  `,
})
export class BoardRotateArt {
  protected readonly outline = 'M-62 -42H30L62 -10V42H-62Z';
  protected readonly holes = [[42, 10], [26, -18], [42, 30]];
}
