import { Component, computed, input, output } from '@angular/core';

import { Segmented } from '../../shared/segmented';
import { LayerChips } from './layer-chips';
import { Field, FIELDS } from './option-fields';
import { Layer, Options, Output, Page } from './outputs';
import { PageList } from './page-list';

/** The options of a KiCad output, drawn from FIELDS. */
@Component({
  selector: 'app-output-options',
  imports: [LayerChips, PageList, Segmented],
  templateUrl: './output-options.html',
  styles: `
    :host { display: block; }
    .folder { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 8px; }
    .several { display: flex; flex-wrap: wrap; gap: 8px 18px; }
    .row.wide { grid-template-columns: 92px minmax(0, 1fr); }
    .row .hint { grid-column: 2; }
    app-segmented { justify-self: start; max-width: 100%; overflow-x: auto; }
  `,
})
export class OutputOptions {
  readonly target = input.required<Output>();
  readonly layers = input.required<Layer[]>();
  readonly optionsChange = output<Options>();
  /** Asks to choose a file for that option. */
  readonly pick = output<{ name: string; kind: 'sheet' | 'image' }>();

  protected readonly sections = computed(() => {
    const { kind, options } = this.target();
    return (FIELDS[kind] ?? []).map((section) => ({
      ...section,
      fields: section.fields.filter((field) => !field.when || field.when(options)),
    }));
  });

  protected text(field: Field): string {
    return this.target().options[field.name] as string;
  }

  protected list(field: Field): string[] {
    return this.target().options[field.name] as string[];
  }

  protected pages(field: Field): Page[] {
    return this.target().options[field.name] as Page[];
  }

  protected set(field: Field, value: Options[string]): void {
    this.optionsChange.emit({ ...this.target().options, [field.name]: value });
  }

  protected toggle(field: Field, value: string, on: boolean): void {
    const list = this.list(field);
    this.set(field, on ? [...list, value] : list.filter((other) => other !== value));
  }
}
