import { computed, signal } from '@angular/core';

const MERGE_MS = 1000;
const LIMIT = 200;

/**
 * Previous states for undo. Consecutive changes with the same `key` count as one
 * if no more than `patience` milliseconds pass between them.
 */
export class History<T> {
  private readonly past = signal<readonly T[]>([]);
  private readonly future = signal<readonly T[]>([]);
  private readonly present;
  readonly state;
  readonly canUndo = computed(() => this.past().length > 0);
  readonly canRedo = computed(() => this.future().length > 0);
  private lastKey = '';
  private lastTime = 0;

  constructor(initial: T) {
    this.present = signal(initial);
    this.state = this.present.asReadonly();
  }

  change(next: T, key = '', patience = MERGE_MS): void {
    const now = performance.now();
    if (!key || key !== this.lastKey || now - this.lastTime > patience) {
      this.past.update((past) => [...past.slice(1 - LIMIT), this.present()]);
    }
    this.lastKey = key;
    this.lastTime = now;
    this.future.set([]);
    this.present.set(next);
  }

  /** Changes what is seen without adding a step. With 'goesOn', the next change can still be part of the last step. */
  amend(state: T, goesOn = false): void {
    this.present.set(state);
    if (!goesOn) this.lastKey = '';
  }

  reset(state: T): void {
    this.past.set([]);
    this.future.set([]);
    this.present.set(state);
    this.lastKey = '';
  }

  undo(): void {
    const previous = this.past().at(-1);
    if (previous === undefined) return;
    this.past.update((past) => past.slice(0, -1));
    this.future.update((future) => [this.present(), ...future]);
    this.present.set(previous);
    this.lastKey = '';
  }

  redo(): void {
    const [next, ...rest] = this.future();
    if (next === undefined) return;
    this.future.set(rest);
    this.past.update((past) => [...past, this.present()]);
    this.present.set(next);
    this.lastKey = '';
  }
}
