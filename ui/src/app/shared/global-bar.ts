import { Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';

import { Board } from '../core/board';
import { valueOf } from '../core/events';
import { ImportPanel } from '../core/import-panel';
import { Refill, RefillMode } from '../core/refill';
import { Theme, ThemeMode } from '../core/theme';
import { About } from './about';
import { OnTopButton } from './on-top-button';

const REFILL_HINTS: Record<RefillMode, string> = {
  all: 'After a tool changes the copper, every zone of the board is refilled, as the B key does.',
  touched: 'After a tool changes the copper, only the zones that the change touches are refilled.',
  none: 'No zone is refilled. Press B in KiCad before the DRC or the fabrication files.',
};

/** What is common to all the tools, always in sight. */
@Component({
  selector: 'app-global-bar',
  imports: [About, OnTopButton],
  template: `
    <strong [title]="title()">{{ title() }}</strong>
    <button type="button" class="btn small" aria-label="Import from another project" [disabled]="!board.info()?.project || importing.isOpen()" (click)="importing.open()">
      <span>Import<span class="long"> from another project</span></span>
    </button>
    <label [title]="refillHint()">
      Refill zones
      <select class="select" (change)="setRefill(valueOf($event))">
        <option value="all" [selected]="refill.mode() === 'all'">All</option>
        <option value="touched" [selected]="refill.mode() === 'touched'">Only touched</option>
        <option value="none" [selected]="refill.mode() === 'none'">None</option>
      </select>
    </label>
    <label>
      <span class="long">Theme</span>
      <select class="select" aria-label="Theme" (change)="setTheme(valueOf($event))">
        <option value="kicad" [selected]="theme.mode() === 'kicad'">Same as KiCad</option>
        <option value="light" [selected]="theme.mode() === 'light'">Light</option>
        <option value="dark" [selected]="theme.mode() === 'dark'">Dark</option>
      </select>
    </label>
    <app-about />
    <app-on-top-button />
  `,
  styles: `
    :host { display: flex; align-items: center; gap: 8px 14px; padding: 5px 12px; border-bottom: 1px solid var(--line); background: var(--bg); font-size: 13px; }
    strong { flex: 1; min-width: 0; overflow: hidden; font-weight: 640; text-overflow: ellipsis; white-space: nowrap; }
    label { display: flex; align-items: center; gap: 8px; color: var(--muted); white-space: nowrap; }
    .select { width: auto; min-height: 28px; background-position-y: center; color: var(--text); line-height: 26px; }
    @media (max-width: 899px) {
      .long { display: none; }
    }
  `,
})
export class GlobalBar {
  protected readonly board = inject(Board);
  protected readonly importing = inject(ImportPanel);
  protected readonly refill = inject(Refill);
  protected readonly theme = inject(Theme);
  protected readonly valueOf = valueOf;
  private readonly router = inject(Router);
  private readonly navigated = toSignal(this.router.events);
  /** The home page already has the name of the board as its title. */
  protected readonly title = computed(() => {
    this.navigated();
    return this.board.info() && this.router.url !== '/' ? this.board.name() : 'PCB Tools';
  });
  protected readonly refillHint = computed(() => REFILL_HINTS[this.refill.mode()]);

  protected setRefill(mode: string): void {
    this.refill.set(mode as RefillMode);
  }

  protected setTheme(mode: string): void {
    this.theme.choose(mode as ThemeMode);
  }
}
