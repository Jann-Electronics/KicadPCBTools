import { Component, computed, input } from '@angular/core';

import { Option, Segmented } from '../../shared/segmented';
import { Split } from '../../shared/split';
import { BomColumns, FieldChange } from './bom-columns';
import { PreviewTable } from './preview-table';
import { File, PnpOptions, Tables } from './tables';

/** BOM or Pick and Place: options and file preview. */
@Component({
  selector: 'app-table-output',
  imports: [BomColumns, PreviewTable, Segmented, Split],
  templateUrl: './table-output.html',
  styles: `
    :host { display: grid; min-height: 0; }
    .group { margin-top: 22px; }
    app-bom-columns { margin-top: 22px; }
    .warn { color: var(--warn); }
    .none { padding: 14px 10px; }
  `,
})
export class TableOutput {
  readonly file = input.required<File>();
  readonly tables = input.required<Tables>();

  // The values are the positions in COORDINATE_UNITS and ROTATION_FORMATS in Python.
  protected readonly units: Option<number>[] = [
    { value: 0, label: 'mm' },
    { value: 1, label: 'in' },
  ];
  protected readonly rotations: Option<number>[] = [
    { value: 0, label: 'Degrees' },
    { value: 1, label: 'Radians' },
  ];

  protected readonly bom = computed(() => this.tables().bom());
  protected readonly pnp = computed(() => this.tables().pnp());
  protected readonly table = computed(() => (this.file() === 'bom' ? this.bom() : this.pnp()));
  protected readonly columnKeys = computed(() => {
    if (this.file() === 'pnp') return this.pnp().headers.map((_, i) => `pnp ${i}`);
    return ['bom', ...this.bom().fields.filter((field) => field.show).map((field) => `bom ${field.name}`)];
  });
  protected readonly emptyMessage = computed(() => {
    if (this.file() === 'pnp') return 'No components match the options.';
    return this.bom().fields.some((f) => f.show)
      ? 'No components for the BOM. DNP components and those marked Exclude from bill of materials are left out.'
      : 'Choose the columns of the BOM.';
  });

  protected setField(change: FieldChange): void {
    this.tables().change('set_field', change);
  }

  protected setGrouping(index: number): void {
    this.tables().change('set_grouping', { index });
  }

  protected setOption(name: keyof PnpOptions, value: boolean | number): void {
    this.tables().change('set_pnp_option', { name, value });
  }

  protected renameColumn(column: number, input: HTMLInputElement): void {
    this.tables().change('rename_column', { file: this.file(), column, rename: input.value.trim() }, () => {
      // Clearing the name brings back the original, which may be the one Angular already had set.
      input.value = this.table().headers[column];
    });
  }
}
