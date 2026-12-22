import { Component, computed, DestroyRef, inject, signal } from '@angular/core';

import { Bridge, messageOf } from '../../core/bridge';
import { Job } from '../../core/job';
import { boardLoader } from '../../core/loader';
import { ZoomView } from '../../core/zoom-view';
import { JobStatus } from '../../shared/job-status';
import { NumberField } from '../../shared/number-field';
import { Option, Segmented } from '../../shared/segmented';
import { Split } from '../../shared/split';
import { ToolPage } from '../../shared/tool-page';
import { CENTER, locate, padName, Target, targetsOf } from './anchor';
import { EMPTY, Pad, State, View } from './board-state';
import { BoardView } from './board-view';
import { angleFor, Facing, nearestLevel, normalize, notesFor, sameAngle, Side } from './turn';

const ID = 'board-rotate';
const naturally = new Intl.Collator('en', { numeric: true });

@Component({
  selector: 'app-board-rotate',
  imports: [BoardView, JobStatus, NumberField, Segmented, Split, ToolPage],
  templateUrl: './board-rotate.html',
  styleUrl: './board-rotate.css',
})
export class BoardRotate {
  protected readonly padName = padName;
  protected readonly facings: Option<Facing>[] = [
    { value: 'top', label: 'Top' },
    { value: 'right', label: 'Right' },
    { value: 'bottom', label: 'Bottom' },
    { value: 'left', label: 'Left' },
  ];
  private readonly bridge = inject(Bridge);
  protected readonly job = new Job(this.bridge);
  protected readonly busy = computed(() => this.job.state().kind === 'running');
  protected readonly zoom = new ZoomView();

  protected readonly state = signal<State>(EMPTY);
  /** Angle from home to bring the board to. NaN while the typed text is not a number. */
  protected readonly target = signal(0);
  protected readonly side = signal<Side | null>(null);
  protected readonly facing = signal<Facing>('top');
  private readonly chosen = signal<Target>({ id: CENTER, name: 'Board center', point: [0, 0] });
  protected readonly picking = signal(false);
  protected readonly viewName = signal('');
  protected readonly deleting = signal('');
  protected readonly saveError = signal('');
  protected readonly settingHome = signal(false);

  protected readonly loader = boardLoader(async () => {
    await this.reread();
    this.zoom.fit();
    this.viewName.set('');
    this.deleting.set('');
    this.saveError.set('');
    this.settingHome.set(false);
    this.picking.set(false);
    this.job.dismiss();
  });

  protected readonly isHome = computed(() => sameAngle(this.state().angle, 0));
  protected readonly isValid = computed(() => Math.abs(this.target()) <= 360);
  protected readonly delta = computed(() => (this.isValid() ? normalize(this.target() - this.state().angle) : 0));
  protected readonly isPending = computed(() => !sameAngle(this.delta(), 0));
  protected readonly isHoming = computed(() => this.isPending() && sameAngle(this.target(), 0));
  protected readonly targets = computed(() => targetsOf(this.state()));
  protected readonly fixedTargets = computed(() => this.targets().filter((t) => t.id && !t.component));
  protected readonly parts = computed(() => [...this.state().components].sort((a, b) => naturally.compare(a.name, b.name)));
  protected readonly anchor = computed(() => locate(this.chosen(), this.targets()));
  protected readonly views = computed(() => this.state().views.filter((v) => !sameAngle(v.angle, 0)));
  protected readonly canSaveView = computed(
    () =>
      !!this.state().folder &&
      this.isValid() &&
      ![0, ...this.views().map((v) => v.angle)].some((angle) => sameAngle(angle, this.target())),
  );
  protected readonly nameIsTaken = computed(() => this.views().some((v) => v.name === this.viewName().trim()));
  protected readonly notes = computed(() => notesFor(this.state().contents));
  /** Why this board cannot be turned, or ''. */
  protected readonly obstacle = computed(() => {
    const { folder, hasComponents, isClear, contents } = this.state();
    if (!folder) return 'Save the board in KiCad first: its home position is kept next to the project.';
    if (!hasComponents) return 'The board needs at least one component, to know later how much it is turned.';
    if (contents.tuningPatterns)
      return 'This board has length tuning patterns, and a plugin cannot turn them. In KiCad, select them and use Ungroup: the tracks stay, but they can no longer be tuned as a pattern.';
    if (contents.tiltedTextBoxes)
      return 'This board has tilted text boxes, and KiCad would break them. Set their angle to 0° or 90° first.';
    if (!isClear) return 'The components do not agree on how much the board is turned. Set the current position as home.';
    return '';
  });

