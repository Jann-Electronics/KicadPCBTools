import { Component } from '@angular/core';

import { distanceToPath, Point } from '../../core/geometry';

const TRACK: Point[] = [[396, 75], [440, 75], [485, 30], [700, 30]];
/** The center of the resistor and the area the vias leave free around it. */
const PART: Point[] = [[285, 75], [415, 75]];
const PITCH = 30;

/** A resistor with a pad joined to the copper zone and the vias that fill the rest. */
@Component({
  selector: 'app-via-stitching-art',
  template: `
    <svg class="board-art" viewBox="0 0 700 150" preserveAspectRatio="xMidYMid slice">
      <rect class="copper" width="700" height="150" />
      <polyline class="track gap" [attr.points]="track" stroke-width="26" />
      <rect class="gap" x="276" y="48" width="148" height="54" rx="3" />
      <polyline class="track" [attr.points]="track" stroke-width="10" />
      <path class="copper" d="M270 69H300V81H270ZM298 44H310V106H298Z" />
      <rect class="gold" x="286" y="57" width="36" height="36" rx="2" />
      <rect class="gold" x="378" y="57" width="36" height="36" rx="2" />
      <rect class="drill" x="318" y="59" width="64" height="32" rx="2" />
      <text x="350" y="81">103</text>
      @for (via of vias; track $index) {
        <circle class="gold" [attr.cx]="via[0]" [attr.cy]="via[1]" r="7" />
        <circle class="drill" [attr.cx]="via[0]" [attr.cy]="via[1]" r="3.4" />
      }
    </svg>
  `,
})
export class ViaStitchingArt {
  protected readonly track = TRACK.join(' ');
  protected readonly vias = Array.from({ length: 24 * 5 }, (_, i): Point => [
    5 + (i % 24) * PITCH,
    15 + Math.floor(i / 24) * PITCH,
  ]).filter((via) => distanceToPath(via, TRACK) > 22 && distanceToPath(via, PART) > 40);
}
