import { Component, input } from '@angular/core';

import { Point } from '../core/geometry';

export type Side = 'front' | 'back' | 'inner' | 'through';

export interface Stroke {
  width: number;
  d: string;
}

export interface SideStroke extends Stroke {
  side: Side;
}

export interface BoardDrawing {
  outline: string;
  bounds: number[] | null;
  zones: { id: string; outline: string; side: Side; fill: string }[];
  tracks: SideStroke[];
  pads: { side: Side; d: string }[];
  vias: Stroke[];
  holes: Stroke[];
  /** Each track, in the tools that select them: its middle line, and the route it belongs to. */
  picks?: { id: string; route: number; width: number; points: Point[] }[];
}

/** The colors of each side, for what is drawn over the board. The discs are zero length strokes with round caps. */
export const BOARD_STYLES = `
  path { --side: #7f93ab; }
  .front { --side: var(--kc-front); }
  .back { --side: var(--kc-back); }
  .through { --side: #c2a14d; }
  .line { fill: none; stroke: var(--side); stroke-linecap: round; stroke-linejoin: round; }
  .edge { fill: none; stroke: var(--kc-edge); stroke-width: 1px; vector-effect: non-scaling-stroke; }
`;

/** The tracks, pads, vias and edges of the board, without its zones. */
@Component({
  selector: 'g[appBoardCopper]',
  template: `
    @let board = drawing();
    <svg:g class="copper" [class.dim]="dim()" [attr.data-side]="focus()">
      @for (track of board.tracks; track $index) {
        <svg:path class="line" [class]="track.side" [attr.d]="track.d" [attr.stroke-width]="track.width" />
      }
      @for (pad of board.pads; track $index) {
        <svg:path class="area" [class]="pad.side" [attr.d]="pad.d" />
      }
      @for (via of board.vias; track $index) {
        <svg:path class="line via" [attr.d]="via.d" [attr.stroke-width]="via.width" />
      }
    </svg:g>
    @for (hole of board.holes; track $index) {
      <svg:path class="line hole" [attr.d]="hole.d" [attr.stroke-width]="hole.width" />
    }
    <svg:path class="edge" [attr.d]="board.outline" />
  `,
  styles: [BOARD_STYLES, `
    .area { fill: var(--side); fill-rule: evenodd; }
    .copper { opacity: 0.75; }
    .copper.dim { opacity: 0.4; }
    .copper[data-side] { opacity: 0.8; }
    .copper[data-side='front'] :is(.back, .inner), .copper[data-side='back'] :is(.front, .inner), .copper[data-side='inner'] :is(.front, .back) { opacity: 0.35; }
    .via { stroke: #8d99a6; }
    .hole { stroke: var(--kc-bg); }
  `],
})
export class BoardCopper {
  readonly drawing = input.required<BoardDrawing>({ alias: 'appBoardCopper' });
  readonly dim = input(false);
  /** The side to see best, with the others faint. */
  readonly focus = input<Side | null>(null);
}
