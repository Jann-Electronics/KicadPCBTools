import { Component, DestroyRef, effect, ElementRef, inject, input, linkedSignal, OnDestroy, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, NavigationStart, Router } from '@angular/router';

import { onBoard } from '../core/board';
import { messageOf } from '../core/bridge';
import { Point } from '../core/geometry';
import { GroupReview, viaFindings } from './via-review';
import { ViaGroup, ViaSession } from './via-session';

@Component({
  selector: 'app-via-groups',
  templateUrl: './via-groups.html',
  styleUrl: './via-groups.css',
})
export class ViaGroups implements OnDestroy {
  readonly session = input.required<ViaSession<any>>();

  protected readonly groups = signal<ViaGroup[] | null>(null);
  /** What is wrong with each group, by its id. */
  protected readonly problems = signal<Readonly<Record<string, string>>>({});
  protected readonly selected = signal('');
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly confirming = linkedSignal<string, string>({
    source: this.selected,
    computation: (selected, previous) => (previous?.value === selected ? selected : ''),
  });

  constructor() {
    onBoard(() => void this.load());
    effect(() => {
      if (this.session().groupsVersion()) untracked(() => void this.load());
    });
    let wasEditing = false;
    effect(() => {
      const editing = !!this.session().editing();
      if (wasEditing && !editing) untracked(() => this.deselect());
      wasEditing = editing;
    });
    const element: HTMLElement = inject(ElementRef).nativeElement;
    const onFocus = () => {
      if (element.isConnected && this.groups() && !this.busy()) void this.review();
    };
    window.addEventListener('focus', onFocus);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('focus', onFocus));
    inject(Router).events.pipe(takeUntilDestroyed()).subscribe((event) => {
      // The screen is kept when switching tools, but the highlight in KiCad is not.
      if (event instanceof NavigationStart) this.deselect();
      if (event instanceof NavigationEnd && element.isConnected) void this.load();
    });
  }

  ngOnDestroy(): void {
    this.deselect();
  }

  protected async load(): Promise<void> {
    await this.work(async () => {
      const groups = await this.call<ViaGroup[]>('groups');
      this.groups.set(groups);
      if (!groups.some((g) => g.id === this.selected())) this.forget();
    });
    await this.review();
  }

  private async review(): Promise<void> {
    // Only a warning: if it cannot be read, there is none.
    const rows = await this.call<GroupReview[]>('review').catch(() => []);
    this.problems.set(Object.fromEntries((rows ?? []).map((row) => [row.id, viaFindings([row]).map(({ text }) => text).join(' ')])));
  }

  /** While a group is edited, the preview shows its vias and no others. */
  protected toggle(group: ViaGroup): void {
    if (this.session().editing() || this.busy()) return;
    if (this.selected() === group.id) this.deselect();
    else void this.select(group);
  }

  private async select(group: ViaGroup): Promise<void> {
    if (this.selected() === group.id || this.busy()) return;
    this.selected.set(group.id);
    await this.work(async () => {
      const points = await this.call<Point[]>('highlight_group', { group_id: group.id });
      this.session().chosen.set({ points, size: group.copper });
    });
  }

  protected async edit(group: ViaGroup): Promise<void> {
    await this.select(group);
    if (this.selected() === group.id) this.session().edit(group);
  }

  protected startNew(): void {
    if (this.session().editing()) this.session().cancelEdit();
    this.deselect();
  }

  protected async remove(group: ViaGroup): Promise<void> {
    await this.work(async () => {
      const deleted = await this.call<number>('delete_group', { group_id: group.id });
      if (this.session().editing()?.id === group.id) this.session().cancelEdit();
      this.forget();
      this.session().job.show({
        title: `${deleted} vias deleted`,
        detail: 'Press B in KiCad to refill the zones. Ctrl+Z brings the vias back.',
      });
      this.session().boardChanged();
    });
  }

  protected spacing(group: ViaGroup): string {
    const mm = group.options?.['grid'] ?? group.options?.['pitch'];
    return mm ? `, ${mm} mm` : '';
  }

  protected date(group: ViaGroup): string {
    // The Swedish format is YYYY-MM-DD HH:MM.
    return group.created
      ? new Date(group.created * 1000).toLocaleString('sv-SE', { dateStyle: 'short', timeStyle: 'short' })
      : '';
  }

  private deselect(): void {
    if (!this.selected()) return;
    this.forget();
    void this.call('clear_highlight').catch(() => undefined);
  }

  private forget(): void {
    this.selected.set('');
    this.session().chosen.set(null);
  }

  private call<T = void>(command: string, args = {}): Promise<T> {
    return this.session().bridge.call<T>(this.session().toolId, command, args);
  }

  /** If it fails, the list is read again: usually the group no longer exists. */
  private async work(action: () => Promise<unknown>): Promise<void> {
    this.error.set('');
    this.busy.set(true);
    try {
      await action();
    } catch (error) {
      this.error.set(messageOf(error));
      this.forget();
      this.groups.set(await this.call<ViaGroup[]>('groups').catch(() => this.groups()));
    } finally {
      this.busy.set(false);
    }
  }
}
