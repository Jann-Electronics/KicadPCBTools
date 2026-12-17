import { Component, computed, input, linkedSignal, model } from '@angular/core';

let nextId = 0;

function parse(text: string): number {
  const clean = text.trim().replace(',', '.');
  return clean === '' ? NaN : Number(clean);
}

/** Number field that accepts a comma or a period. With invalid text, the value is NaN. */
@Component({
  selector: 'app-number-field',
  template: `
    <div class="row">
      <label [for]="id">{{ label() }}</label>
      <span class="box" [class.invalid]="message()">
        <input
          class="num"
          inputmode="decimal"
          autocomplete="off"
          [id]="id"
          [value]="text()"
          [attr.aria-invalid]="!!message()"
          [attr.aria-describedby]="message() ? id + '-error' : null"
          (input)="type($event)"
          (keydown.arrowup)="nudge(1, $event)"
          (keydown.arrowdown)="nudge(-1, $event)"
        />
        <span class="unit" aria-hidden="true">{{ unit() }}</span>
      </span>
      @if (message(); as text) {
        <p class="error" [id]="id + '-error'">{{ text }}</p>
      }
    </div>
  `,
  styles: `
    .box {
      display: flex;
      align-items: center;
      min-height: 32px;
      border: 1px solid var(--line-strong);
      border-radius: var(--radius);
      background: var(--field);
    }
    .box:focus-within { outline: 2px solid var(--accent); outline-offset: 1px; }
    .box.invalid { border-color: var(--danger); }
    input {
      width: 100%;
      min-width: 0;
      padding: 0 4px 0 10px;
      border: 0;
      background: none;
      outline: none;
      text-align: right;
    }
    .unit { padding-right: 10px; color: var(--muted); font-size: 13px; }
    .error { grid-column: 1 / -1; }
  `,
})
export class NumberField {
  readonly label = input.required<string>();
  readonly unit = input('mm');
  readonly step = input(0.05);
  readonly error = input('');
  readonly min = input<number>();
  readonly max = input<number>();
  readonly value = model.required<number>();

  protected readonly id = `number-${nextId++}`;
  protected readonly text = linkedSignal<number, string>({
    source: this.value,
    computation: (value, previous) =>
      previous && Object.is(parse(previous.value), value) ? previous.value : String(+value.toFixed(4)),
  });
  protected readonly message = computed(() => {
    const [value, min, max] = [this.value(), this.min(), this.max()];
    if (Number.isNaN(value)) return 'Enter a number, for example 0.45.';
    if (min !== undefined && value < min) return `Use ${min} or more.`;
    if (max !== undefined && value > max) return `Use ${max} or less.`;
    return this.error();
  });

  protected type(event: Event): void {
    const text = (event.target as HTMLInputElement).value;
    this.text.set(text);
    this.value.set(parse(text));
  }

  protected nudge(direction: number, event: Event): void {
    event.preventDefault();
    if (Number.isNaN(this.value())) return;
    const next = +(this.value() + direction * this.step()).toFixed(4);
    this.value.set(Math.min(this.max() ?? Infinity, Math.max(this.min() ?? 0, next)));
  }
}
