import { Component, computed, input, output } from '@angular/core';

import { BoardPicker } from '../core/board-picker';
import { Point } from '../core/geometry';
import { BOARD_STYLES, BoardCopper } from './board-copper';
import { ViaSession } from './via-session';
import { ZoomControls } from './zoom-controls';

/** The open board and where the vias would go. The discs are zero length strokes with round caps. */
@Component({
  selector: 'app-via-preview',
  imports: [BoardCopper, ZoomControls],
  template: `
    @let s = session();
    @let board = s.board();
    @let plan = s.plan();
    <svg
      class="canvas"
      role="img"
      [attr.aria-label]="'The board with ' + plan.vias.length + ' new vias'"
      [attr.viewBox]="s.zoom.viewBox()"
      [class.picks]="picker()"
      [class.over]="picker()?.isOver()"
      (contextmenu)="picker() && $event.preventDefault()"
      (wheel)="s.zoom.wheel($event)"
      (pointerdown)="picker() ? picker()!.press($event) : s.zoom.startPan($event)"
      (pointermove)="picker() ? picker()!.move($event) : s.zoom.pan($event)"
      (pointerup)="picker() ? picker()!.release($event) : release($event)"
      (pointercancel)="picker() ? picker()!.cancel() : s.zoom.endPan()"
    >
      @if (board) {
        @for (zone of zones(); track zone.id) {
          <path class="zone" [class]="zone.side" [class.off]="zone.off" [attr.d]="zone.fill" />
        }
        @for (zone of blockingZones(); track zone.id) {
          <path class="zone" [class]="zone.side" [attr.d]="zone.fill" />
          <path class="edge blocking" [attr.d]="zone.outline" />
        }
        <g [appBoardCopper]="board" [dim]="!!(plan.vias.length || plan.route.length)" />
        @if (plan.focus) {
          @for (zone of zones(); track zone.id) {
            <path class="edge target" [attr.d]="zone.outline" />
          }
        }
        @for (track of plan.route; track $index) {
          <path class="line route" [class]="track.side" [attr.d]="track.d" [attr.stroke-width]="track.width" />
        }
        <path class="edge picked" [attr.d]="picked()" />
        @if (hoveredOutline(); as d) {
          <path class="edge hovered" [attr.d]="d" />
        }
        @if (s.chosen(); as group) {
          <path class="line chosen" [class.removed]="s.editing()" [attr.d]="dots(group.points)" [attr.stroke-width]="group.size" />
        }
        <path class="line new" [attr.d]="discs()" [attr.stroke-width]="s.copper()" />
        <path class="line new-hole" [attr.d]="discs()" [attr.stroke-width]="s.drill()" />
        <path class="arrow" [attr.d]="plan.arrows" />
        @if (plan.targets && pickable()) {
          @for (zone of zones(); track zone.id) {
            <path
              class="press"
              [attr.data-zone]="zone.id"
              [attr.d]="zone.outline"
              (pointerenter)="s.hovered.set(zone.id)"
              (pointerleave)="s.hovered.set('')"
            >
              <title>{{ zone.off ? 'Click to fill this zone' : 'Click to leave this zone out' }}</title>
            </path>
          }
        }
        @if (picker()?.box(); as b) {
          <path class="pick-box" [attr.d]="'M' + b[0] + 'H' + b[1][0] + 'V' + b[1][1] + 'H' + b[0][0] + 'Z'" />
        }
      }
    </svg>
    <div class="top"><ng-content /></div>
    @if (s.failed()) {
      <p class="failed">The preview could not be updated. {{ plan.problem }}</p>
    }
    <app-zoom-controls [view]="s.zoom" />
    <p class="canvas-note">
      <span class="key new" aria-hidden="true"></span> New vias
      @if (s.chosen()) {
        <span class="key" [class]="s.editing() ? 'removed' : 'chosen'" aria-hidden="true"></span>
        {{ s.editing() ? 'Vias to replace' : 'Chosen group' }}
      }
      @if (board?.vias?.length) {
        <span class="key via" aria-hidden="true"></span> Vias already on the board
      }
      @if (blockingZones().length) {
        <span class="key blocking" aria-hidden="true"></span> Zones in the way
      }
      @if (s.updating()) {
        <span class="updating">Updating...</span>
      }
    </p>
  `,
  styles: [BOARD_STYLES, `
    :host { --new: #6dffe0; position: relative; display: block; min-width: 0; min-height: 0; overflow: hidden; background: var(--kc-bg); }
    .canvas { position: absolute; inset: 0; touch-action: none; cursor: grab; }
    .canvas:active { cursor: grabbing; }
    .canvas.picks { cursor: default; }
    .canvas.over { cursor: pointer; }
    .canvas-note { position: absolute; bottom: 10px; left: 14px; display: flex; align-items: center; gap: 6px; pointer-events: none; }

    .zone { fill: var(--side); fill-opacity: 0.3; fill-rule: evenodd; }
    .zone.off { fill-opacity: 0.1; }
    .press { fill: transparent; pointer-events: all; cursor: pointer; }
    .edge.blocking { stroke: #ffc46b; stroke-dasharray: 5 4; }
    .target { stroke: #fff; stroke-dasharray: 5 4; }
    .picked { stroke: #fff; stroke-width: 1.5px; }
    .top { position: absolute; top: 12px; left: 14px; }
    .hovered { stroke: #ffc46b; stroke-width: 2.5px; }
    .chosen { stroke: #fff; }
    .chosen.removed { stroke: #ff7a7a; opacity: 0.7; }
    .new { stroke: var(--new); }
    .new-hole { stroke: var(--kc-bg); }
    .arrow { fill: none; stroke: #fff; stroke-width: 2px; stroke-linecap: round; stroke-linejoin: round; vector-effect: non-scaling-stroke; }

    .key { width: 10px; height: 10px; border: 3px solid var(--new); border-radius: 50%; background: var(--kc-bg); }
    .key.chosen { margin-left: 8px; border-color: #fff; }
    .key.removed { margin-left: 8px; border-color: #ff7a7a; }
    .key.via { margin-left: 8px; border-color: #8d99a6; }
    .key.blocking { margin-left: 8px; border: 1px dashed #ffc46b; border-radius: 2px; }
    .failed { position: absolute; top: 52px; left: 14px; max-width: 46ch; color: #ffc46b; pointer-events: none; }
    .updating { margin-left: 8px; color: #e3ebf5; }
  `],
})
export class ViaPreview {
  readonly session = input.required<ViaSession<any>>();

