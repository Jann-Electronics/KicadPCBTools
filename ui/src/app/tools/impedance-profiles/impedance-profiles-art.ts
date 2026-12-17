import { Component } from '@angular/core';

/** A differential pair from pad to pad, with the target impedance. */
@Component({
  selector: 'app-impedance-profiles-art',
  template: `
    <svg class="board-art" viewBox="0 0 700 150" preserveAspectRatio="xMidYMid slice">
      <rect class="copper" width="700" height="150" />
      @for (line of pair; track line) {
        <path class="track gap" [attr.d]="line" stroke-width="30" />
      }
      <rect class="gap" x="184" y="34" width="62" height="52" rx="3" />
      <rect class="gap" x="454" y="66" width="62" height="52" rx="3" />
      @for (line of pair; track line) {
        <path class="track" [attr.d]="line" stroke-width="9" />
      }
      @for (y of [50, 70]; track y) {
        <rect class="gold" x="192" [attr.y]="y - 6" width="46" height="12" rx="1" />
        <rect class="gold" x="462" [attr.y]="y + 26" width="46" height="12" rx="1" />
      }
      <text x="440" y="43">90 Ω</text>
      @for (via of vias; track $index) {
        <circle class="gold" [attr.cx]="via[0]" [attr.cy]="via[1]" r="7" />
        <circle class="drill" [attr.cx]="via[0]" [attr.cy]="via[1]" r="3.400" />
      }
    </svg>
  `,
  styles: 'text { font-size: 24px; }',
})
export class ImpedanceProfilesArt {
  protected readonly pair = ['M236 50H318L350 82H464', 'M236 70H310L342 102H464'];
  protected readonly vias = [[200, 112], [244, 112], [288, 112]];
}
