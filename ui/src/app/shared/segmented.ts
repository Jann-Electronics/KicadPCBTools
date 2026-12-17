import { Component, input, model } from '@angular/core';

export interface Option<T> {
  value: T;
  label: string;
}

let nextId = 0;

@Component({
  selector: 'app-segmented',
  template: `
    <div class="track" role="radiogroup" [attr.aria-label]="label()">
      @for (option of options(); track option.value) {
        <label [class.on]="option.value === value()">
          <input
            type="radio"
            [name]="name"
            [checked]="option.value === value()"
            (change)="value.set(option.value)"
          />
          {{ option.label }}
        </label>
      }
    </div>
  `,
  styles: `
    .track {
      display: flex;
      padding: 2px;
      border: 1px solid var(--line-strong);
      border-radius: var(--radius);
      background: var(--field);
    }
    label {
      position: relative;
      flex: 1;
      padding: 4px 12px;
      border-radius: 4px;
      text-align: center;
      white-space: nowrap;
      cursor: pointer;
    }
    label:hover { background: var(--accent-soft); }
    label.on { background: var(--accent); color: var(--on-accent); font-weight: 560; }
    label:has(:focus-visible) { outline: 2px solid var(--accent); outline-offset: 3px; }
    input { position: absolute; inset: 0; margin: 0; opacity: 0; cursor: pointer; }
  `,
})
export class Segmented<T> {
  readonly label = input.required<string>();
  readonly options = input.required<Option<T>[]>();
  readonly value = model.required<T>();

  protected readonly name = `segmented-${nextId++}`;
}
