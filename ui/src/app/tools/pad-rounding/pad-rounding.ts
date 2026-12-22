import { Component, computed, DestroyRef, inject, signal } from '@angular/core';

import { Bridge } from '../../core/bridge';
import { ComponentScope } from '../../core/component-scope';
import { Job, Outcome } from '../../core/job';
import { boardLoader } from '../../core/loader';
import { ZoomView } from '../../core/zoom-view';
import { JobStatus } from '../../shared/job-status';
import { NumberField } from '../../shared/number-field';
import { ScopePicker } from '../../shared/scope-picker';
import { Option, Segmented } from '../../shared/segmented';
import { Split } from '../../shared/split';
import { ToolPage } from '../../shared/tool-page';
import { ZoomControls } from '../../shared/zoom-controls';
import { gainsCopper, isIncluded, newRadius, OBSTACLES, Options, Pad } from './rounding';

type Side = 'front' | 'back';

interface Drawing {
  pads: Pad[];
  outline: string;
  /** What the board edge covers: min x, min y, max x, max y. */
  bounds: number[] | null;
  /** Reference of the components with groups inside, by id. */
  grouped: Record<string, string>;
  zones: boolean;
}

interface Result {
  rounded: number;
  squared: number;
  unchanged: number;
  /** The ones with corners less round than before. */
  grown: number;
  refilled: boolean;
  refill_error: string;
}

const ID = 'pad-rounding';
/** View width from which the corners can be told apart. */
const CLOSE_UP_MM = 30;
const NAMES_SHOWN = 5;

@Component({
  selector: 'app-pad-rounding',
  imports: [JobStatus, NumberField, ScopePicker, Segmented, Split, ToolPage, ZoomControls],
  templateUrl: './pad-rounding.html',
  styleUrl: './pad-rounding.css',
})
export class PadRounding {
  protected readonly sides: Option<Side>[] = [
    { value: 'front', label: 'Front' },
    { value: 'back', label: 'Back' },
  ];
  private readonly bridge = inject(Bridge);
  protected readonly job = new Job(this.bridge);
  protected readonly zoom = new ZoomView();
  /** The ids are of pads: the selected ones and the ones of the selected footprints. */
  protected readonly scope = new ComponentScope(ID, this.bridge, this.job, () => this.refresh());
  protected readonly pads = signal<Pad[]>([]);
  protected readonly outline = signal('');
  private readonly grouped = signal<Drawing['grouped']>({});
  protected readonly hasZones = signal(false);
  protected readonly side = signal<Side>('front');

  protected readonly percent = signal(25);
  protected readonly limited = signal(true);
  // The limit of the KiCad libraries.
  protected readonly maxRadius = signal(0.25);
  protected readonly smd = signal(true);
  protected readonly through = signal(false);
  protected readonly rounded = signal(false);
  protected readonly refill = signal(true);

  protected readonly loader = boardLoader(async () => {
    await this.draw();
    this.zoom.fit();
    this.job.dismiss();
  });

  protected readonly percentError = computed(() =>
    this.percent() >= 0 && this.percent() <= 50 ? '' : 'Use a value from 0 to 50.',
  );
  protected readonly maxRadiusError = computed(() => (this.maxRadius() > 0 ? '' : 'Use more than 0 mm.'));
  protected readonly valid = computed(() => !this.percentError() && !(this.limited() && this.maxRadiusError()));
  private readonly options = computed<Options>(() => ({
    ratio: this.percent() / 100,
    max_radius: this.limited() ? this.maxRadius() : null,
    smd: this.smd(),
    through: this.through(),
    rounded: this.rounded(),
  }));

