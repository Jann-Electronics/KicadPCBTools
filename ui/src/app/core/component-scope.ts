import { computed, DestroyRef, inject, linkedSignal, signal } from '@angular/core';

import { BoardSelection } from './board-selection';
import { Bridge } from './bridge';
import { Job } from './job';
import { pollWhileVisible } from './poll';

export type Scope = 'all' | 'selection';

/** Components a tool applies to: all of them, or the ones selected in KiCad. */
export class ComponentScope {
  private readonly selection: BoardSelection;
  private readonly userChose = signal(false);
  readonly selectedIds = computed(() => this.selection.selectedIds());
  readonly selectedCount = computed(() => this.selectedIds().size);
  /** A new selection switches to "selection", but losing it never widens the scope by itself. */
  readonly value = linkedSignal<number, Scope>({
    source: this.selectedCount,
    computation: (count, previous) => (count > 0 && !this.userChose() ? 'selection' : (previous?.value ?? 'all')),
  });

  /** `onReturn` reads the board again. Only in the constructor or the fields of a component. The tool must have the 'selection' poll. */
  constructor(tool: string, bridge: Bridge, job: Job, onReturn: () => void) {
    this.selection = new BoardSelection(tool, bridge, job);
    pollWhileVisible(() => this.selection.read(), onReturn);
    // A Ctrl+Z or a library update in KiCad changes the board without notice.
    window.addEventListener('focus', onReturn);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('focus', onReturn));
  }

  choose(scope: Scope): void {
    this.userChose.set(true);
    this.value.set(scope);
  }

  /** Selects these in KiCad, and nothing else. */
  select(ids: readonly string[]): void {
    if (!this.selection.select(ids)) return;
    this.userChose.set(false);
    this.value.set('selection');
  }

  /** Until KiCad has what was selected from here. */
  settled(): Promise<void> {
    return this.selection.settled();
  }

  includes(id: string): boolean {
    return this.value() === 'all' || this.selectedIds().has(id);
  }
}
