import { effect, inject, Injectable, signal } from '@angular/core';
import { Router } from '@angular/router';

import { Board } from './board';

/** Import from another project, which is asked for anywhere and shown on the home page. */
@Injectable({ providedIn: 'root' })
export class ImportPanel {
  readonly isOpen = signal(false);
  private readonly router = inject(Router);

  constructor() {
    const board = inject(Board);
    effect(() => {
      board.key();
      this.isOpen.set(false);
    });
  }

  /** The screens that receive something start again, so none can be in use. */
  async open(): Promise<void> {
    if (await this.router.navigateByUrl('/') !== false) this.isOpen.set(true);
  }
}
