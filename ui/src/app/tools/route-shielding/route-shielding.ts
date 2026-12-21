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

type Side = 'left' | 'right' | 'both';

interface Options {
  pitch: number;
  offset: number;
  side: Side;
  cross: boolean;
}

interface Result extends ViaResult {
  tracks_processed: number;
  skipped_inner_zones: number;
}

@Component({
  selector: 'app-route-shielding',
  imports: [NumberField, Segmented, Split, ToolPage, ViaActions, ViaGroups, ViaOptions, ViaPreview],
  templateUrl: './route-shielding.html',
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
  protected readonly cross = signal(false);
  protected readonly session: ViaSession<Options> = new ViaSession('route-shielding', {
    read: () => ({ pitch: this.pitch(), offset: this.offset(), side: this.side(), cross: this.cross() }),
    write: ({ pitch, offset, side, cross }) => {
      this.pitch.set(pitch);
      this.offset.set(offset);
      this.side.set(side);
      this.cross.set(cross);
    },
    valid: () => [this.pitch(), this.offset()].every(Number.isFinite) && !this.pitchError() && !this.offsetError(),
  });

  protected readonly pitchError = computed(() => {
    const minimum = this.session.copper() + this.session.clearance();
    return this.pitch() < minimum ? `Use at least ${+minimum.toFixed(3)} mm: via copper plus clearance.` : '';
  });
  protected readonly offsetError = computed(() =>
    this.offset() < this.session.clearance() ? `Use at least the clearance, ${this.session.clearance()} mm.` : '',
  );
  protected readonly hint = computed(() => {
    if (!this.session.net()) return 'Choose the net of the vias, usually the ground net.';
    return this.session.selection()?.length === 0 ? 'Select the tracks to shield in KiCad.' : '';
  });

  protected place(): void {
    void this.session.place<Result>((result) =>
      describeVias(
        result,
        `${result.placed} vias placed, ${result.skipped} skipped`,
        [
          `Tracks processed: ${result.tracks_processed}.`,
          ...(result.skipped_inner_zones && result.placed
            ? [`Skipped because of inner planes of other nets: ${result.skipped_inner_zones}.`]
            : []),
        ],
        'Every position collides with something. Change the values and try again.',
      ),
    );
  }
}
