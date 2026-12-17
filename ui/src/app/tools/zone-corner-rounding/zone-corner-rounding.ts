import { Component, computed, effect, inject, signal, untracked } from '@angular/core';

import { Bridge, messageOf } from '../../core/bridge';
import { Point, toPath } from '../../core/geometry';
import { Job, Outcome } from '../../core/job';
import { boardLoader } from '../../core/loader';
import { pollWhileVisible } from '../../core/poll';
import { ZoomView } from '../../core/zoom-view';
import { JobStatus } from '../../shared/job-status';
import { NumberField } from '../../shared/number-field';
import { ToolPage } from '../../shared/tool-page';
import { ZoomControls } from '../../shared/zoom-controls';

interface Corner {
  x: number;
  y: number;
  angle: number;
  enabled: boolean;
  radius: number;
  status: string;
}

/** A zone with its current shape. */
interface Version {
  id: string;
  shape: string;
}

interface Selection {
  zone: string;
  version: Version;
}

interface State {
  /** Empty if no zone is loaded. */
  zone: string;
  version: Version;
  corners: Corner[];
  outline: Point[];
  alreadyRounded: number;
  canRestore: boolean;
  maxError: number;
  overlapFit: number;
}

interface Result {
  corners_rounded: number;
  corners_skipped: number;
  corners_reduced: number;
  changed: boolean;
  points_before: number;
  points_after: number;
  not_recognizable: boolean;
}

interface Written {
  outcome: 'done' | 'confirm' | 'stopped';
  message: string;
  result: Result;
  state: State;
}

type WriteCommand = 'apply' | 'remove_rounding';

const ID = 'zone-corner-rounding';
const PREVIEW_DELAY_MS = 120;
const AFTER_EDIT =
  'Press B in KiCad to refill the zone, or Ctrl+Z to undo. Before dragging its points, press Esc and click the zone again.';

@Component({
  selector: 'app-zone-corner-rounding',
  imports: [JobStatus, NumberField, ToolPage, ZoomControls],
  templateUrl: './zone-corner-rounding.html',
  styleUrl: './zone-corner-rounding.css',
})
export class ZoneCornerRounding {
  private readonly bridge = inject(Bridge);
  protected readonly job = new Job(this.bridge);
  protected readonly zoom = new ZoomView();

  protected readonly zone = signal('');
  protected readonly corners = signal<Corner[]>([]);
  protected readonly alreadyRounded = signal(0);
  protected readonly canRestore = signal(false);
  protected readonly globalRadius = signal(1);
  protected readonly maxError = signal(5);
  protected readonly overlapFit = signal(100);
  protected readonly selected = signal(-1);
  protected readonly confirming = signal<{ message: string; command: WriteCommand } | null>(null);
  protected readonly previewError = signal('');
  private readonly outline = signal<Point[]>([]);
  private readonly version = signal<Version>({ id: '', shape: '' }, { equal: sameVersion });
  private readonly selection = signal<Selection | null>(null);
  /** The corners as they are in the zone, to know if there are radii not applied. */
  private readonly written = signal('');
  private lastTried: Version | null = null;
  /** Changes with each state received: a selection requested before is no longer useful to compare. */
  private revision = 0;

