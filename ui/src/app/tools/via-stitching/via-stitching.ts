import { Component, computed, signal } from '@angular/core';

import { NumberField } from '../../shared/number-field';
import { Option, Segmented } from '../../shared/segmented';
import { Split } from '../../shared/split';
import { ToolPage } from '../../shared/tool-page';
import { ViaActions } from '../../shared/via-actions';
import { ViaAdvanced } from '../../shared/via-advanced';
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
}

@Component({
  selector: 'app-via-stitching',
  imports: [NumberField, Segmented, Split, ToolPage, ViaActions, ViaAdvanced, ViaGroups, ViaOptions, ViaPreview, ZoneList],
  templateUrl: './via-stitching.html',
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

  /** Advanced options that are not the usual ones. */
  protected readonly changes = computed(
    () =>
      [
        this.skipZones().length, this.crossZones().length, this.singleZones().length, this.pattern() !== 'rectangular',
      ].filter(Boolean).length,
  );
  /** What the simple view has to say about the zones. */
  protected readonly notice = computed(() => {
    const { targets = [], inTheWay = [] } = this.session.plan();
    const empty = targets.filter((zone) => zone.problem && !zone.done).length;
    if (empty) return empty === 1 ? '1 zone gets no vias.' : `${empty} zones get no vias.`;
    const blocked = inTheWay.some((zone) => zone.vias && !this.crossZones().includes(zone.id));
    return blocked ? 'Zones of other nets block some vias.' : '';
  });

  protected toggleZone(id: string): void {
    this.session.job.dismiss();
    this.skipZones.update((ids) => toggled(ids, id));
  }

  protected place(): void {
    void this.session.place<Result>((result) => {
      const notes = [`Zones of ${this.session.net()} processed: ${result.zones_processed}.`];
      if (result.zones_unfilled)
        notes.push(`Zones with no fill, which got no vias: ${result.zones_unfilled}. Press B in KiCad to fill them first.`);
      return describeVias(result, `${result.placed} vias placed, ${result.skipped} skipped`, notes);
    });
  }
}
