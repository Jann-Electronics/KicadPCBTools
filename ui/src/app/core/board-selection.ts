import { computed, signal } from '@angular/core';

import { Bridge } from './bridge';
import { Job } from './job';

/** What is selected in KiCad, which can also be changed from here. The tool must have 'selection' and, to change it, 'select'. */
export class BoardSelection {
  /** Sorted; null while unknown. */
  readonly ids = signal<string[] | null>(null);
  readonly selectedIds = computed(() => new Set(this.ids()));
  /** What was asked from here and KiCad may not have yet. */
  private pending: Promise<void> = Promise.resolve();
  private asked = 0;

  constructor(private readonly tool: string, private readonly bridge: Bridge, private readonly job: Job) {}

  async read(): Promise<void> {
    if (this.job.state().kind === 'running') return;
    await this.pending;
    const { asked } = this;
    const ids = [...(await this.bridge.call<string[]>(this.tool, 'selection'))].sort();
    // It was read before the last change from here.
    if (asked !== this.asked) return;
    if (ids.join() !== this.ids()?.join()) this.ids.set(ids);
  }

  /** Selects these in KiCad, and nothing else. Returns whether it was asked. */
  select(ids: readonly string[]): boolean {
    const wanted = [...new Set(ids)].sort();
    if (this.job.state().kind === 'running' || (!wanted.length && !this.ids()?.length)) return false;
    this.job.dismiss();
    this.asked++;
    this.ids.set(wanted);
    // If KiCad refuses, the next read brings what is selected there.
    this.pending = this.pending.then(() => this.bridge.call<void>(this.tool, 'select', { ids: wanted })).catch(() => undefined);
    return true;
  }

  /** Until KiCad has what was selected from here. */
  settled(): Promise<void> {
    return this.pending;
  }
}
