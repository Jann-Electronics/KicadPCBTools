import { Component, computed, inject, signal } from '@angular/core';

import { amongBoxes, BoardPicker, centered } from '../../core/board-picker';
import { Bridge } from '../../core/bridge';
import { ComponentScope } from '../../core/component-scope';
import { Job } from '../../core/job';
import { boardLoader } from '../../core/loader';
import { listNames, Losses, lossWarnings } from '../../core/losses';
import { ZoomView } from '../../core/zoom-view';
import { JobStatus } from '../../shared/job-status';
import { ScopePicker } from '../../shared/scope-picker';
import { Option, Segmented } from '../../shared/segmented';
import { Split } from '../../shared/split';
import { ToolPage } from '../../shared/tool-page';
import { ZoomControls } from '../../shared/zoom-controls';

type Action = 'toggle' | 'show' | 'hide';
/** What happens to a reference. One that is hidden and does not change is 'off'. */
type Fate = 'shown' | 'hidden' | 'kept' | 'off';

interface Pad {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
  angle: number;
  front: boolean;
  back: boolean;
}

interface Part {
  id: string;
  reference: string;
  /** The letters of the reference. */
  type: string;
  /** KiCad would damage some of its drawings, so it is never changed. */
  fragile: boolean;
  visible: boolean;
  back: boolean;
  /** x, y, width and height in mm. */
  box: [number, number, number, number];
  /** The reference, where KiCad draws it. */
  strokes: { d: string; width: number; filled: boolean }[];
  pads: Pad[];
}

interface Drawing {
  parts: Part[];
  losses: Losses;
  outline: string;
  /** What the board edge covers: min x, min y, max x, max y. */
  bounds: number[] | null;
}

const LEGEND: { fate: Fate; text: string }[] = [
  { fate: 'shown', text: 'Will be shown' },
  { fate: 'hidden', text: 'Will be hidden' },
  { fate: 'kept', text: 'Visible, does not change' },
];

@Component({
  selector: 'app-toggle-references',
  imports: [JobStatus, ScopePicker, Segmented, Split, ToolPage, ZoomControls],
  templateUrl: './toggle-references.html',
  styleUrl: './toggle-references.css',
})
export class ToggleReferences {
  protected readonly actions: Option<Action>[] = [
    { value: 'show', label: 'Show' },
    { value: 'hide', label: 'Hide' },
    { value: 'toggle', label: 'Invert' },
  ];
  protected readonly hints: Record<Action, string> = {
    show: 'Hidden references are shown. Visible ones do not change.',
    hide: 'Visible references are hidden. Hidden ones do not change.',
    toggle: 'Hidden references are shown and visible ones are hidden.',
  };
  protected readonly sides: Option<boolean>[] = [
    { value: false, label: 'Front' },
    { value: true, label: 'Back' },
  ];
  private readonly bridge = inject(Bridge);
  protected readonly job = new Job(this.bridge);
  protected readonly zoom = new ZoomView();
  protected readonly parts = signal<Part[]>([]);
  protected readonly outline = signal('');
  protected readonly action = signal<Action>('hide');
  protected readonly back = signal(false);
  protected readonly scope = new ComponentScope(
    'toggle-references', this.bridge, this.job, () => this.refresh(),
  );
  private readonly losses = signal<Losses>({});
  private readonly skipped = signal<ReadonlySet<string>>(new Set());

  protected readonly loader = boardLoader(async () => {
    await this.draw();
    this.zoom.fit();
    this.job.dismiss();
  });

