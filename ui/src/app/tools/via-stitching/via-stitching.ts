import { Component, computed, signal } from '@angular/core';

import { NumberField } from '../../shared/number-field';
import { Option, Segmented } from '../../shared/segmented';
import { Split } from '../../shared/split';
import { ToolPage } from '../../shared/tool-page';
import { ViaActions } from '../../shared/via-actions';
import { ViaGroups } from '../../shared/via-groups';
import { ViaOptions } from '../../shared/via-options';
import { ViaPreview } from '../../shared/via-preview';
import { describeVias, ViaResult, ViaSession } from '../../shared/via-session';

type Pattern = 'rectangular' | 'concentric';

interface Options {
  grid: number;
  pattern: Pattern;
}

interface Result extends ViaResult {
  skipped_single_layer: number;
  zones_processed: number;
  zones_unfilled: number;
  used_selection: boolean;
}

@Component({
  selector: 'app-via-stitching',
  imports: [NumberField, Segmented, Split, ToolPage, ViaActions, ViaGroups, ViaOptions, ViaPreview],
  templateUrl: './via-stitching.html',
})
export class ViaStitching {
  protected readonly patterns: Option<Pattern>[] = [
    { value: 'rectangular', label: 'Rectangular' },
    { value: 'concentric', label: 'Concentric' },
  ];
  protected readonly grid = signal(2.54);
  protected readonly pattern = signal<Pattern>('rectangular');
  protected readonly session: ViaSession<Options> = new ViaSession('via-stitching', {
    read: () => ({ grid: this.grid(), pattern: this.pattern() }),
    write: ({ grid, pattern }) => {
      this.grid.set(grid);
      this.pattern.set(pattern);
    },
    valid: () => Number.isFinite(this.grid()) && !this.gridError(),
  });

  protected readonly gridError = computed(() =>
    this.grid() < this.session.copper() ? 'The grid cannot be smaller than the via copper.' : '',
  );

  protected place(): void {
    void this.session.place<Result>((result) => {
      const scope = result.used_selection ? 'selected in KiCad' : `all those of ${this.session.net()}`;
      const notes = [`Zones processed: ${result.zones_processed}, ${scope}.`];
      if (result.zones_unfilled)
        notes.push(`Zones with no fill, which got no vias: ${result.zones_unfilled}. Press B in KiCad to fill them first.`);
      if (result.skipped_single_layer && result.placed)
        notes.push(`Skipped because the net has copper on only one layer there: ${result.skipped_single_layer}.`);
      const noneFit = result.skipped_single_layer
        ? 'The net has copper on only one layer at these positions. A stitching via needs a zone of the net on at least two layers.'
        : '';
      return describeVias(result, `${result.placed} vias placed, ${result.skipped} skipped`, notes, noneFit);
    });
  }
}