  private readonly inScope = computed(() => this.pads().filter((p) => this.scope.includes(p.id)));
  protected readonly counts = computed(() => {
    const square = this.inScope().filter((p) => p.corners === 'square');
    const kinds = { ...this.options(), rounded: true };
    return {
      smd: square.filter((p) => p.kind === 'smd').length,
      through: square.filter((p) => p.kind === 'through').length,
      rounded: this.inScope().filter((p) => p.corners === 'round' && isIncluded(p, kinds)).length,
    };
  });
  protected readonly obstacles = computed(() => {
    const pads = this.inScope().filter((p) => p.obstacle);
    const rows = Object.entries(OBSTACLES).map(([obstacle, text]) => ({
      text,
      count: pads.filter((p) => p.obstacle === obstacle).length,
    }));
    return { count: pads.length, rows: rows.filter((r) => r.count) };
  });
  /** New radius of the pads that change. */
  private readonly radii = computed(() => {
    const radii = new Map<string, number>();
    if (!this.valid()) return radii;
    for (const pad of this.inScope()) {
      const radius = isIncluded(pad, this.options()) ? newRadius(pad, this.options()) : null;
      if (radius !== null) radii.set(pad.id, radius);
    }
    return radii;
  });
  protected readonly changes = computed(() => this.radii().size);
  protected readonly warnings = computed(() => {
    const radii = this.radii();
    const changed = this.inScope().filter((p) => radii.has(p.id));
    const grown = changed.filter((p) => gainsCopper(p, radii.get(p.id)!)).length;
    const names = [...new Set(changed.map((p) => p.component))].filter((id) => id in this.grouped())
      .map((id) => this.grouped()[id] || 'a component without reference').sort();
    const shown = names.slice(0, NAMES_SHOWN).join(', ') + (names.length > NAMES_SHOWN ? ` and ${names.length - NAMES_SHOWN} more` : '');
    return [
      grown ? `${grown === 1 ? '1 pad gets' : `${grown} pads get`} more copper than now, closer to what is around.` : '',
      names.length ? `The groups inside ${shown} will be undone: KiCad does not keep them. Their items stay.` : '',
    ].filter(Boolean);
  });
  protected readonly drawn = computed(() =>
    this.pads()
      .filter((pad) => pad[this.side()])
      .map((pad) => ({
        pad,
        radius: this.radii().get(pad.id) ?? null,
        selected: this.scope.selectedIds().has(pad.id),
      })),
  );
  protected readonly closeUp = computed(() => this.zoom.view().width < CLOSE_UP_MM);
  protected readonly hasBack = computed(() => this.pads().some((p) => p.back));
  protected readonly busy = computed(() => this.job.state().kind === 'running');

  constructor() {
    // A Ctrl+Z in KiCad changes the pads without notice: when coming back to this window they are read again.
    const refresh = () => this.refresh();
    window.addEventListener('focus', refresh);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('focus', refresh));
  }

  protected apply(): void {
    const args = { options: this.options(), scope: this.scope.value(), refill: this.refill() };
    void this.job.run('Updating the pads...', async (job) => {
      const result = await this.bridge.call<Result>(ID, 'apply', args, job);
      await this.draw().catch(() => undefined);
      return describe(result, this.hasZones());
    });
  }

  protected reload(): void {
    void this.job.run('Reading the board...', async () => {
      await this.draw();
      return null;
    });
  }

  protected checkedOf(event: Event): boolean {
    return (event.target as HTMLInputElement).checked;
  }

  private refresh(): void {
    if (this.busy() || !this.loader.ready()) return;
    void this.draw().catch(() => undefined);
  }

  private async draw(): Promise<void> {
    const { pads, outline, bounds, grouped, zones } = await this.bridge.call<Drawing>(ID, 'drawing');
    const [x0, y0, x1, y1] = [[], [], [], []] as number[][];
    for (const pad of pads) {
      const reach = Math.hypot(pad.width, pad.height) / 2;
      x0.push(pad.x - reach);
      y0.push(pad.y - reach);
      x1.push(pad.x + reach);
      y1.push(pad.y + reach);
    }
    const corners = [x0, y0, x1, y1].map((values, i) => {
      const pick = i < 2 ? Math.min : Math.max;
      return values.reduce((a, b) => pick(a, b), bounds?.[i] ?? values[0]);
    });
    if (corners.every(Number.isFinite)) this.zoom.show(corners);
    this.pads.set(pads);
    this.outline.set(outline);
    this.grouped.set(grouped);
    this.hasZones.set(zones);
  }
}

function describe({ rounded, squared, grown, refilled, refill_error }: Result, hasZones: boolean): Outcome {
  const count = rounded + squared;
  if (!count) return { title: 'Nothing to change', detail: 'The pads already had these corners.' };
  const pads = count === 1 ? '1 pad' : `${count} pads`;
  return {
    title: rounded ? `Corners changed on ${pads}` : `${pads} made square`,
    detail: [
      refill_error ? `The zones were not refilled: ${refill_error}` : '',
      hasZones && !refilled ? 'Press B in KiCad to refill the zones.' : '',
      grown ? `${grown === count ? 'They' : `${grown} of them`} have more copper now: run the DRC.` : '',
      refilled ? 'To undo, press Ctrl+Z in KiCad twice.' : 'Press Ctrl+Z in KiCad to undo.',
    ].filter(Boolean).join('\n'),
    tone: grown || refill_error ? 'warn' : 'ok',
  };
}
