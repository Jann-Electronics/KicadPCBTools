import { Component, computed, effect, signal, untracked } from '@angular/core';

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
import { describeVias, ViaGroup, ViaResult, ViaSession } from '../../shared/via-session';
import { ZoneList } from '../../shared/zone-list';

type Side = 'left' | 'right' | 'both';

interface Options {
  pitch: number;
  offset: number;
  side: Side;
  crossZones: string[];
  tracks: string[];
}

interface Result extends ViaResult {
  tracks: string[];
}

@Component({
  selector: 'app-route-shielding',
  imports: [FrequencyHint, NumberField, Segmented, Split, ToolPage, ViaActions, ViaAdvanced, ViaGroups, ViaOptions, ViaPreview, ZoneList],
  templateUrl: './route-shielding.html',
  styles: `
    .route { display: grid; justify-items: start; gap: 6px; margin-bottom: 22px; }
    .loose { margin-top: 22px; }
    .warn { color: var(--warn); }
  `,
})
export class RouteShielding {
  protected readonly sides: Option<Side>[] = [
    { value: 'left', label: 'Left' },
    { value: 'right', label: 'Right' },
    { value: 'both', label: 'Both' },
  ];
  protected readonly pitch = signal(1.27);
  protected readonly offset = signal(0.5);
  protected readonly side = signal<Side>('both');
  protected readonly crossZones = signal<string[]>([]);
  /** The tracks of the group being edited. Empty: the ones selected in KiCad. */
  protected readonly tracks = signal<string[]>([]);
  /** Those of them that the route got since it was shielded. */
  protected readonly added = signal<string[]>([]);
  protected readonly session: ViaSession<Options> = new ViaSession('route-shielding', {
    read: () => ({
      pitch: this.pitch(), offset: this.offset(), side: this.side(), crossZones: this.crossZones(),
      tracks: this.tracks(),
    }),
    write: ({ pitch, offset, side, crossZones, tracks }) => {
      this.pitch.set(pitch);
      this.offset.set(offset);
      this.side.set(side);
      this.crossZones.set(crossZones);
      this.tracks.set(tracks);
    },
    netChanged: () => this.crossZones.set([]),
    valid: () => [this.pitch(), this.offset()].every(Number.isFinite) && !this.pitchError() && !this.offsetError(),
  });

  protected readonly pitchError = computed(() => this.session.pitchError(this.pitch()));
  protected readonly offsetError = computed(() => {
    const minimum = this.session.plan().minGap ?? 0;
    return this.offset() < minimum - 1e-9 ? `Use at least ${+minimum.toFixed(3)} mm, the clearance of the board.` : '';
  });
  protected readonly hint = computed(() => {
    if (!this.session.net()) return 'Choose the net of the vias, usually the ground net.';
    return !this.tracks().length && this.session.selection()?.length === 0 ? 'Select the tracks to shield in KiCad.' : '';
  });
  protected readonly blocking = computed(() => this.session.blocking(this.crossZones()));
  protected readonly notice = computed(() => (this.blocking().length ? 'Zones of other nets block some vias.' : ''));

  constructor() {
    effect(() => {
      const group = this.session.editing();
      this.added.set([]);
      if (group) void untracked(() => this.addNew(group));
      else this.tracks.set([]);
    });
  }

  private async addNew({ id }: ViaGroup): Promise<void> {
    const found = await this.session.bridge.call<string[]>(this.session.toolId, 'added_tracks', { group_id: id }).catch(() => []);
    if (!found?.length || this.session.editing()?.id !== id || !this.tracks().length) return;
    this.added.set(found);
    this.tracks.update((tracks) => [...tracks, ...found]);
  }

  protected leaveOut(): void {
    this.tracks.update((tracks) => tracks.filter((id) => !this.added().includes(id)));
    this.added.set([]);
  }

  protected useSelected(): void {
    this.tracks.set([]);
    this.added.set([]);
  }

  protected place(): void {
    void this.session.place<Result>((result) =>
      describeVias(result, `${result.placed} vias placed, ${result.skipped} skipped`, [
        `Tracks shielded: ${result.tracks.length}.`,
      ]),
    );
  }
}
