import { Component } from '@angular/core';

@Component({
  selector: 'app-pad-rounding-art',
  template: `
    <svg class="board-art" viewBox="0 0 700 150" preserveAspectRatio="xMidYMid slice">
      <rect class="gold" x="212" y="40" width="78" height="70" />
      <path class="silk arrow" d="M324 75H376M361 60L376 75L361 90" />
      <rect class="gold" x="410" y="40" width="78" height="70" rx="24" />
    </svg>
  `,
  styles: '.board-art .arrow { stroke-width: 4; stroke-linecap: round; }',
})
export class PadRoundingArt {}
