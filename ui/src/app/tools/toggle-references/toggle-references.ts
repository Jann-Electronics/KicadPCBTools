import { Component, computed, inject, signal } from '@angular/core';

import { Bridge } from '../../core/bridge';
import { ComponentScope } from '../../core/component-scope';
import { Job } from '../../core/job';
import { boardLoader } from '../../core/loader';
import { ZoomView } from '../../core/zoom-view';
import { JobStatus } from '../../shared/job-status';
import { ScopePicker } from '../../shared/scope-picker';
import { Option, Segmented } from '../../shared/segmented';
import { Split } from '../../shared/split';
import { ToolPage } from '../../shared/tool-page';
import { ZoomControls } from '../../shared/zoom-controls';

type Action = 'toggle' | 'show' | 'hide';

interface Part {
  id: string;
  reference: string;
  visible: boolean;
  back: boolean;
  /** x, y, width and height in mm. */
  box: [number, number, number, number];
}

interface Drawing {
  parts: Part[];
  outline: string;
  /** What the board edge covers: min x, min y, max x, max y. */
  bounds: number[] | null;
}

// Average width of a letter relative to its height.
const LETTER_WIDTH = 0.68;
// So the letters of a large connector do not cover the rest.
const MAX_TEXT_MM = 2;

@Component({
  selector: 'app-toggle-references',
  imports: [JobStatus, ScopePicker, Segmented, Split, ToolPage, ZoomControls],
  templateUrl: './toggle-references.html',
  styleUrl: './toggle-references.css',
})
export class ToggleReferences {
  protected readonly actions: Option<Action>[] = [
    { value: 'toggle', label: 'Toggle' },
    { value: 'show', label: 'Show' },
    { value: 'hide', label: 'Hide' },
  ];
  protected readonly sides: Option<boolean>[] = [
    { value: false, label: 'Front' },
    { value: true, label: 'Back' },
  ];
  private readonly bridge = inject(Bridge);
  protected readonly job = new Job(this.bridge);
  protected readonly zoom = new ZoomView();
  protected readonly parts = signal<Part[]>([]);
  protected readonly outline = signal('');
  protected readonly action = signal<Action>('toggle');
  protected readonly back = signal(false);
  protected readonly scope = new ComponentScope(
    'toggle-references', this.bridge, this.job, () => void this.draw().catch(() => undefined),
  );

  protected readonly loader = boardLoader(async () => {
    await this.draw();
    this.zoom.fit();
    this.job.dismiss();
  });

  protected readonly targets = computed(() => this.parts().filter((p) => this.scope.includes(p.id)));
  protected readonly preview = computed(() => {
    const targets = new Set(this.targets());
    return this.parts().map((p) => ({
      ...p,
      selected: this.scope.selectedIds().has(p.id),
      after: targets.has(p) ? this.visibleAfter(p) : p.visible,
      textSize: Math.min(MAX_TEXT_MM, p.box[2] / (LETTER_WIDTH * Math.max(p.reference.length, 1)), p.box[3] * 0.8),
    }));
  });
  /** Only the chosen side, with the large ones below so they do not cover the small ones. */
  protected readonly drawn = computed(() =>
    this.preview()
      .filter((p) => p.back === this.back())
      .sort((a, b) => b.box[2] * b.box[3] - a.box[2] * a.box[3]),
  );
  protected readonly hasBack = computed(() => this.parts().some((p) => p.back));
  protected readonly changes = computed(() => {
    const changed = this.preview().filter((p) => p.after !== p.visible);
    return { shown: changed.filter((p) => p.after).length, hidden: changed.filter((p) => !p.after).length };
  });

  protected apply(): void {
    const args = { action: this.action(), scope: this.scope.value() };
    void this.job.run('Updating the references...', async (job) => {
      const { shown, hidden } = await this.bridge.call<{ shown: number; hidden: number }>(
        'toggle-references', 'apply', args, job,
      );
      await this.draw().catch(() => undefined);
      if (!shown && !hidden) return { title: 'Nothing to change', detail: 'The references were already that way.' };
      return { title: `${shown} references shown, ${hidden} hidden`, detail: 'Press Ctrl+Z in KiCad to undo.' };
    });
  }

  protected reload(): void {
    void this.job.run('Reading the board...', async () => {
      await this.draw();
      return null;
    });
  }

  private async draw(): Promise<void> {
    const { parts, outline, bounds } = await this.bridge.call<Drawing>('toggle-references', 'drawing');
    const areas = parts.map(({ box: [x, y, width, height] }) => [x, y, x + width, y + height]);
    if (bounds) areas.push(bounds);
    if (areas.length)
      this.zoom.show(
        areas.reduce((a, b) => [
          Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3]),
        ]),
      );
    this.parts.set(parts);
    this.outline.set(outline);
  }

  private visibleAfter(p: Part): boolean {
    return this.action() === 'toggle' ? !p.visible : this.action() === 'show';
  }
}
