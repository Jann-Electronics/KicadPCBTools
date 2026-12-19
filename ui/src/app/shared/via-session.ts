import { computed, DestroyRef, effect, inject, signal, untracked } from '@angular/core';

import { Bridge, messageOf } from '../core/bridge';
import { Point } from '../core/geometry';
import { Job, Outcome } from '../core/job';
import { boardLoader } from '../core/loader';
import { pollWhileVisible } from '../core/poll';
import { ZoomView } from '../core/zoom-view';
import { Option } from './segmented';

export interface ViaResult {
  placed: number;
  skipped: number;
  skipped_inner_zones: number;
  cancelled: boolean;
  group_error: string;
  refilled: boolean;
  refill_error: string;
}

interface ViaValues {
  copper: number;
  drill: number;
  clearance: number;
  refill: boolean;
  cross: boolean;
  net: string;
}

type Side = 'front' | 'back' | 'inner' | 'through';

interface Stroke {
  width: number;
  d: string;
}

interface SideStroke extends Stroke {
  side: Side;
}

interface BoardDrawing {
  outline: string;
  bounds: number[] | null;
  zones: { id: string; outline: string; side: Side; fill: string }[];
  tracks: SideStroke[];
  pads: { side: Side; d: string }[];
  vias: Stroke[];
  holes: Stroke[];
}

interface Plan {
  vias: Point[];
  skipped: number;
  skipped_inner_zones: number;
  /** Why it cannot be calculated with these options. */
  problem: string;
  route: SideStroke[];
  arrows: string;
  zones: string[];
  focus: number[] | null;
}

/** What belongs to each tool inside the options. */
interface OwnOptions<T> {
  read: () => T;
  write: (options: T) => void;
  valid: () => boolean;
}

const NO_PLAN: Plan = {
  vias: [], skipped: 0, skipped_inner_zones: 0, problem: '', route: [], arrows: '', zones: [], focus: null,
};
export const CROSS_LABEL = 'Allow vias through inner planes of other nets';
export const INNER_ZONES_BLOCK = `Planes of other nets on inner layers are in the way. To go through them, turn on "${CROSS_LABEL}".`;
const TYPING_MS = 250;
const FOCUS_MARGIN_MM = 2;
// A board that takes longer is read again only with the button: while it reads, KiCad does nothing else.
const SLOW_READ_MS = 1500;
let nextId = 0;

/** What the screens that place vias share. T is the options of each one. */
export class ViaSession<T extends object> {
  readonly bridge = inject(Bridge);
  readonly job = new Job(this.bridge);

  readonly views: Option<string>[] = [
    { value: 'place', label: 'Place vias' },
    { value: 'groups', label: 'Groups' },
  ];
  readonly view = signal('place');
  readonly copper = signal(0.45);
  readonly drill = signal(0.2);
  readonly clearance = signal(0.127);
  readonly refill = signal(true);
  readonly cross = signal(false);
  readonly net = signal('');
  readonly nets = signal<string[]>([]);

  readonly copperError = computed(() => (this.copper() <= 0 ? 'Must be greater than 0.' : ''));
  readonly drillError = computed(() => {
    if (this.drill() <= 0) return 'Must be greater than 0.';
    return this.drill() >= this.copper() ? 'The drill must be smaller than the copper.' : '';
  });
  readonly clearanceError = computed(() => (this.clearance() < 0 ? 'Cannot be negative.' : ''));
  readonly valid = computed(
    () =>
      [this.copper(), this.drill(), this.clearance()].every(Number.isFinite) &&
      !this.copperError() && !this.drillError() && !this.clearanceError() &&
      !!this.net() && this.own.valid(),
  );

  /** What is selected in KiCad that the tool uses; null while unknown. */
  readonly selection = signal<string[] | null>(null);
  readonly board = signal<BoardDrawing | null>(null);
  readonly plan = signal<Plan>(NO_PLAN);
  readonly updating = signal(false);
  /** The last preview could not be read; the plan has the reason. */
  readonly failed = signal(false);
  readonly zoom = new ZoomView();
  private readonly selectionKey = computed(() => this.selection()?.join() ?? null);
  private wanted: 'board' | 'plan' | null = null;
  private previewId = '';
  private slow = false;

  readonly loader = boardLoader(async (bridge) => {
    const { nets, options } = await bridge.call<{ nets: string[]; options: ViaValues & T }>(this.toolId, 'defaults');
    this.nets.set(nets);
    this.net.set(options.net);
    this.copper.set(options.copper);
    this.drill.set(options.drill);
    this.clearance.set(options.clearance);
    this.refill.set(options.refill);
    this.cross.set(options.cross);
    this.own.write(options);
    this.job.dismiss();
    this.board.set(null);
    this.plan.set(NO_PLAN);
    this.failed.set(false);
    this.zoom.fit();
    this.refresh('board');
  });

  constructor(
    readonly toolId: string,
    private readonly own: OwnOptions<T>,
  ) {
    const onFocus = () => {
      void this.refreshNets();
      this.refreshAfterEdit();
    };
    window.addEventListener('focus', onFocus);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('focus', onFocus));

