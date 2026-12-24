import { signal } from '@angular/core';

import { Bridge, messageOf } from './bridge';

export type Tone = 'ok' | 'warn' | 'error';

export interface Outcome {
  title: string;
  detail?: string;
  tone?: Tone;
}

export type JobState =
  | { kind: 'idle' }
  | { kind: 'running'; step: string; canCancel: boolean }
  | { kind: 'done'; tone: Tone; title: string; detail?: string };

/** Operations under way. What reads the board on its own waits for them. */
export const runningJobs = signal(0);
/** The board may have changed. `tool` is the only one it matters to, or '' for all. */
export const boardChange = signal({ tool: '' });

const PROGRESS_MS = 150;
let nextId = 0;

/** An operation against KiCad and what is shown about it. */
export class Job {
  readonly state = signal<JobState>({ kind: 'idle' });
  private id = '';

  constructor(private readonly bridge: Bridge) {}

  /** `work` gets the id to pass to Bridge.call; if it returns null, no message is left. */
  async run(step: string, work: (job: string) => Promise<Outcome | null>): Promise<void> {
    if (this.state().kind === 'running') return;
    const id = (this.id = `job-${nextId++}`);
    this.state.set({ kind: 'running', step, canCancel: false });
    runningJobs.update((count) => count + 1);
    const timer = setInterval(() => this.follow(id), PROGRESS_MS);
    try {
      const outcome = await work(id);
      this.state.set(outcome ? { kind: 'done', tone: 'ok', ...outcome } : { kind: 'idle' });
    } catch (error) {
      this.state.set({ kind: 'done', tone: 'error', title: messageOf(error) });
    } finally {
      clearInterval(timer);
      this.id = '';
      runningJobs.update((count) => count - 1);
      boardChange.set({ tool: '' });
    }
  }

  show(outcome: Outcome): void {
    this.state.set({ kind: 'done', tone: 'ok', ...outcome });
  }

  cancel(): void {
    this.state.update((s) => (s.kind === 'running' ? { ...s, step: 'Cancelling...', canCancel: false } : s));
    void this.bridge.cancel(this.id);
  }

  /** Clears the previous result when the options change. */
  dismiss(): void {
    if (this.state().kind === 'done') this.state.set({ kind: 'idle' });
  }

  private async follow(id: string): Promise<void> {
    const progress = await this.bridge.progress(id).catch(() => null);
    const state = this.state();
    if (!progress?.step || this.id !== id || state.kind !== 'running' || state.step === 'Cancelling...') return;
    this.state.set({ kind: 'running', ...progress });
  }
}
