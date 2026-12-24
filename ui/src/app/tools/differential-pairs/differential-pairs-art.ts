import { Component } from '@angular/core';

/** A pair that opens evenly from two round pads to two pads of a component. */
@Component({
  selector: 'app-differential-pairs-art',
  template: `
    <svg class="board-art" viewBox="0 0 700 150" preserveAspectRatio="xMidYMid slice">
      @for (line of pair; track line) {
        <path class="track" [attr.d]="line" stroke-width="9" />
      }
      @for (y of [40, 110]; track y) {
        <circle class="gold" cx="212" [attr.cy]="y" r="19" />
        <circle class="drill" cx="212" [attr.cy]="y" r="9" />
        <rect class="gold" x="462" [attr.y]="y - 12" width="50" height="24" rx="3" />
      }
    </svg>
  `,
})
export class DifferentialPairsArt {
  protected readonly pair = ['M212 40H254L281 67H419L446 40H487', 'M212 110H254L281 83H419L446 110H487'];
}
