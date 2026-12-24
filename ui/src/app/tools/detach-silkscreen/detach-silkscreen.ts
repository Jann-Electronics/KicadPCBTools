import { Component, computed, inject, signal } from '@angular/core';

import { amongBoxes, BoardPicker, centered } from '../../core/board-picker';
import { Bridge } from '../../core/bridge';
import { ComponentScope, Scope } from '../../core/component-scope';
import { Job, Outcome } from '../../core/job';
import { boardLoader } from '../../core/loader';
import { Losses, lossWarnings } from '../../core/losses';
import { ZoomView } from '../../core/zoom-view';
import { JobStatus } from '../../shared/job-status';
import { ScopePicker } from '../../shared/scope-picker';
import { Option, Segmented } from '../../shared/segmented';
import { Split } from '../../shared/split';
import { ToolPage } from '../../shared/tool-page';
import { ZoomControls } from '../../shared/zoom-controls';

type Side = 'front' | 'back';
/** How a drawing ends up: loose on the board, inside its footprint, or deleted. */
type Fate = 'loose' | 'kept' | 'deleted';

interface Stroke {
  d: string;
  width: number;
  filled: boolean;
}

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
  /** No pads: it only changes if it is selected on purpose. */
  isLogo: boolean;
  back: boolean;
  /** x, y, width and height in mm. */
  box: [number, number, number, number] | null;
  /** Its copy is already on the board. */
  hasCopy: boolean;
  /** Silkscreen drawings it still has. */
  items: number;
  /** KiCad would damage some of its drawings, so it is never changed. */
  fragile: boolean;
  /** Silkscreen that always stays in it, by reason. */
  fixed: { variables: number; boxes: number };
  silk: Record<Side, Stroke[]>;
  pads: Pad[];
}

interface Drawing {
  parts: Part[];
  loose: Record<Side, Stroke[]>;
  losses: Losses;
  outline: string;
  /** What the board edge covers: min x, min y, max x, max y. */
  bounds: number[] | null;
}

interface Result {
  components: number;
  copied: number;
  deleted: number;
  grouped: boolean;
  group_error: string;
}

const ID = 'detach-silkscreen';

@Component({
  selector: 'app-detach-silkscreen',
  imports: [JobStatus, ScopePicker, Segmented, Split, ToolPage, ZoomControls],
  templateUrl: './detach-silkscreen.html',
  styleUrl: './detach-silkscreen.css',
})
export class DetachSilkscreen {
  protected readonly sides: Option<Side>[] = [
    { value: 'front', label: 'Front' },
    { value: 'back', label: 'Back' },
  ];
  private readonly bridge = inject(Bridge);
  protected readonly job = new Job(this.bridge);
  protected readonly zoom = new ZoomView();
  protected readonly scope = new ComponentScope(ID, this.bridge, this.job, () => this.refresh());
  protected readonly parts = signal<Part[]>([]);
  protected readonly loose = signal<Record<Side, Stroke[]>>({ front: [], back: [] });
  protected readonly outline = signal('');
  private readonly losses = signal<Losses>({});
  protected readonly side = signal<Side>('front');
  protected readonly keepCopy = signal(true);
  protected readonly group = signal(false);

  protected readonly loader = boardLoader(async () => {
    this.group.set(await this.bridge.call<boolean>(ID, 'group'));
    await this.draw();
    this.zoom.fit();
    this.job.dismiss();
  });

