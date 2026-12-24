import { Component, computed, effect, signal, untracked } from '@angular/core';

import { BoardPicker } from '../../core/board-picker';
import { distanceToPath, Point, toPath, touchesBox } from '../../core/geometry';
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
type Unit = 'segment' | 'route';

/** How far from a track a click still finds it, as a part of the width of the view. */
const PICK_SHARE = 0.008;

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
    .picking { margin-bottom: 22px; }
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
  protected readonly units: Option<Unit>[] = [
    { value: 'segment', label: 'Segments' },
    { value: 'route', label: 'Whole routes' },
  ];
  protected readonly unit = signal<Unit>('segment');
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
    return !this.tracks().length && this.session.selection()?.length === 0 ? 'Select the tracks to shield, in KiCad or in the preview.' : '';
  });
  protected readonly blocking = computed(() => this.session.blocking(this.crossZones()));
  protected readonly notice = computed(() => (this.blocking().length ? 'Zones of other nets block some vias.' : ''));

  /** What the vias follow: the tracks of the group, or the selected ones. */
  private readonly followed = computed(() => new Set(this.tracks().length ? this.tracks() : this.session.selection()));
  private readonly pickables = computed(() => {
    const picks = this.session.board()?.picks ?? [];
    const routes = new Map<number, string[]>();
    for (const { id, route } of picks) {
      if (!routes.has(route)) routes.set(route, []);
      routes.get(route)!.push(id);
    }
    return picks.map((pick) => ({ ...pick, ids: this.unit() === 'route' ? routes.get(pick.route)! : [pick.id] }));
  });
  protected readonly picked = computed(() => {
    const followed = this.followed();
    return this.pickables().filter(({ id }) => followed.has(id)).map(({ points }) => toPath(points)).join('');
  });
  protected readonly picker = new BoardPicker(
    this.session.zoom,
    { selectedIds: this.followed, select: (ids) => this.follow(ids) },
    {
      at: (point) => this.trackAt(point),
      inside: (box) => this.pickables().filter(({ points }) => touchesBox(points, box)),
    },
  );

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

  private trackAt(point: Point) {
    let nearest: ReturnType<typeof this.pickables>[number] | undefined;
    let best = this.session.zoom.view().width * PICK_SHARE;
    for (const track of this.pickables()) {
      const away = distanceToPath(point, track.points) - track.width / 2;
      if (away < best) [nearest, best] = [track, away];
    }
    return nearest;
  }

  /** A group being edited leaves its tracks for these, but a click on an empty place does not take them away. */
  private follow(ids: readonly string[]): void {
    if (!ids.length && this.tracks().length) return;
    if (this.session.select(ids)) this.useSelected();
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
