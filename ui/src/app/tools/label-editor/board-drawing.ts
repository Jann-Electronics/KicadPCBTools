import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { Drawing } from './drawing';

/** The board in the background. It is kept apart so it is not checked on every pointer move. */
@Component({
  selector: 'g[appBoardDrawing]',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[attr.transform]': "back() ? 'scale(-1 1)' : null" },
  template: `
    <svg:path class="edge" [attr.d]="board().outline" />
    <svg:g class="pads" [class.back]="back()">
      @for (pad of pads(); track $index) {
        <svg:rect
          [attr.x]="pad.x - pad.width / 2"
          [attr.y]="pad.y - pad.height / 2"
          [attr.width]="pad.width"
          [attr.height]="pad.height"
          [attr.rx]="pad.radius"
          [attr.transform]="pad.angle ? 'rotate(' + pad.angle + ' ' + pad.x + ' ' + pad.y + ')' : null"
        />
      }
    </svg:g>
    @for (stroke of silk(); track $index) {
      <svg:path class="silk" [class.filled]="stroke.filled" [attr.d]="stroke.d" [attr.stroke-width]="stroke.width" />
    }
    @for (stroke of art(); track $index) {
      <svg:path class="art" [attr.d]="stroke.d" />
    }
  `,
  styles: `
    .edge { fill: none; stroke: var(--kc-edge); stroke-width: 1px; vector-effect: non-scaling-stroke; }
    .pads { fill: var(--kc-front); opacity: 0.6; }
    .pads.back { fill: var(--kc-back); }
    .silk { fill: none; stroke: #8f9166; stroke-linecap: round; stroke-linejoin: round; }
    .art { fill: var(--kc-silk); fill-rule: evenodd; }
    .silk.filled { fill: #8f9166; fill-rule: evenodd; }
  `,
})
export class BoardDrawing {
  readonly board = input.required<Drawing>();
  readonly back = input.required<boolean>();
  /** The drawings that are drawn separately. */
  readonly hidden = input<ReadonlySet<string>>(new Set());

  private readonly parts = computed(() => this.board().parts.filter((p) => !p.label));
  protected readonly pads = computed(() =>
    this.parts().flatMap((part) => part.pads.filter((pad) => (this.back() ? pad.back : pad.front))),
  );
  protected readonly art = computed(() => {
    const placed = this.board().parts.filter((p) => p.label && !this.hidden().has(p.id));
    return placed.flatMap((part) => part.silk[this.back() ? 'back' : 'front']);
  });
  protected readonly silk = computed(() => {
    const side = this.back() ? 'back' : 'front';
    return [...this.parts().flatMap((part) => part.silk[side]), ...this.board().loose[side]];
  });
}
