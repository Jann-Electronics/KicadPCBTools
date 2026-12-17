import { Component, computed, input, output, signal } from '@angular/core';

import { Glyph } from '../../shared/glyph';

export interface Field {
  name: string;
  show: boolean;
  rename: string;
}

export interface FieldChange {
  row: number;
  show: boolean;
  rename: string;
}

/** Chooses the board fields that go to the BOM and the name of each column. */
@Component({
  selector: 'app-bom-columns',
  imports: [Glyph],
  templateUrl: './bom-columns.html',
  styleUrl: './bom-columns.css',
})
export class BomColumns {
  readonly fields = input.required<Field[]>();
  readonly fieldChange = output<FieldChange>();

  protected readonly query = signal('');
  protected readonly matches = computed(() => {
    const query = this.query().trim().toLowerCase();
    return this.fields().filter((field) => field.name.toLowerCase().includes(query));
  });
  protected readonly columns = computed(() => this.fields().filter((field) => field.show));
  protected readonly removeGlyph = 'M7 7l10 10M17 7L7 17';

  protected change(field: Field, change: Partial<Field>): void {
    const { show, rename } = { ...field, ...change };
    this.fieldChange.emit({ row: this.fields().indexOf(field), show, rename });
  }

  protected remove(field: Field, row: HTMLElement): void {
    // The row is going to disappear: focus moves to a neighbour so it is not lost.
    (row.nextElementSibling ?? row.previousElementSibling)?.querySelector('button')?.focus();
    this.change(field, { show: false });
  }
}