  constructor() {
    // A Ctrl+Z in KiCad changes the angle: when coming back to this window the board must be read again.
    const refresh = () => void this.refresh();
    window.addEventListener('focus', refresh);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('focus', refresh));
  }

  protected pick(side: Side): void {
    if (this.busy()) return;
    this.side.set(side);
    this.face(nearestLevel(side));
  }

  protected face(facing: Facing): void {
    this.job.dismiss();
    this.facing.set(facing);
    this.target.set(angleFor(this.side()!, facing, this.state().angle));
  }

  protected turnAround(target: Target): void {
    this.job.dismiss();
    this.chosen.set(target);
  }

  protected turnAroundId(id: string): void {
    this.picking.set(false);
    this.turnAround(this.targets().find((t) => t.id === id)!);
  }

  protected padsOf(component: string): Pad[] {
    return this.state()
      .pads.filter((p) => p.component === component)
      .sort((a, b) => naturally.compare(a.number, b.number));
  }

  protected valueOf(event: Event): string {
    return (event.target as HTMLSelectElement).value;
  }

  protected coordinate(value: number): number {
    return +value.toFixed(3);
  }

  /** An angle chosen without going through a side of the board. */
  protected aim(angle: number): void {
    this.job.dismiss();
    this.side.set(null);
    this.target.set(angle);
  }

  protected turn(angle = this.target()): void {
    void this.job.run('Turning the board...', async (job) => {
      await this.bridge.call(ID, 'turn', { angle, around: this.anchor().point }, job);
      await this.reread();
      return {
        title: this.isHome() ? 'The board is back home' : `The board is turned ${this.label(this.state().angle)}`,
        detail: 'Press Ctrl+Z in KiCad to undo.',
      };
    });
  }

  protected setHome(): void {
    this.settingHome.set(false);
    void this.job.run('Saving the home position...', async (job) => {
      await this.bridge.call(ID, 'set_home', {}, job);
      await this.reread();
      return { title: 'This is now the home position' };
    });
  }

  protected reload(): void {
    void this.job.run('Reading the board...', async () => {
      await this.reread();
      return null;
    });
  }

  protected saveView(event: Event): void {
    event.preventDefault();
    const name = this.viewName().trim();
    if (!name || !this.canSaveView()) return;
    const view = { name, angle: this.target() };
    const { views } = this.state();
    const known = this.views().find((v) => v.name === name);
    void this.saveViews(known ? views.map((v) => (v === known ? view : v)) : [...views, view]);
  }

  protected deleteView(view: View): void {
    this.deleting.set('');
    void this.saveViews(this.state().views.filter((v) => v !== view));
  }

  protected isAimedAt(angle: number): boolean {
    return sameAngle(this.target(), angle);
  }

  protected label(angle: number): string {
    return `${+normalize(angle).toFixed(2)}°`;
  }

  protected size(value: number): number {
    return +Math.abs(value).toFixed(2);
  }

  private read(): Promise<State> {
    return this.bridge.call<State>(ID, 'read');
  }

  private async refresh(): Promise<void> {
    if (this.busy() || !this.loader.ready()) return;
    const state = await this.read().catch(() => null);
    if (!state || this.busy()) return;
    const before = this.state();
    const picked = before.sides.indexOf(this.side()!);
    this.show(state);
    // With the board as it was, the choice still holds.
    if (sameAngle(state.angle, before.angle) && state.outline === before.outline) this.side.set(state.sides[picked] ?? null);
    else this.aim(state.angle);
  }

  private async reread(): Promise<void> {
    const state = await this.read();
    this.show(state);
    this.side.set(null);
    this.target.set(state.angle);
  }

  private show(state: State): void {
    this.picking.set(false);
    this.state.set(state);
  }

  private async saveViews(views: View[]): Promise<void> {
    try {
      await this.bridge.call(ID, 'save_views', { folder: this.state().folder, views });
      this.state.update((state) => ({ ...state, views }));
      this.viewName.set('');
      this.saveError.set('');
    } catch (error) {
      this.saveError.set(messageOf(error));
    }
  }
}
