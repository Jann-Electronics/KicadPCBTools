import { Component } from '@angular/core';

import { distanceToPath, Point, samplePath } from '../../core/geometry';

const TRACK: Point[] = [[0, 104], [300, 104], [358, 46], [700, 46]];
const OFFSET = 25;

@Component({
  selector: 'app-route-shielding-art',
  template: `
    <svg class="board-art" viewBox="0 0 700 150" preserveAspectRatio="xMidYMid slice">
      <polyline class="track" [attr.points]="track" stroke-width="11" />
      @for (via of vias; track $index) {
        <circle class="gold" [attr.cx]="via[0]" [attr.cy]="via[1]" r="7.500" />
        <circle class="drill" [attr.cx]="via[0]" [attr.cy]="via[1]" r="3.600" />
      }
    </svg>
  `,
})
export class RouteShieldingArt {
  protected readonly track = TRACK.join(' ');
  protected readonly vias = samplePath(TRACK, 23.5)
    .flatMap(({ point, normal }): Point[] => [
      [point[0] + normal[0] * OFFSET, point[1] + normal[1] * OFFSET],
      [point[0] - normal[0] * OFFSET, point[1] - normal[1] * OFFSET],
    ])
    .filter((via) => distanceToPath(via, TRACK) > OFFSET - 1);
}