  private readonly inScope = computed(() =>
    this.parts().filter((p) => this.scope.includes(p.id) && (!p.isLogo || this.scope.value() === 'selection')),
  );
  private readonly targets = computed(() => this.inScope().filter((p) => p.items && !p.fragile));
  protected readonly warnings = computed(() => lossWarnings(this.targets().map((p) => p.id), this.losses()));
  protected readonly stays = computed(() => {
    const parts = this.inScope();
    const total = (kind: keyof Part['fixed']) => parts.reduce((sum, p) => sum + p.fixed[kind], 0);
    return [
      { count: parts.filter((p) => p.items && p.fragile).length, text: 'Components with hatched drawings or dimensions: KiCad would empty or delete those.' },
      { count: total('boxes'), text: 'Text boxes, dimensions and barcodes: a copy would not look the same.' },
      { count: total('variables'), text: 'Texts with variables, such as ${REFERENCE}: they only work inside the component.' },
    ].filter((row) => row.count);
  });
  protected readonly drawn = computed(() => {
    const side = this.side();
    const targets = new Set(this.targets());
    return this.parts().map((p) => ({
      id: p.id,
      reference: p.reference,
      pads: p.pads.filter((pad) => pad[side]),
      strokes: p.silk[side],
      fate: (!targets.has(p) ? 'kept' : this.keepCopy() && !p.hasCopy ? 'loose' : 'deleted') as Fate,
      box: p.back === (side === 'back') || p.pads.some((pad) => pad[side]) ? p.box : null,
      selected: this.scope.selectedIds().has(p.id),
    }));
  });
  protected readonly picker = new BoardPicker(this.zoom, this.scope, amongBoxes(() => this.drawn().flatMap(({ id, box }) => (box ? [{ id, ...centered(box) }] : []))));
  /** Footprints that got the library silkscreen back while their copy is already on the board. */
  protected readonly returned = computed(() => this.parts().filter((p) => p.hasCopy && p.items && !p.fragile).length);
  protected readonly changes = computed(() => {
    const targets = this.targets();
    const copied = this.keepCopy() ? targets.filter((p) => !p.hasCopy) : [];
    return { total: targets.length, copied: copied.length, deleted: targets.length - copied.length };
  });
  protected readonly hasLogos = computed(() => this.parts().some((p) => p.isLogo && p.items));
  protected readonly busy = computed(() => this.job.state().kind === 'running');

  protected apply(scope: Scope | 'returned' = this.scope.value()): void {
    const args = { scope, keep_copy: this.keepCopy(), group: this.group() };
    void this.job.run('Updating the silkscreen...', async (job) => {
      await this.scope.settled();
      const result = await this.bridge.call<Result>(ID, 'apply', args, job);
      await this.draw().catch(() => undefined);
      return describe(result);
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
    const { parts, loose, losses, outline, bounds } = await this.bridge.call<Drawing>(ID, 'drawing');
    const all = parts.flatMap(({ box }) => (box ? [[box[0], box[1], box[0] + box[2], box[1] + box[3]]] : []));
    if (bounds) all.push(bounds);
    if (all.length)
      this.zoom.show([
        Math.min(...all.map((a) => a[0])),
        Math.min(...all.map((a) => a[1])),
        Math.max(...all.map((a) => a[2])),
        Math.max(...all.map((a) => a[3])),
      ]);
    this.parts.set(parts);
    this.loose.set(loose);
    this.losses.set(losses);
    this.outline.set(outline);
  }
}

function describe({ components, copied, deleted, grouped, group_error }: Result): Outcome {
  if (!components) return { title: 'Nothing to change', detail: 'These components have no default silkscreen left.' };
  const of = components === 1 ? '1 component' : `${components} components`;
  if (!copied) return { title: `Default silkscreen deleted from ${of}`, detail: 'Press Ctrl+Z in KiCad to undo.' };
  return {
    title: `Silkscreen of ${of} moved to the board`,
    detail: [
      group_error ? `The drawings were not grouped: ${group_error}` : '',
      grouped
        ? 'Each component has its group: double-click it in KiCad to edit one drawing. Press Ctrl+Z there twice to undo.'
        : 'Edit it in KiCad like any other drawing. Press Ctrl+Z there to undo.',
      deleted ? 'Components that already had a copy only lost their default silkscreen.' : '',
    ].filter(Boolean).join('\n'),
    tone: group_error ? 'warn' : 'ok',
  };
}
