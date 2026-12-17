import { Component } from '@angular/core';

/** The layers of a board one by one and, at the end, the finished board. */
@Component({
  selector: 'app-project-exporter-art',
  template: `
    <svg class="board-art" viewBox="0 0 700 150" preserveAspectRatio="xMidYMid slice">
      @for (layer of layers; track layer; let i = $index) {
        <g [attr.transform]="'translate(' + (90 + i * 104) + ' 75) matrix(0.74 0.17 0 0.88 0 0)'">
          <path [class]="'sheet ' + layer" d="M-60 -32H44L60 -16V32H-60Z" />
          @switch (layer) {
            @case ('edge') {
              <path class="silk" stroke-dasharray="4 5" opacity="0.6" d="M-52 -24H40L52 -12V24H-52Z" />
            }
            @case ('legend') {
              <path class="silk" [attr.d]="parts" />
              <text x="-8" y="-8">U1</text>
            }
            @case ('copper') {
              <path class="track traces" [attr.d]="traces" />
            }
            @case ('board') {
              <path class="track" stroke-width="5" [attr.d]="traces" />
              <path class="silk" [attr.d]="parts" />
            }
          }
          @for (pad of layer === 'edge' || layer === 'legend' ? [] : pads; track $index) {
            @if (layer === 'paste') {
              <rect class="gold" [attr.x]="pad[0] - 5" [attr.y]="pad[1] - 5" width="10" height="10" />
            } @else {
              @if (layer !== 'drills') {
                <circle class="gold" [attr.cx]="pad[0]" [attr.cy]="pad[1]" r="6.500" />
              }
              @if (layer !== 'copper') {
                <circle class="drill" [attr.cx]="pad[0]" [attr.cy]="pad[1]" r="3.500" />
              }
            }
          }
        </g>
      }
    </svg>
  `,
  styles: `
    .sheet { fill: var(--mask-dark); stroke: var(--silk); stroke-width: 2; stroke-linejoin: round; }
    .sheet.paste, .sheet.board { fill: var(--mask); }
    .sheet.drills { fill: var(--mask-copper); }
    .board-art .traces { stroke: var(--gold); stroke-width: 6; }
  `,
})
export class ProjectExporterArt {
  protected readonly layers = ['edge', 'legend', 'paste', 'copper', 'drills', 'board'];
  protected readonly parts = 'M12 -24H38V-5H12ZM-50 15H-32V26H-50Z';
  protected readonly traces = 'M-46 -16H-14L10 8H46M-46 4H-22L-2 24H46';
  protected readonly pads = [[-46, -16], [46, 8], [-46, 4], [46, 24]];
}
