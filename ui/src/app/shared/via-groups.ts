import { Component, ElementRef, inject, input, linkedSignal, OnDestroy, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, NavigationStart, Router } from '@angular/router';

import { onBoard } from '../core/board';
import { messageOf } from '../core/bridge';
import { ViaSession } from './via-session';

interface ViaGroup {
  id: string;
  name: string;
  net: string;
  vias: number;
  /** Seconds since 1970; 0 if the group name has no date. */
  created: number;
}

@Component({
  selector: 'app-via-groups',
  templateUrl: './via-groups.html',
  styleUrl: './via-groups.css',
})
export class ViaGroups implements OnDestroy {
  readonly session = input.required<ViaSession<any>>();

  protected readonly groups = signal<ViaGroup[] | null>(null);
  protected readonly selected = signal('');
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly confirming = linkedSignal<string, string>({
    source: this.selected,
    computation: (selected, previous) => (previous?.value === selected ? selected : ''),
  });

  constructor() {
    onBoard(() => void this.load());
    const element: HTMLElement = inject(ElementRef).nativeElement;
    inject(Router).events.pipe(takeUntilDestroyed()).subscribe((event) => {
      // The screen is kept when switching tools, but the highlight in KiCad is not.
      if (event instanceof NavigationStart) this.deselect();
      if (event instanceof NavigationEnd && element.isConnected) void this.load();
    });
  }

  ngOnDestroy(): void {
    this.deselect();
  }

  protected load(): Promise<void> {
    return this.work(async () => this.groups.set(await this.call<ViaGroup[]>('groups')));
  }

  protected async select(group: ViaGroup): Promise<void> {
    if (this.selected() === group.id || this.busy()) return;
    this.selected.set(group.id);
    await this.work(() => this.call('highlight_group', { group_id: group.id }));
  }

  protected async remove(group: ViaGroup): Promise<void> {
    await this.work(async () => {
      const deleted = await this.call<number>('delete_group', { group_id: group.id });
      this.selected.set('');
      this.groups.update((groups) => groups!.filter((g) => g !== group));
      this.session().job.show({
        title: `${deleted} vias deleted`,
        detail: 'Press B in KiCad to refill the zones. Ctrl+Z brings the vias back.',
      });
    });
  }

  protected date(group: ViaGroup): string {
    // The Swedish format is YYYY-MM-DD HH:MM.
    return group.created
      ? new Date(group.created * 1000).toLocaleString('sv-SE', { dateStyle: 'short', timeStyle: 'short' })
      : '';
  }

  private deselect(): void {
    if (!this.selected()) return;
    this.selected.set('');
    void this.call('clear_highlight').catch(() => undefined);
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
      this.selected.set('');
      this.groups.set(await this.call<ViaGroup[]>('groups').catch(() => this.groups()));
    } finally {
      this.busy.set(false);
    }
  }
}
