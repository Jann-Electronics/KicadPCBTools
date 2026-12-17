import { Component, computed, input, output } from '@angular/core';

let nextId = 0;

/** Dimension that changes the drawing when typing ends, not on every key. A value that does not work goes back to the previous one. */
@Component({
  selector: 'app-typed-field',
  template: `
    <label [for]="id">{{ label() }}</label>
    <span class="box">
      <input
        class="num"
        inputmode="decimal"
        autocomplete="off"
        [id]="id"
        [value]="text()"
        (change)="commit($event)"
        (keydown.arrowup)="nudge(1, $event)"
        (keydown.arrowdown)="nudge(-1, $event)"
      />
      <span class="unit" aria-hidden="true">{{ unit() }}</span>
    </span>
  `,
  styles: `
    :host { display: grid; grid-template-columns: 1fr 104px; align-items: center; gap: 4px 8px; }
    :host(.short) { grid-template-columns: auto 1fr; }
    .box { display: flex; align-items: center; min-height: 30px; border: 1px solid var(--line-strong); border-radius: var(--radius); background: var(--field); }
    .box:focus-within { outline: 2px solid var(--accent); outline-offset: 1px; }
    input { width: 100%; min-width: 0; padding: 0 4px 0 6px; border: 0; background: none; outline: none; text-align: right; }
    .unit { padding-right: 8px; color: var(--muted); font-size: 13px; }
  `,
})
export class TypedField {
  readonly label = input.required<string>();
  readonly value = input.required<number>();
  readonly unit = input('mm');
  readonly step = input(0.1);
  readonly min = input(-1000);
  readonly max = input(1000);
  readonly typed = output<number>();

  protected readonly id = `typed-${nextId++}`;
  protected readonly text = computed(() => String(+this.value().toFixed(this.unit() === '°' ? 2 : 3)));

  protected commit(event: Event): void {
    const field = event.target as HTMLInputElement;
    const value = Number(field.value.trim().replace(',', '.') || NaN);
    if (value >= this.min() && value <= this.max()) this.typed.emit(value);
    // If the value stayed the same, Angular does not rewrite the field.
    setTimeout(() => (field.value = this.text()));
  }

  protected nudge(direction: number, event: Event): void {
    event.preventDefault();
    const next = +(this.value() + direction * this.step()).toFixed(3);
    this.typed.emit(Math.min(this.max(), Math.max(this.min(), next)));
  }
}
