import { computed, effect, inject, Injectable, signal, untracked } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { filter } from 'rxjs';

import { Board } from './board';
import { Bridge, BridgeError } from './bridge';
import { boardChange, runningJobs } from './job';
import { TOOLS } from './tools';

/** Something a tool made that the board no longer agrees with. */
export interface Finding {
  text: string;
  /** What it is about. When it changes, a warning that was ignored shows again. */
  key: string;
  /** What else to do when it is ignored. */
  onIgnore?: () => void;
}

export interface Warning extends Finding {
  tool: string;
}

const SOON_MS = 400;
const BUSY_MS = 5000;
/** A board that takes longer is reviewed only where the warnings are listed, and after a change. */
const SLOW_MS = 3000;
const LISTED = ['/', '/project-exporter'];

/** What each tool has to say about the board as it is now, wherever it was changed. */
@Injectable({ providedIn: 'root' })
export class Warnings {
  private readonly bridge = inject(Bridge);
  private readonly board = inject(Board);
  private readonly router = inject(Router);

  private readonly found = signal<ReadonlyMap<string, readonly Warning[]>>(new Map());
  private readonly ignoredKeys = signal<readonly string[]>([]);
  private readonly present = computed(() => TOOLS.flatMap(({ id }) => this.found().get(id) ?? []));
  readonly all = computed(() => this.present().filter((warning) => !this.ignoredKeys().includes(idOf(warning))));
  readonly ignored = computed(() => this.present().length - this.all().length);
  /** Why the file of the project cannot be read, or ''. No tool can use what it saved. */
  readonly fileProblem = signal('');

  private readonly due = new Set<string>();
  private timer = 0;
  private isRunning = false;
  private isSlow = false;

  constructor() {
    effect(() => {
      const key = this.board.key();
      untracked(() => void this.restart(key));
    });
    effect(() => {
      const { tool } = boardChange();
      untracked(() => this.review(tool ? [tool] : undefined));
    });
    window.addEventListener('focus', () => this.onReturn());
    this.router.events.pipe(filter((event) => event instanceof NavigationEnd)).subscribe(() => this.onReturn());
  }

  of(tool: string): readonly Warning[] {
    return this.all().filter((warning) => warning.tool === tool);
  }

  ignore(warning: Warning): void {
    // Those that are gone are forgotten: if they come back, they are new.
    const present = this.present().map(idOf);
    this.keep([...this.ignoredKeys().filter((key) => present.includes(key)), idOf(warning)]);
    warning.onIgnore?.();
  }

  showIgnored(): void {
    this.keep([]);
  }

  private keep(warnings: string[]): void {
    this.ignoredKeys.set(warnings);
    void this.bridge.call('app', 'set_ignored', { board: this.board.key(), warnings }).catch(() => undefined);
  }

  private async restart(key: string): Promise<void> {
    this.found.set(new Map());
    this.ignoredKeys.set([]);
    this.fileProblem.set('');
    this.isSlow = false;
    if (!key) return;
    const ignored = await this.bridge.call<string[]>('app', 'ignored', { board: key }).catch(() => []);
    if (key === this.board.key()) this.ignoredKeys.set(ignored ?? []);
    this.review();
  }

  private onReturn(): void {
    if (!this.isSlow || LISTED.includes(this.router.url)) this.review();
  }

  private review(tools = TOOLS.filter((tool) => tool.review).map(({ id }) => id), wait = SOON_MS): void {
    for (const id of tools) this.due.add(id);
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.run(), wait);
  }

  private async run(): Promise<void> {
    // When the job ends, it asks for another review.
    if (this.isRunning || runningJobs() || !this.board.key()) return;
    this.isRunning = true;
    const key = this.board.key();
    const started = performance.now();
    const isWhole = this.due.size > 1;
    let isBusy = false;
    try {
      const problem = await this.bridge.call<string>('app', 'file_problem').catch(() => this.fileProblem());
      if (key === this.board.key()) this.fileProblem.set(problem ?? '');
      const show = (id: string, findings: Finding[]) => {
        if (key === this.board.key()) this.found.update((found) => new Map(found).set(id, findings.map((f) => ({ ...f, tool: id }))));
      };
      // Together, so a long calculation of one tool does not hold back the others.
      await Promise.all(TOOLS.filter(({ id }) => this.due.delete(id)).map(async ({ id, review }) => {
        try {
          const read = await review!();
          show(id, await read(this.bridge));
        } catch (error) {
          // The last ones stay while KiCad does not answer.
          if (!(error instanceof BridgeError) || error.kind === 'error') show(id, []);
          else if (error.kind === 'busy') {
            isBusy = true;
            this.due.add(id);
          }
        }
      }));
    } finally {
      this.isRunning = false;
    }
    if (isWhole && !isBusy) this.isSlow = performance.now() - started > SLOW_MS;
    if (this.due.size) this.review([], isBusy ? BUSY_MS : SOON_MS);
  }
}

function idOf({ tool, key }: Warning): string {
  return `${tool} ${key}`;
}
