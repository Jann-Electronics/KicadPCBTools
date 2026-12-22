import { Component, computed, effect, signal } from '@angular/core';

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
  imports: [NumberField, Segmented, Split, ToolPage, ViaActions, ViaAdvanced, ViaGroups, ViaOptions, ViaPreview, ZoneList],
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
    clearance: 'extraClearance',
    netChanged: () => this.crossZones.set([]),
    valid: () => [this.pitch(), this.offset()].every(Number.isFinite) && !this.pitchError() && !this.offsetError(),
  });

  protected readonly pitchError = computed(() => {
    const minimum = this.session.copper() + (this.session.plan().clearance ?? 0);
    return this.pitch() < minimum - 1e-9 ? `Use at least ${+minimum.toFixed(3)} mm: the via plus the clearance of the board.` : '';
  });
  protected readonly offsetError = computed(() => {
    const minimum = this.session.plan().minGap ?? 0;
    return this.offset() < minimum - 1e-9 ? `Use at least ${+minimum.toFixed(3)} mm, the clearance of the board.` : '';
  });
  protected readonly hint = computed(() => {
    if (!this.session.net()) return 'Choose the net of the vias, usually the ground net.';
    return !this.tracks().length && this.session.selection()?.length === 0 ? 'Select the tracks to shield in KiCad.' : '';
  });
  /** Zones of other nets that keep vias out. */
  protected readonly blocking = computed(() =>
    (this.session.plan().inTheWay ?? []).filter((z) => z.vias && !this.crossZones().includes(z.id)).map((z) => z.id),
  );
  protected readonly notice = computed(() => (this.blocking().length ? 'Zones of other nets block some vias.' : ''));

  constructor() {
    effect(() => {
      if (!this.session.editing()) this.tracks.set([]);
    });
  }

  protected place(): void {
    void this.session.place<Result>((result) =>
      describeVias(result, `${result.placed} vias placed, ${result.skipped} skipped`, [
        `Tracks shielded: ${result.tracks.length}.`,
      ]),
    );
  }
}
