import { Component, computed, inject, output, signal } from '@angular/core';
import { RouteReuseStrategy } from '@angular/router';

import { Bridge } from '../core/bridge';
import { Job, Outcome } from '../core/job';
import { KeepScreens } from '../core/keep-screens';
import { JobStatus } from '../shared/job-status';

interface Part {
  id: string;
  name: string;
  detail: string;
  /** This project already has one, and it would be lost. */
  replaces: boolean;
  error: string;
}

interface Found {
  folder: string;
  source: string;
  parts: Part[];
}

export interface Result {
  id: string;
  name: string;
  tool: string;
  done: string;
  error: string;
}

/** Brings the configuration of another project, choosing what. */
@Component({
  selector: 'app-import-project',
  imports: [JobStatus],
  template: `
    @if (found(); as found) {
      <h2>Import from {{ sourceName() }}</h2>
      <p class="hint path">{{ found.source }}</p>
      <ul>
        @for (part of found.parts; track part.id) {
          <li>
            <label class="check">
              <input
                type="checkbox"
                [checked]="chosen().has(part.id)"
                [disabled]="!!part.error || busy()"
                (change)="toggle(part.id, $any($event.target).checked)"
              />
              <span>
                {{ part.name }}
                @if (part.error) {
                  <span class="error">{{ part.error }}</span>
                } @else {
                  <span class="hint">{{ part.detail }}</span>
                  @if (part.replaces) {
                    <span class="warn">Replaces the one of this project.</span>
                  }
                }
              </span>
            </label>
          </li>
        }
      </ul>
      <p class="hint">Groups of vias and shields are not listed: they belong to the board where they were made.</p>
    }
    <div class="actions">
      <app-job-status [job]="job" />
      @if (found()) {
        <button type="button" class="btn" [disabled]="busy()" (click)="closed.emit()">Cancel</button>
        <button type="button" class="btn primary" [disabled]="busy() || !chosen().size" (click)="run()">Import {{ chosen().size || '' }}</button>
      } @else if (!busy()) {
        <button type="button" class="btn" (click)="closed.emit()">Close</button>
      }
    </div>
  `,
  styles: `
    :host { display: block; padding: 16px 20px; border: 1px solid var(--line); border-radius: 10px; }
    h2 { font-size: 1.1rem; }
    .path { max-width: none; overflow-wrap: anywhere; }
    ul { display: grid; gap: 10px; margin: 14px 0; padding: 0; list-style: none; }
    li .hint, li .warn, li .error { display: block; max-width: none; font-size: 13px; }
    .warn { color: var(--warn); }
    .error { color: var(--danger); white-space: pre-line; }
    .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
    ul ~ .actions { margin-top: 12px; }
  `,
})
export class ImportProject {
  readonly closed = output<void>();

  private readonly bridge = inject(Bridge);
  private readonly screens = inject(RouteReuseStrategy) as KeepScreens;
  protected readonly job = new Job(this.bridge);
  protected readonly busy = computed(() => this.job.state().kind === 'running');
  protected readonly found = signal<Found | null>(null);
  protected readonly chosen = signal<ReadonlySet<string>>(new Set());
  protected readonly sourceName = computed(() => this.found()?.source.split(/[\\/]/).filter(Boolean).at(-1) ?? '');

  constructor() {
    void this.job.run('Choose the folder of the other project...', async () => {
      const found = await this.bridge.call<Found | null>('import', 'find');
      if (!found) this.closed.emit();
      this.found.set(found);
      // What would replace something is left for the user to check.
      this.chosen.set(new Set(found?.parts.filter((part) => !part.error && !part.replaces).map((part) => part.id)));
      return null;
    });
  }

  protected toggle(id: string, on: boolean): void {
    this.chosen.update((chosen) => new Set(on ? [...chosen, id] : [...chosen].filter((other) => other !== id)));
  }

  protected run(): void {
    const { folder, source } = this.found()!;
    void this.job.run('Importing...', async () => {
      const results = await this.bridge.call<Result[]>('import', 'run', { folder, source, ids: [...this.chosen()] });
      for (const { tool, error } of results) if (!error) this.screens.forget(tool);
      this.found.set(null);
      return summarize(results);
    });
  }
}

export function summarize(results: Result[]): Outcome {
  const failed = results.filter((result) => result.error).length;
  return {
    title: failed ? `${results.length - failed} of ${results.length} imported` : 'Imported into this project',
    detail: results.map(({ name, done, error }) => `${name}: ${error || done}.`).join('\n'),
    tone: !failed ? 'ok' : failed < results.length ? 'warn' : 'error',
  };
}
