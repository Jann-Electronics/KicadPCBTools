import { computed, DestroyRef, inject, linkedSignal, signal } from '@angular/core';

import { Bridge } from './bridge';
import { Job } from './job';
import { pollWhileVisible } from './poll';

export type Scope = 'all' | 'selection';

/** Components a tool applies to: all of them, or the ones selected in KiCad. */
export class ComponentScope {
  private readonly selection = signal<string[]>([]);
  private readonly userChose = signal(false);
  readonly selectedIds = computed(() => new Set(this.selection()));
  readonly selectedCount = computed(() => this.selection().length);
  /** A new selection switches to "selection", but losing it never widens the scope by itself. */
  readonly value = linkedSignal<number, Scope>({
    source: this.selectedCount,
    computation: (count, previous) => (count > 0 && !this.userChose() ? 'selection' : (previous?.value ?? 'all')),
  });

  /** `onReturn` reads the board again. Only in the constructor or the fields of a component. The tool must have the 'selection' poll. */
  constructor(tool: string, bridge: Bridge, job: Job, onReturn: () => void) {
    pollWhileVisible(async () => {
      if (job.state().kind === 'running') return;
      const selection = await bridge.call<string[]>(tool, 'selection');
      if (selection.join() !== this.selection().join()) this.selection.set(selection);
    }, onReturn);
    // A Ctrl+Z or a library update in KiCad changes the board without notice.
    window.addEventListener('focus', onReturn);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('focus', onReturn));
  }

  choose(scope: Scope): void {
    this.userChose.set(true);
    this.value.set(scope);
  }

  includes(id: string): boolean {
    return this.value() === 'all' || this.selectedIds().has(id);
  }
}
