import { Component, computed, effect, input, model, output, signal } from '@angular/core';

import { Point } from '../../core/geometry';
import { toDrawing, ZoomView } from '../../core/zoom-view';
import { elementSize } from '../../shared/element-size';
import { ZoomControls } from '../../shared/zoom-controls';
import { frame, pick, Target, turnPoint } from './anchor';
import { State } from './board-state';
import { Side } from './turn';

const LAYERS = ['inner', 'back', 'front'];
const REACH_PX = 14;
const CLICK_PX = 3;

/** The board as it will end up, with its sides and the turning point. */
@Component({
  selector: 'app-board-view',
  imports: [ZoomControls],
  templateUrl: './board-view.html',
  styleUrl: './board-view.css',
  host: { '[class.picking]': 'picking()', '(document:keydown.escape)': 'picking.set(false)' },
})
export class BoardView {
  readonly board = input.required<State>();
  readonly zoom = input.required<ZoomView>();
  readonly delta = input.required<number>();
  readonly side = input.required<Side | null>();
  readonly targets = input.required<Target[]>();
  /** null if the board goes back to home: that turn does not use the chosen point. */
  readonly anchor = input.required<Target | null>();
  readonly picking = model.required<boolean>();
  readonly sideChosen = output<Side>();
  readonly anchorChosen = output<Target>();

  private readonly size = elementSize();
  private readonly hover = signal<Target | null>(null);
  /** Where the marker was pressed, while it is not known if it is a click or a drag. */
  private pressed: Point | null = null;

  protected readonly scale = computed(() => {
    const { width, height } = this.size();
    const view = this.zoom().view();
    return width && height ? Math.max(view.width / width, view.height / height) : 0.1;
  });
  /** The ones behind first. */
  protected readonly tracks = computed(() =>
    [...this.board().tracks].sort((a, b) => LAYERS.indexOf(a.side) - LAYERS.indexOf(b.side)),
  );
  private readonly middle = computed(() => {
    const { center, homePivot } = this.board();
    return turnPoint(center, this.anchor()?.point ?? homePivot ?? center, this.delta());
  });
  /** While the point is being chosen, the board is shown where it is: that is where the point will not move. */
  protected readonly turned = computed(() => !this.picking() && this.delta() !== 0);
  protected readonly transform = computed(() => {
    if (!this.turned()) return 'translate(0px, 0px) rotate(0deg)';
    // The center of the turn back to home can be kilometers away: it is drawn as a turn in place plus a move.
    const { center } = this.board();
    const [x, y] = this.anchor() ? [0, 0] : [this.middle()[0] - center[0], this.middle()[1] - center[1]];
    return `translate(${x}px, ${y}px) rotate(${-this.delta()}deg)`;
  });
  protected readonly origin = computed(() => {
    const [x, y] = this.anchor()?.point ?? this.board().center;
    return `${x}px ${y}px`;
  });
  protected readonly marker = computed(() => (this.picking() ? this.hover() : this.anchor()));

  constructor() {
    effect(() => {
      if (this.picking()) return;
      const { center, radius } = this.board();
      this.zoom().show(frame([center, this.middle()], radius, this.anchor()?.point ?? null));
    });
    effect(() => {
      if (!this.picking()) this.hover.set(null);
    });
  }

  protected round(value: number): number {
    return +value.toFixed(2);
  }

  protected press(event: PointerEvent): void {
    if (this.picking()) this.aim(event);
    else this.zoom().startPan(event);
  }

  protected grab(event: PointerEvent): void {
    if (event.button || this.picking()) return;
    event.stopPropagation();
    (event.currentTarget as SVGElement).ownerSVGElement!.setPointerCapture(event.pointerId);
    this.pressed = [event.clientX, event.clientY];
    this.hover.set(this.anchor());
    this.picking.set(true);
  }

  protected move(event: PointerEvent): void {
    if (!this.picking()) return this.zoom().pan(event);
    if (this.pressed && Math.hypot(event.clientX - this.pressed[0], event.clientY - this.pressed[1]) <= CLICK_PX) return;
    this.pressed = null;
    this.aim(event);
  }

  protected release(): void {
    this.zoom().endPan();
    const target = this.hover();
    // A click on the marker picks it up, and the next one drops it.
    if (this.picking() && target && !this.pressed) {
      this.anchorChosen.emit(target);
      this.picking.set(false);
    }
    this.pressed = null;
  }

  private aim(event: PointerEvent): void {
    this.hover.set(pick(toDrawing(event), this.targets(), REACH_PX * this.scale()));
  }
}
