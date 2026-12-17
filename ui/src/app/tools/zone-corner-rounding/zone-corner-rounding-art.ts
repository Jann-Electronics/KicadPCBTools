import { Component } from '@angular/core';

@Component({
  selector: 'app-zone-corner-rounding-art',
  template: `
    <svg class="board-art" viewBox="0 0 700 150" preserveAspectRatio="xMidYMid slice">
      <path
        class="copper"
        d="M234 22H388A52 52 0 0 1 440 74H456A14 14 0 0 1 470 88V128H268A34 34 0 0 1 234 94Z"
      />
      <path class="silk" stroke-dasharray="5 5" d="M388 22H440V74M456 74H470V88M268 128H234V94" />
    </svg>
  `,
})
export class ZoneCornerRoundingArt {}