  /** The zones of the net can be marked with a click. */
  readonly pickable = input(false);
  /** Zones of other nets to draw because they keep vias out, by id. */
  readonly blocking = input<string[]>([]);
  /** Selects what the vias follow. */
  readonly picker = input<BoardPicker>();
  /** The middle lines of what is selected. */
  readonly picked = input('');
  /** A zone that can be marked was clicked. */
  readonly zoneClick = output<string>();

  /** The largest first, so a zone inside another can be clicked. */
  protected readonly zones = computed(() => {
    const plan = this.session().plan();
    const filled = new Set(plan.zones);
    const area = new Map((plan.targets ?? []).map((z) => [z.id, z.size[0] * z.size[1]]));
    return (this.session().board()?.zones ?? [])
      .filter((z) => filled.has(z.id) || area.has(z.id))
      .map((z) => ({ ...z, off: !filled.has(z.id) }))
      .sort((a, b) => (area.get(b.id) ?? 0) - (area.get(a.id) ?? 0));
  });
  protected readonly blockingZones = computed(() => {
    const ids = new Set(this.blocking());
    return (this.session().board()?.zones ?? []).filter((z) => ids.has(z.id));
  });
  protected readonly hoveredOutline = computed(() => {
    const id = this.session().hovered();
    return id ? this.session().board()?.zones.find((z) => z.id === id)?.outline : undefined;
  });
  protected readonly discs = computed(() => this.dots(this.session().plan().vias));

  protected release(event: PointerEvent): void {
    if (!this.session().zoom.endPan(event)) return;
    const zone = document.elementFromPoint(event.clientX, event.clientY)?.getAttribute('data-zone');
    if (zone) this.zoneClick.emit(zone);
  }

  protected dots(points: Point[]): string {
    return points.map(([x, y]) => `M${x} ${y}h0`).join('');
  }
}
