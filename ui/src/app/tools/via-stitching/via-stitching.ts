import { Component, computed, signal } from '@angular/core';

import { FrequencyHint } from '../../shared/frequency-hint';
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
type Fill = 'area' | 'edge';

interface Options {
  fill: Fill;
  edgeGap: number;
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
  imports: [FrequencyHint, NumberField, Segmented, Split, ToolPage, ViaActions, ViaAdvanced, ViaGroups, ViaOptions, ViaPreview, ZoneList],
  templateUrl: './via-stitching.html',
})
export class ViaStitching {
  protected readonly patterns: Option<Pattern>[] = [
    { value: 'rectangular', label: 'Rectangular' },
    { value: 'concentric', label: 'Concentric' },
  ];
  protected readonly fills: Option<Fill>[] = [
    { value: 'area', label: 'Area' },
    { value: 'edge', label: 'Edge' },
  ];
  protected readonly fill = signal<Fill>('area');
  protected readonly edgeGap = signal(0.5);
  protected readonly grid = signal(2.54);
  protected readonly pattern = signal<Pattern>('rectangular');
  protected readonly skipZones = signal<string[]>([]);
  protected readonly crossZones = signal<string[]>([]);
  protected readonly singleZones = signal<string[]>([]);
  protected readonly session: ViaSession<Options> = new ViaSession('via-stitching', {
    read: () => ({
      fill: this.fill(), edgeGap: this.edgeGap(), grid: this.grid(), pattern: this.pattern(), skipZones: this.skipZones(), crossZones: this.crossZones(),
      singleZones: this.singleZones(),
    }),
    write: ({ fill, edgeGap, grid, pattern, skipZones, crossZones, singleZones }) => {
      this.fill.set(fill);
      this.edgeGap.set(edgeGap);
      this.grid.set(grid);
      this.pattern.set(pattern);
      this.skipZones.set(skipZones);
      this.crossZones.set(crossZones);
      this.singleZones.set(singleZones);
    },
    netChanged: () => {
      for (const zones of [this.skipZones, this.crossZones, this.singleZones]) zones.set([]);
    },
    valid: () => [this.grid(), this.edgeGap()].every(Number.isFinite) && !this.gridError() && !this.edgeGapError(),
  });

  protected readonly gridError = computed(() => {
    if (this.fill() === 'edge') return this.session.pitchError(this.grid());
    return this.grid() < this.session.copper() ? 'The grid cannot be smaller than the via copper.' : '';
  });
  protected readonly edgeGapError = computed(() => {
    const minimum = this.session.plan().minEdge ?? 0;
    return this.fill() === 'edge' && this.edgeGap() < minimum - 1e-9 ? `Use at least ${minimum} mm, as the board asks.` : '';
  });

  /** Advanced options that are not the usual ones. */
  protected readonly changes = computed(
    () =>
      [
        this.skipZones().length, this.crossZones().length, this.singleZones().length, this.fill() === 'area' && this.pattern() !== 'rectangular',
      ].filter(Boolean).length,
  );
  protected readonly blocking = computed(() => this.session.blocking(this.crossZones()));
  /** What the simple view has to say about the zones. */
  protected readonly notice = computed(() => {
    const { targets = [] } = this.session.plan();
    const empty = targets.filter((zone) => zone.problem && !zone.done).length;
    if (empty) return empty === 1 ? '1 zone gets no vias.' : `${empty} zones get no vias.`;
    return this.blocking().length ? 'Zones of other nets block some vias.' : '';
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
