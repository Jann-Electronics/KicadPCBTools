import { computed, DestroyRef, effect, inject, signal, untracked } from '@angular/core';

import { BoardSelection } from '../core/board-selection';
import { Bridge, messageOf } from '../core/bridge';
import { Point } from '../core/geometry';
import { boardChange, Job, Outcome } from '../core/job';
import { boardLoader } from '../core/loader';
import { pollWhileVisible } from '../core/poll';
import { Refill } from '../core/refill';
import { ZoomView } from '../core/zoom-view';
import { BoardDrawing, SideStroke } from './board-copper';

export interface ViaResult {
  placed: number;
  skipped: number;
  /** What keeps every via out, if the user can change it. */
  reason: string;
  cancelled: boolean;
  group_error: string;
  refilled: boolean;
  refill_error: string;
  settings_error: string;
}

interface ViaValues {
  copper: number;
  drill: number;
  /** Added to the clearance of the board. */
  extraClearance: number;
  net: string;
}

export interface ViaGroup {
  id: string;
  name: string;
  net: string;
  vias: number;
  /** Seconds since 1970; 0 if the group name has no date. */
  created: number;
  copper: number;
  /** What it was made with, as far as it is known. Only in the tools that can edit a group. */
  options?: Partial<ViaValues> & Record<string, unknown>;
}

/** A copper zone, for the lists of the options panel. */
export interface ZoneRow {
  id: string;
  name: string;
  net: string;
  layers: string[];
  size: number[];
  /** Filled area in mm2, all its layers together. */
  copper: number;
  /** New vias in it. In a zone of another net, the ones it keeps out or that go through it. */
  vias?: number;
  /** Why it gets no vias, and what to do about it. */
  problem?: string;
  advice?: string;
  /** It gets no vias because it already has them. */
  done?: boolean;
  /** Its vias would connect nothing, but they can be placed anyway. */
  oneLayer?: boolean;
}

interface Plan {
  vias: Point[];
  skipped: number;
  reason: string;
  /** Why it cannot be calculated with these options. */
  problem: string;
  route: SideStroke[];
  arrows: string;
  zones: string[];
  focus: number[] | null;
  targets?: ZoneRow[];
  inTheWay?: ZoneRow[];
  /** Vias that will be placed but are not connected yet. */
  loose?: { count: number; advice: string } | null;
  /** Tracks of the group being edited that are no longer on the board. */
  missing?: number;
  /** What the board asks for, in mm: the clearance, and the gap to the tracks. */
  clearance?: number;
  minGap?: number;
  /** From the edge of the zones to the vias. */
  minEdge?: number;
  /** Copper zones of each net. */
  netZones?: Record<string, number>;
  /** Why spots are skipped. */
  skips?: { count: number; text: string }[];
}

/** What belongs to each tool inside the options. */
interface OwnOptions<T> {
  read: () => T;
  write: (options: T) => void;
  valid: () => boolean;
  /** Forgets what belongs to the zones of the old net. */
  netChanged?: () => void;
}

const NO_PLAN: Plan = {
  vias: [], skipped: 0, reason: '', problem: '', route: [], arrows: '', zones: [], focus: null,
};
const TYPING_MS = 250;
const FOCUS_MARGIN_MM = 2;
// A board that takes longer is read again only with the button: while it reads, KiCad does nothing else.
const SLOW_READ_MS = 1500;
let nextId = 0;

/** What the screens that place vias share. T is the options of each one. */
export class ViaSession<T extends object> {
  readonly bridge = inject(Bridge);
  readonly job = new Job(this.bridge);

  readonly copper = signal(0.45);
  readonly drill = signal(0.2);
  readonly extraClearance = signal(0);
  private readonly refill = inject(Refill);
  readonly net = signal('');
  readonly nets = signal<string[]>([]);

