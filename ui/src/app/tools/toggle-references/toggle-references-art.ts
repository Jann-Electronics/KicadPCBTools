import { Component } from '@angular/core';

@Component({
  selector: 'app-toggle-references-art',
  template: `
    <svg class="board-art" viewBox="0 0 700 150" preserveAspectRatio="xMidYMid slice">
      @for (pin of [0, 1, 2, 3]; track pin) {
        <rect class="gold" [attr.x]="311 + pin * 22" y="28" width="11" height="19" />
        <rect class="gold" [attr.x]="311 + pin * 22" y="103" width="11" height="19" />
      }
      <rect class="silk" x="302" y="53" width="96" height="44" />
      <text x="350" y="82">U1</text>

      @for (chip of chips; track chip.x) {
        <rect class="gold" [attr.x]="chip.x - 14" y="28" width="28" height="24" />
        <rect class="gold" [attr.x]="chip.x - 14" y="72" width="28" height="24" />
        <path class="silk" [attr.d]="'M' + (chip.x - 21) + ' 24V100M' + (chip.x + 21) + ' 24V100'" />
        <text [attr.x]="chip.x" y="124" [attr.opacity]="chip.shown ? 1 : 0.3">{{ chip.reference }}</text>
      }
    </svg>
  `,
  styles: 'text { font-size: 20px; }',
})
export class ToggleReferencesArt {
  protected readonly chips = [
    { x: 222, reference: 'R1', shown: true },
    { x: 478, reference: 'R2', shown: false },
  ];
}
