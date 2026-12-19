import { Component, computed, input } from '@angular/core';

import { ViaSession } from './via-session';
import { ZoomControls } from './zoom-controls';

/** The open board and where the vias would go. The discs are zero length strokes with round caps. */
@Component({
  selector: 'app-via-preview',
  imports: [ZoomControls],
  template: `
    @let s = session();
    @let board = s.board();
    @let plan = s.plan();
    <svg
      class="canvas"
      role="img"
      [attr.aria-label]="'The board with ' + plan.vias.length + ' new vias'"
      [attr.viewBox]="s.zoom.viewBox()"
      (wheel)="s.zoom.wheel($event)"
      (pointerdown)="s.zoom.startPan($event)"
      (pointermove)="s.zoom.pan($event)"
      (pointerup)="s.zoom.endPan()"
      (pointercancel)="s.zoom.endPan()"
    >
      @if (board) {
        @for (zone of zones(); track zone.id) {
          <path class="zone" [class]="zone.side" [attr.d]="zone.fill" />
        }
        <g class="copper" [class.dim]="plan.vias.length || plan.route.length">
          @for (track of board.tracks; track $index) {
            <path class="line" [class]="track.side" [attr.d]="track.d" [attr.stroke-width]="track.width" />
          }
          @for (pad of board.pads; track $index) {
            <path class="area" [class]="pad.side" [attr.d]="pad.d" />
          }
          @for (via of board.vias; track $index) {
            <path class="line via" [attr.d]="via.d" [attr.stroke-width]="via.width" />
          }
        </g>
        @for (hole of board.holes; track $index) {
          <path class="line hole" [attr.d]="hole.d" [attr.stroke-width]="hole.width" />
        }
        <path class="edge" [attr.d]="board.outline" />
        @if (plan.focus) {
          @for (zone of zones(); track zone.id) {
            <path class="edge target" [attr.d]="zone.outline" />
          }
        }
        @for (track of plan.route; track $index) {
          <path class="line route" [class]="track.side" [attr.d]="track.d" [attr.stroke-width]="track.width" />
        }
        <path class="line new" [attr.d]="discs()" [attr.stroke-width]="s.copper()" />
        <path class="line new-hole" [attr.d]="discs()" [attr.stroke-width]="s.drill()" />
        <path class="arrow" [attr.d]="plan.arrows" />
      }
    </svg>
    @if (s.failed()) {
      <p class="failed">The preview could not be updated. {{ plan.problem }}</p>
    }
    <app-zoom-controls [view]="s.zoom" />
    <p class="canvas-note">
      <span class="key new" aria-hidden="true"></span> New vias
      @if (board?.vias?.length) {
        <span class="key via" aria-hidden="true"></span> Vias already on the board
      }
      @if (s.updating()) {
        <span class="updating">Updating...</span>
      }
    </p>
  `,
  styles: `
    :host { --new: #6dffe0; position: relative; display: block; min-width: 0; min-height: 0; overflow: hidden; background: var(--kc-bg); }
    .canvas { position: absolute; inset: 0; touch-action: none; cursor: grab; }
    .canvas:active { cursor: grabbing; }
    .canvas-note { position: absolute; bottom: 10px; left: 14px; display: flex; align-items: center; gap: 6px; pointer-events: none; }

    path { --side: #7f93ab; }
    .front { --side: var(--kc-front); }
    .back { --side: var(--kc-back); }
    .through { --side: #c2a14d; }
    .line { fill: none; stroke: var(--side); stroke-linecap: round; stroke-linejoin: round; }
    .area { fill: var(--side); fill-rule: evenodd; }
    .copper { opacity: 0.75; }
    .copper.dim { opacity: 0.4; }
    .zone { fill: var(--side); fill-opacity: 0.3; fill-rule: evenodd; }
    .via { stroke: #8d99a6; }
    .hole { stroke: var(--kc-bg); }
    .edge { fill: none; stroke: var(--kc-edge); stroke-width: 1px; vector-effect: non-scaling-stroke; }
    .target { stroke: #fff; stroke-dasharray: 5 4; }
    .new { stroke: var(--new); }
    .new-hole { stroke: var(--kc-bg); }
    .arrow { fill: none; stroke: #fff; stroke-width: 2px; stroke-linecap: round; stroke-linejoin: round; vector-effect: non-scaling-stroke; }

    .key { width: 10px; height: 10px; border: 3px solid var(--new); border-radius: 50%; background: var(--kc-bg); }
    .key.via { margin-left: 8px; border-color: #8d99a6; }
    .failed { position: absolute; top: 14px; left: 14px; max-width: 46ch; color: #ffc46b; pointer-events: none; }
    .updating { margin-left: 8px; color: #e3ebf5; }
  `,
})
export class ViaPreview {
  readonly session = input.required<ViaSession<any>>();

  protected readonly zones = computed(() => {
    const targets = new Set(this.session().plan().zones);
    return (this.session().board()?.zones ?? []).filter((z) => targets.has(z.id));
  });
  protected readonly discs = computed(() =>
    this.session().plan().vias.map(([x, y]) => `M${x} ${y}h0`).join(''),
  );
}