  private readonly inScope = computed(() => this.parts().filter((p) => this.scope.includes(p.id)));
  protected readonly types = computed(() => {
    const counts = new Map<string, number>();
    for (const { type } of this.inScope()) counts.set(type, (counts.get(type) ?? 0) + 1);
    return [...counts].sort(([a], [b]) => a.localeCompare(b))
      .map(([type, count]) => ({ type, count, chosen: !this.skipped().has(type) }));
  });
  /** Shown with the list closed, so the filter is never out of sight. */
  protected readonly leftOut = computed(() => this.types().filter((t) => !t.chosen).length);
  private readonly chosen = computed(() => this.inScope().filter((p) => !this.skipped().has(p.type)));
  private readonly targets = computed(() => this.chosen().filter((p) => !p.fragile));
  protected readonly preview = computed(() => {
    const targets = new Set(this.targets());
    return this.parts().map((p) => ({
      ...p,
      selected: this.scope.selectedIds().has(p.id),
      fate: this.fateOf(p, targets.has(p)),
    }));
  });
  protected readonly drawn = computed(() => this.preview().filter((p) => p.back === this.back()));
  protected readonly picker = new BoardPicker(this.zoom, this.scope, amongBoxes(() => this.drawn().map(({ id, box }) => ({ id, ...centered(box) }))));
  /** The ones that change go last, so nothing covers them. */
  protected readonly references = computed(() => {
    const drawn = this.drawn();
    return [...drawn.filter((p) => p.fate === 'kept'), ...drawn.filter((p) => p.fate === 'shown' || p.fate === 'hidden')];
  });
  /** Only the colors in use on this side. */
  protected readonly legend = computed(() => {
    const used = new Set(this.references().map((p) => p.fate));
    return LEGEND.filter((row) => used.has(row.fate));
  });
  protected readonly pads = computed(() =>
    this.parts().flatMap((p) => p.pads).filter((pad) => (this.back() ? pad.back : pad.front)),
  );
  protected readonly hasBack = computed(() => this.parts().some((p) => p.back));
  protected readonly changes = computed(() => {
    const count = (fate: Fate) => this.preview().filter((p) => p.fate === fate).length;
    const [shown, hidden] = [count('shown'), count('hidden')];
    const total = shown + hidden;
    const already = this.targets().length - total;
    const state = this.action() === 'show' ? 'visible' : 'hidden';
    const rest = `${already === 1 ? 'was' : 'were'} already ${state}.`;
    if (!total) return { total, text: already ? `Nothing to change: ${already} ${already === 1 ? 'reference' : 'references'} ${rest}` : '' };
    return { total, text: `${describe(shown, hidden, 'will be ')}.${already ? ` ${already} ${rest}` : ''}` };
  });
  protected readonly applyLabel = computed(() => {
    const total = this.changes().total;
    const verb = { show: 'Show', hide: 'Hide', toggle: 'Invert' }[this.action()];
    return `${verb} ${total || ''} ${total === 1 ? 'reference' : 'references'}`.replace('  ', ' ');
  });
  protected readonly warnings = computed(() => {
    const changed = this.preview().filter((p) => p.fate === 'shown' || p.fate === 'hidden');
    const fragile = this.chosen().filter((p) => p.fragile && this.visibleAfter(p) !== p.visible).map((p) => p.reference);
    return [
      ...(fragile.length ? [`Not changed: ${listNames(fragile)}. KiCad would damage the hatched drawings or dimensions inside.`] : []),
      ...lossWarnings(changed.map((p) => p.id), this.losses()),
    ];
  });
  protected readonly busy = computed(() => this.job.state().kind === 'running');

  protected choose(type: string, isChosen: boolean): void {
    this.skipped.update((old) => {
      const skipped = new Set(old);
      if (isChosen) skipped.delete(type);
      else skipped.add(type);
      return skipped;
    });
  }

  protected chooseAll(isChosen: boolean): void {
    this.skipped.set(new Set(isChosen ? [] : this.parts().map((p) => p.type)));
  }

  protected apply(): void {
    const args = { action: this.action(), scope: this.scope.value(), skip_types: [...this.skipped()] };
    void this.job.run('Updating the references...', async (job) => {
      await this.scope.settled();
      const { shown, hidden } = await this.bridge.call<{ shown: number; hidden: number }>(
        'toggle-references', 'apply', args, job,
      );
      await this.draw().catch(() => undefined);
      if (!shown && !hidden) return { title: 'Nothing to change', detail: 'The references were already that way.' };
      return { title: describe(shown, hidden), detail: 'Press Ctrl+Z in KiCad to undo.' };
    });
  }

  protected reload(): void {
    void this.job.run('Reading the board...', async () => {
      await this.draw();
      return null;
    });
  }

  private refresh(): void {
    if (this.busy() || !this.loader.ready()) return;
    void this.draw().catch(() => undefined);
  }

  private async draw(): Promise<void> {
    const { parts, losses, outline, bounds } = await this.bridge.call<Drawing>('toggle-references', 'drawing');
    const areas = parts.map(({ box: [x, y, width, height] }) => [x, y, x + width, y + height]);
    if (bounds) areas.push(bounds);
    if (areas.length)
      this.zoom.show(
        areas.reduce((a, b) => [
          Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3]),
        ]),
      );
    this.parts.set(parts);
    this.losses.set(losses);
    this.outline.set(outline);
  }

  private fateOf(p: Part, isTarget: boolean): Fate {
    if (isTarget && this.visibleAfter(p) !== p.visible) return p.visible ? 'hidden' : 'shown';
    return p.visible ? 'kept' : 'off';
  }

  private visibleAfter(p: Part): boolean {
    return this.action() === 'toggle' ? !p.visible : this.action() === 'show';
  }
}

/** "2 references will be shown, 1 hidden." without the parts that are zero. */
function describe(shown: number, hidden: number, verb = ''): string {
  const first = shown || hidden;
  const text = `${first} ${first === 1 ? 'reference' : 'references'} ${verb}${shown ? 'shown' : 'hidden'}`;
  return shown && hidden ? `${text}, ${hidden} hidden` : text;
}