    pollWhileVisible(
      async () => {
        if (this.view() !== 'place' || this.job.state().kind === 'running') return;
        const selection = await this.bridge.call<string[]>(this.toolId, 'selection');
        if (selection.join() !== this.selectionKey()) this.selection.set(selection);
      },
      () => this.refreshAfterEdit(),
    );
    effect(() => {
      this.selectionKey();
      untracked(() => {
        this.zoom.fit();
        this.refresh('plan');
      });
    });
    effect(() => {
      if (this.view() === 'place' && this.loader.ready()) untracked(() => this.refreshAfterEdit());
    });
    effect((onCleanup) => {
      this.values();
      const timer = setTimeout(() => this.refresh('plan'), TYPING_MS);
      onCleanup(() => clearTimeout(timer));
    });
  }

  async place<R extends ViaResult>(describe: (result: R) => Outcome): Promise<void> {
    void this.bridge.cancel(this.previewId);
    await this.job.run('Reading the board...', async (job) =>
      describe(await this.bridge.call<R>(this.toolId, 'apply', { options: this.values() }, job)),
    );
    this.refresh('board');
  }

  reload(): void {
    this.job.dismiss();
    this.refresh('board');
  }

  private values(): ViaValues & T {
    return {
      copper: this.copper(),
      drill: this.drill(),
      clearance: this.clearance(),
      refill: this.refill(),
      cross: this.cross(),
      net: this.net(),
      ...this.own.read(),
    };
  }

  /** The board may have changed in KiCad while this screen was not being looked at. */
  private refreshAfterEdit(): void {
    this.refresh(this.slow && this.board() ? 'plan' : 'board');
  }

  /** 'board' reads the board again; 'plan' only the selection and the options. */
  private refresh(what: 'board' | 'plan'): void {
    if (this.wanted !== 'board') this.wanted = what;
    if (this.previewId) void this.bridge.cancel(this.previewId);
    else void this.preview();
  }

  /** One request at a time: whatever changes meanwhile is requested when it finishes. */
  private async preview(): Promise<void> {
    while (this.wanted && this.loader.ready() && this.view() === 'place' && this.job.state().kind !== 'running') {
      const reload = this.wanted === 'board';
      this.wanted = null;
      this.previewId = `preview-${nextId++}`;
      this.updating.set(true);
      const started = performance.now();
      const args = { net: this.net(), options: this.valid() ? this.values() : null, reload };
      try {
        const { board, ...plan } = await this.bridge.call<Plan & { board: BoardDrawing | null }>(
          this.toolId, 'preview', args, this.previewId,
        );
        if (board) {
          this.board.set(board);
          this.slow = performance.now() - started > SLOW_READ_MS;
        }
        // What was requested meanwhile replaces this plan, which may have stopped halfway.
        if (!this.wanted) this.show(plan);
        this.failed.set(false);
      } catch (error) {
        if (this.wanted || this.job.state().kind === 'running') continue;
        this.plan.set({ ...NO_PLAN, problem: messageOf(error) });
        this.failed.set(true);
        // The old drawing would hide what has just changed on the board.
        if (reload) this.board.set(null);
      }
    }
    this.previewId = '';
    this.updating.set(false);
  }

  private show(plan: Plan): void {
    this.plan.set(plan);
    const [x0, y0, x1, y1] = plan.focus ?? this.board()?.bounds ?? [0, 0, 100, 75];
    const margin = plan.focus ? FOCUS_MARGIN_MM : 0;
    this.zoom.show([x0 - margin, y0 - margin, x1 + margin, y1 + margin]);
  }

  /** The net may have been created in KiCad with the window open. */
  private async refreshNets(): Promise<void> {
    if (!this.loader.ready() || this.job.state().kind === 'running') return;
    await this.bridge.call<string[]>(this.toolId, 'nets').then(
      (nets) => this.nets.set(nets),
      () => undefined,
    );
  }
}

/** Result message; `notes` is what belongs to each tool. */
export function describeVias(result: ViaResult, title: string, notes: string[], noneFit: string): Outcome {
  if (result.cancelled) return { title: 'Cancelled', detail: 'The board was not changed.', tone: 'warn' };
  if (!result.placed) {
    const reason = result.skipped_inner_zones ? INNER_ZONES_BLOCK : noneFit;
    return { title: 'No vias placed', detail: [...notes, reason].filter(Boolean).join('\n'), tone: 'warn' };
  }
  const lines = [...notes];
  if (result.skipped_inner_zones)
    lines.push(`Skipped because of inner planes of other nets: ${result.skipped_inner_zones}.`);
  if (result.group_error) lines.push(`The vias were placed but not grouped: ${result.group_error}`);
  if (result.refill_error) lines.push(`Zones were not refilled: ${result.refill_error} Press B in KiCad to refill them.`);
  else if (!result.refilled) lines.push('Press B in KiCad to refill the zones around the new vias.');
  const steps = 1 + (result.group_error ? 0 : 1) + (result.refilled ? 1 : 0);
  lines.push(`To undo, press Ctrl+Z in KiCad ${['once', 'twice', 'three times'][steps - 1]}.`);
  return { title, detail: lines.join('\n'), tone: result.group_error || result.refill_error ? 'warn' : 'ok' };
}