  readonly copperError = computed(() => (this.copper() <= 0 ? 'Must be greater than 0.' : ''));
  readonly drillError = computed(() => {
    if (this.drill() <= 0) return 'Must be greater than 0.';
    return this.drill() >= this.copper() ? 'The drill must be smaller than the copper.' : '';
  });
  readonly clearanceError = computed(() => (this.extraClearance() < 0 ? 'Cannot be negative.' : ''));
  readonly valid = computed(
    () =>
      [this.copper(), this.drill(), this.extraClearance()].every(Number.isFinite) &&
      !this.copperError() && !this.drillError() && !this.clearanceError() &&
      !!this.net() && this.own.valid(),
  );

  /** The closest two new vias can be, in mm. */
  readonly minPitch = computed(() => +(this.copper() + (this.plan().clearance ?? 0)).toFixed(3));

  /** What is selected in KiCad that the tool uses; null while unknown. */
  readonly selection = computed(() => this.inKiCad.ids());
  readonly board = signal<BoardDrawing | null>(null);
  readonly plan = signal<Plan>(NO_PLAN);
  readonly updating = signal(false);
  /** The last preview could not be read; the plan has the reason. */
  readonly failed = signal(false);
  readonly zoom = new ZoomView();
  /** The group whose values are in the panel; its vias are replaced instead of adding more. */
  readonly editing = signal<ViaGroup | null>(null);
  /** The vias of the group chosen in the list. */
  readonly chosen = signal<{ points: Point[]; size: number } | null>(null);
  /** Zone under the pointer in the lists. */
  readonly hovered = signal('');
  /** Changes when the groups of the board have to be read again. */
  readonly groupsVersion = signal(0);
  private beforeEditing: (ViaValues & T) | null = null;
  private readonly inKiCad: BoardSelection;
  private readonly selectionKey = computed(() => this.selection()?.join() ?? null);
  /** The last one made in the preview, which must not move the view. */
  private pickedKey: string | null = null;
  private wanted: 'board' | 'plan' | null = null;
  private previewId = '';
  private slow = false;

  readonly loader = boardLoader(async (bridge) => {
    const { nets, options } = await bridge.call<{ nets: string[]; options: ViaValues & T }>(this.toolId, 'defaults');
    this.nets.set(nets);
    this.write(options);
    this.editing.set(null);
    this.beforeEditing = null;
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
    this.inKiCad = new BoardSelection(toolId, this.bridge, this.job);
    const onFocus = () => {
      void this.refreshNets();
      this.refreshAfterEdit();
    };
    window.addEventListener('focus', onFocus);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('focus', onFocus));

    pollWhileVisible(
      () => this.inKiCad.read(),
      () => this.refreshAfterEdit(),
    );
    effect(() => {
      const key = this.selectionKey();
      untracked(() => {
        if (key !== this.pickedKey) this.zoom.fit();
        this.pickedKey = null;
        this.refresh('plan');
      });
    });
    effect(() => {
      if (this.loader.ready()) untracked(() => this.refreshAfterEdit());
    });
    effect((onCleanup) => {
      this.values();
      const timer = setTimeout(() => this.refresh('plan'), TYPING_MS);
      onCleanup(() => clearTimeout(timer));
    });
  }

  /** Selects these in KiCad, and nothing else. Only in the tools with the 'select' command. */
  select(ids: readonly string[]): boolean {
    const before = this.selectionKey();
    if (!this.inKiCad.select(ids)) return false;
    this.zoom.go(this.zoom.view());
    if (this.selectionKey() !== before) this.pickedKey = this.selectionKey();
    return true;
  }

  pitchError(pitch: number): string {
    return pitch < this.minPitch() - 1e-9 ? `Use at least ${this.minPitch()} mm: the via plus the clearance of the board.` : '';
  }

  /** Zones of other nets that keep vias out, except the ones they can cross. */
  blocking(crossed: string[]): string[] {
    return (this.plan().inTheWay ?? []).filter((zone) => zone.vias && !crossed.includes(zone.id)).map((zone) => zone.id);
  }