  protected readonly outlinePath = computed(() => toPath(this.outline(), true));
  protected readonly sharpPath = computed(() => toPath(this.corners().map(({ x, y }): Point => [x, y]), true));
  protected readonly dot = computed(() => this.zoom.view().width * 0.009);
  protected readonly enabledCount = computed(() => this.corners().filter((c) => c.enabled).length);
  protected readonly busy = computed(() => this.job.state().kind === 'running');
  protected readonly maxErrorError = computed(() => (this.maxError() < 1 ? 'Use at least 1 µm.' : ''));
  protected readonly overlapError = computed(() =>
    this.overlapFit() <= 0 || this.overlapFit() > 100 ? 'Use a value from 1 to 100.' : '',
  );
  protected readonly valid = computed(
    () =>
      Number.isFinite(this.maxError()) && Number.isFinite(this.overlapFit()) &&
      !this.maxErrorError() && !this.overlapError(),
  );
  private readonly edits = computed(
    () => ({
      corners: this.corners().map(({ enabled, radius }) => ({ enabled, radius })),
      maxError: this.maxError(),
      overlapFit: this.overlapFit(),
    }),
    // The corner state changes with each preview, and that is not an edit.
    { equal: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );

  private readonly unapplied = computed(() => !!this.zone() && JSON.stringify(this.edits().corners) !== this.written());
  /** What can be loaded when doing so would erase radii not applied. */
  protected readonly waiting = computed(() => {
    const selection = this.selection();
    if (!selection || !this.unapplied() || sameVersion(selection.version, this.version())) return null;
    return { zone: selection.zone, changed: selection.version.id === this.version().id };
  });

  protected readonly loader = boardLoader(async () => {
    const state = await this.bridge.call<State>(ID, 'load');
    this.adopt(state, true);
    this.markWritten(state);
    this.job.dismiss();
  });

  constructor() {
    effect((onCleanup) => {
      const edits = this.edits();
      if (!untracked(this.zone) || !this.valid()) return;
      let current = true;
      const timer = setTimeout(async () => {
        try {
          const state = await this.bridge.call<State>(ID, 'preview', { edits });
          if (!current || this.busy()) return;
          this.outline.set(state.outline);
          this.corners.update((corners) => corners.map((c, i) => ({ ...c, status: state.corners[i].status })));
          this.previewError.set('');
        } catch (error) {
          if (current && !this.busy()) this.previewError.set(messageOf(error));
        }
      }, PREVIEW_DELAY_MS);
      onCleanup(() => {
        current = false;
        clearTimeout(timer);
      });
    });
    pollWhileVisible(() => this.followSelection());
  }

  private async followSelection(): Promise<void> {
    if (this.busy() || !this.loader.ready()) return;
    const revision = this.revision;
    const selection = await this.bridge.call<Selection | null>(ID, 'selection');
    if (this.busy() || revision !== this.revision) return;
    this.selection.set(selection);
    if (!selection) {
      this.lastTried = null;
      return;
    }
    const { version } = selection;
    if (this.unapplied() || sameVersion(version, this.version())) return;
    // A zone that cannot be loaded is not retried until the selection changes.
    if (this.lastTried && sameVersion(version, this.lastTried)) return;
    this.lastTried = version;
    this.load();
  }

  protected load(): void {
    void this.job.run('Reading the zone...', async () => {
      const state = await this.bridge.call<State>(ID, 'load');
      this.adopt(state, true);
      this.markWritten(state);
      if (state.zone) return null;
      return {
        title: 'No zone to load',
        detail: 'Select a copper zone in KiCad. Rule areas and teardrops do not count.',
        tone: 'warn',
      };
    });
  }

  protected write(command: WriteCommand, acceptLoss = false): void {
    this.confirming.set(null);
    const args = { edits: this.edits(), accept_loss: acceptLoss };
    void this.job.run('Writing the outline...', async (job) => {
      const { outcome, message, result, state } = await this.bridge.call<Written>(ID, command, args, job);
      this.adopt(state);
      if (outcome === 'confirm') {
        this.confirming.set({ message, command });
        return null;
      }
      if (outcome === 'stopped') return { title: message, tone: 'warn' };
      this.markWritten(state);
      return command === 'apply' ? describeApplied(result) : describeRemoved(result);
    });
  }

  protected restore(): void {
    void this.job.run('Reading the zone...', async () => {
      const { outcome, message, state } = await this.bridge.call<Written>(ID, 'restore_rounding');
      this.adopt(state);
      if (outcome === 'stopped') return { title: message, tone: 'warn' };
      return { title: 'The previous radii are back in the table', detail: 'Press Apply to zone to write them.' };
    });
  }

  protected setEnabled(index: number, enabled: boolean): void {
    this.update(index, { enabled });
  }

  protected setRadius(index: number, event: Event): void {
    const input = event.target as HTMLInputElement;
    const radius = input.value.trim() ? Number(input.value.trim().replace(',', '.')) : NaN;
    if (Number.isFinite(radius) && radius >= 0) this.update(index, { radius, enabled: radius > 0 });
    else input.value = String(this.corners()[index].radius);
  }

  protected toggleFromCanvas(index: number): void {
    const corner = this.corners()[index];
    this.selected.set(index);
    this.job.dismiss();
    if (corner.enabled) this.update(index, { enabled: false });
    else this.update(index, { enabled: true, radius: this.globalRadius() || corner.radius });
  }

  protected applyToAll(): void {
    this.job.dismiss();
    this.corners.update((corners) => corners.map((c) => ({ ...c, enabled: true, radius: this.globalRadius() })));
  }

  protected setAll(enabled: boolean): void {
    this.corners.update((corners) => corners.map((c) => ({ ...c, enabled })));
  }

  private markWritten({ corners }: State): void {
    this.written.set(JSON.stringify(corners.map(({ enabled, radius }) => ({ enabled, radius }))));
  }

  private adopt(state: State, fit = false): void {
    this.revision++;
    this.lastTried = null;
    this.selection.set(null);
    this.version.set(state.version);
    this.zone.set(state.zone);
    this.corners.set(state.corners);
    this.outline.set(state.outline);
    this.alreadyRounded.set(state.alreadyRounded);
    this.canRestore.set(state.canRestore);
    this.maxError.set(state.maxError);
    this.overlapFit.set(state.overlapFit);
    this.confirming.set(null);
    this.previewError.set('');
    if (state.corners.length) {
      const xs = state.corners.map((c) => c.x);
      const ys = state.corners.map((c) => c.y);
      this.zoom.show([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
    }
    if (fit) {
      this.zoom.fit();
      this.selected.set(-1);
    }
  }

  private update(index: number, change: Partial<Corner>): void {
    this.corners.update((corners) => corners.map((c, i) => (i === index ? { ...c, ...change } : c)));
  }
}

function sameVersion(a: Version, b: Version): boolean {
  return a.id === b.id && a.shape === b.shape;
}

function describeApplied(result: Result): Outcome {
  const skipped = result.corners_skipped
    ? `Corners left sharp: ${result.corners_skipped}. The Status column says why.`
    : '';
  if (!result.changed)
    return {
      title: 'Nothing to change',
      detail: ['The zone already has this outline.', skipped].filter(Boolean).join('\n'),
      tone: skipped ? 'warn' : 'ok',
    };
  const lines = [`Outline points: ${result.points_before} before, ${result.points_after} now.`, AFTER_EDIT];
  if (result.corners_reduced) lines.unshift(`Reduced to fit: ${result.corners_reduced}.`);
  if (skipped) lines.unshift(skipped);
  if (result.not_recognizable)
    lines.unshift(
      'This outline is one continuous curve, so its corners cannot be found again and Remove rounding will not work on it.',
    );
  return {
    title: `Zone updated, ${result.corners_rounded} rounded corners`,
    detail: lines.join('\n'),
    tone: skipped || result.not_recognizable ? 'warn' : 'ok',
  };
}

function describeRemoved(result: Result): Outcome {
  return {
    title: 'Rounding removed',
    detail: [
      `Outline points: ${result.points_before} before, ${result.points_after} now.`,
      AFTER_EDIT,
      'After editing the zone, press Restore rounding. It needs the same number of corners.',
    ].join('\n'),
  };
}
