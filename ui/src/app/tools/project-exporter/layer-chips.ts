import { Component, computed, input, model } from '@angular/core';

import { Layer, layerColor } from './outputs';

/** Chooses board layers. The ones the board does not have are kept without being shown. */
@Component({
  selector: 'app-layer-chips',
  template: `
    <div role="group" [attr.aria-label]="label()">
      @for (layer of chips(); track layer.name) {
        <label [class.on]="layer.on">
          <input type="checkbox" [checked]="layer.on" (change)="toggle(layer.name, $any($event.target).checked)" />
          <span [style.background]="layer.color"></span>
          {{ layer.label }}
        </label>
      }
    </div>
  `,
  styles: `
    div { display: flex; flex-wrap: wrap; gap: 6px; }
    label {
      position: relative;
      display: flex;
      align-items: center;
      gap: 6px;
      min-height: 28px;
      padding: 0 10px 0 8px;
      border: 1px solid var(--line);
      border-radius: var(--radius);
      color: var(--muted);
      font-size: 13px;
      cursor: pointer;
      user-select: none;
    }
    label:hover { border-color: var(--line-strong); color: var(--text); }
    label.on { border-color: var(--accent); background: var(--accent-soft); color: var(--text); font-weight: 560; }
    label:has(:focus-visible) { outline: 2px solid var(--accent); outline-offset: 2px; }
    input { position: absolute; inset: 0; margin: 0; opacity: 0; cursor: pointer; }
    span { width: 10px; height: 10px; border-radius: 2px; box-shadow: 0 0 0 1px rgb(0 0 0 / 25%); opacity: 0.45; }
    .on span { opacity: 1; }
  `,
})
export class LayerChips {
  readonly label = input.required<string>();
  readonly layers = input.required<Layer[]>();
  readonly value = model.required<string[]>();

  protected readonly chips = computed(() =>
    this.layers().map((layer) => ({ ...layer, color: layerColor(layer.name), on: this.value().includes(layer.name) })),
  );

  protected toggle(name: string, on: boolean): void {
    this.value.update((value) => (on ? [...value, name] : value.filter((other) => other !== name)));
  }
}