  chooseNet(name: string): void {
    this.net.set(name);
    this.own.netChanged?.();
  }

  async place<R extends ViaResult>(describe: (result: R) => Outcome): Promise<void> {
    void this.bridge.cancel(this.previewId);
    await this.job.run('Reading the board...', async (job) => {
      await this.inKiCad.settled();
      const args = { options: this.values(), replaced: this.editing()?.id ?? '' };
      const result = await this.bridge.call<R>(this.toolId, 'apply', args, job);
      if (result.placed) this.stopEditing();
      return describe(result);
    });
    this.boardChanged();
  }

  /** The tool itself changed the board. */
  boardChanged(): void {
    this.groupsVersion.update((version) => version + 1);
    boardChange.set({ tool: '' });
    this.refresh('board');
  }

  /** What is not known about the group stays as it is in the panel. */
  edit(group: ViaGroup): void {
    this.job.dismiss();
    this.beforeEditing ??= this.values();
    this.editing.set(group);
    this.write({ ...this.values(), ...group.options } as ViaValues & T);
    this.refresh('plan');
  }

  cancelEdit(): void {
    if (this.beforeEditing) this.write(this.beforeEditing);
    this.stopEditing();
    this.refresh('plan');
  }

  private stopEditing(): void {
    this.editing.set(null);
    this.beforeEditing = null;
  }

  private write(options: ViaValues & T): void {
    this.net.set(options.net);
    this.copper.set(options.copper);
    this.drill.set(options.drill);
    this.extraClearance.set(options.extraClearance);
    this.own.write(options);
  }

  reload(): void {
    this.job.dismiss();
    this.refresh('board');
  }

  private values(): ViaValues & T {
    return {
      copper: this.copper(),
      drill: this.drill(),
      extraClearance: this.extraClearance(),
      refill: this.refill.mode(),
      net: this.net(),
      ...this.own.read(),
    } as ViaValues & T;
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
    while (this.wanted && this.loader.ready() && this.job.state().kind !== 'running') {
      const reload = this.wanted === 'board';
      this.wanted = null;
      this.previewId = `preview-${nextId++}`;
      this.updating.set(true);
      await this.inKiCad.settled();
      const started = performance.now();
      const args = {
        net: this.net(), options: this.valid() ? this.values() : null, reload, replaced: this.editing()?.id ?? '',
      };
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
    const all = this.board()?.bounds ?? [0, 0, 100, 75];
    const [x0, y0, x1, y1] = plan.focus ?? all;
    const margin = plan.focus ? FOCUS_MARGIN_MM : 0;
    this.zoom.show([x0 - margin, y0 - margin, x1 + margin, y1 + margin], all);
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
export function describeVias(result: ViaResult, title: string, notes: string[]): Outcome {
  if (result.cancelled) return { title: 'Cancelled', detail: 'The board was not changed.', tone: 'warn' };
  if (!result.placed) {
    return { title: 'No vias placed', detail: [...notes, result.reason].filter(Boolean).join('\n'), tone: 'warn' };
  }
  const lines = [...notes];
  if (result.group_error) lines.push(`The vias were placed but not grouped: ${result.group_error}`);
  if (result.settings_error) lines.push(`The options of the group were not saved, so editing it will not bring them all back: ${result.settings_error}`);
  if (result.refill_error) lines.push(`Zones were not refilled: ${result.refill_error} Press B in KiCad to refill them.`);
  else if (!result.refilled) lines.push('Press B in KiCad to refill the zones around the new vias.');
  const steps = 1 + (result.group_error ? 0 : 1) + (result.refilled ? 1 : 0);
  lines.push(`To undo, press Ctrl+Z in KiCad ${['once', 'twice', 'three times'][steps - 1]}.`);
  return { title, detail: lines.join('\n'), tone: result.group_error || result.refill_error ? 'warn' : 'ok' };
}
