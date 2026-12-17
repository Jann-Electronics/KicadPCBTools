import { Component, input, output } from '@angular/core';

const KEY_STEP = 16;

/** Edge that is dragged to change a width. It also responds to the arrow keys. */
@Component({
  selector: 'app-resizer',
  template: '',
  host: {
    role: 'separator',
    tabindex: '0',
    'aria-orientation': 'vertical',
    '[attr.aria-label]': 'label()',
    '[attr.aria-valuenow]': 'value()',
    '[attr.aria-valuemin]': 'min()',
    '[attr.aria-valuemax]': 'max()',
    '(pointerdown)': 'start($event)',
    '(pointermove)': 'move($event)',
    '(lostpointercapture)': 'end()',
    '(keydown)': 'key($event)',
    '(dblclick)': 'fit.emit()',
  },
  styles: `
    :host {
      position: absolute;
      inset-block: 0;
      z-index: 2;
      width: 9px;
      cursor: col-resize;
      touch-action: none;
    }
    :host::after { content: ''; position: absolute; inset-block: 0; width: 1px; background: var(--line); }
    :host:is(:hover, :active, :focus-visible)::after { width: 3px; background: var(--accent); }
    :host:focus-visible { outline: 0; }
  `,
})
export class Resizer {
  readonly label = input.required<string>();
  readonly value = input.required<number>();
  readonly min = input.required<number>();
  readonly max = input.required<number>();

  readonly valueChange = output<number>();
  /** Double click: go back to the width that fits the content. */
  readonly fit = output<void>();
  /** On release, not on every move. */
  readonly settled = output<void>();

  private drag: { x: number; value: number; moved: boolean } | null = null;

  protected start(event: PointerEvent): void {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget as HTMLElement;
    handle.focus({ preventScroll: true });
    handle.setPointerCapture(event.pointerId);
    this.drag = { x: event.clientX, value: this.value(), moved: false };
  }

  protected move(event: PointerEvent): void {
    if (!this.drag || (event.clientX === this.drag.x && !this.drag.moved)) return;
    this.drag.moved = true;
    this.change(this.drag.value + event.clientX - this.drag.x);
  }

  protected end(): void {
    if (this.drag?.moved) this.settled.emit();
    this.drag = null;
  }

  protected key(event: KeyboardEvent): void {
    const step = { ArrowLeft: -KEY_STEP, ArrowRight: KEY_STEP }[event.key];
    if (!step) return;
    event.preventDefault();
    this.change(this.value() + step);
    this.settled.emit();
  }

  private change(value: number): void {
    this.valueChange.emit(Math.round(Math.min(this.max(), Math.max(this.min(), value))));
  }
}
