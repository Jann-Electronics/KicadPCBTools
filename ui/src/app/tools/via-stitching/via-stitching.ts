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
import { toggled, ZoneList } from '../../shared/zone-list';

type Pattern = 'rectangular' | 'concentric';

interface Options {
  grid: number;
  pattern: Pattern;
  skipZones: string[];
  crossZones: string[];
  singleZones: string[];
}

interface Result extends ViaResult {
  zones_processed: number;
  zones_unfilled: number;
  settings_error: string;
}

@Component({
  selector: 'app-via-stitching',
  imports: [NumberField, Segmented, Split, ToolPage, ViaActions, ViaGroups, ViaOptions, ViaPreview, ZoneList],
  templateUrl: './via-stitching.html',
  styles: `
    .skips { margin-top: 22px; }
    .skips summary { cursor: pointer; font-weight: 640; }
    .skips ul { display: grid; gap: 6px; margin: 8px 0 0; padding: 0; list-style: none; font-size: 13px; }
    .skips li { display: grid; grid-template-columns: 4ch 1fr; gap: 8px; }
    .skips span { color: var(--muted); }
  `,
})
export class ViaStitching {
  protected readonly patterns: Option<Pattern>[] = [
    { value: 'rectangular', label: 'Rectangular' },
    { value: 'concentric', label: 'Concentric' },
  ];
  protected readonly grid = signal(2.54);
  protected readonly pattern = signal<Pattern>('rectangular');
  protected readonly skipZones = signal<string[]>([]);
  protected readonly crossZones = signal<string[]>([]);
  protected readonly singleZones = signal<string[]>([]);
  protected readonly session: ViaSession<Options> = new ViaSession('via-stitching', {
    read: () => ({
      grid: this.grid(), pattern: this.pattern(), skipZones: this.skipZones(), crossZones: this.crossZones(),
      singleZones: this.singleZones(),
    }),
    write: ({ grid, pattern, skipZones, crossZones, singleZones }) => {
      this.grid.set(grid);
      this.pattern.set(pattern);
      this.skipZones.set(skipZones);
      this.crossZones.set(crossZones);
      this.singleZones.set(singleZones);
    },
    netChanged: () => {
      for (const zones of [this.skipZones, this.crossZones, this.singleZones]) zones.set([]);
    },
    valid: () => Number.isFinite(this.grid()) && !this.gridError(),
  });

  protected readonly gridError = computed(() =>
    this.grid() < this.session.copper() ? 'The grid cannot be smaller than the via copper.' : '',
  );

  protected toggleZone(id: string): void {
    this.session.job.dismiss();
    this.skipZones.update((ids) => toggled(ids, id));
  }

  protected place(): void {
    void this.session.place<Result>((result) => {
      const notes = [`Zones of ${this.session.net()} processed: ${result.zones_processed}.`];
      if (result.zones_unfilled)
        notes.push(`Zones with no fill, which got no vias: ${result.zones_unfilled}. Press B in KiCad to fill them first.`);
      if (result.settings_error)
        notes.push(`The values of the group were not saved, so editing it will not bring them all back: ${result.settings_error}`);
      return describeVias(result, `${result.placed} vias placed, ${result.skipped} skipped`, notes, '');
    });
  }
}
