import { computed, inject, Injectable, linkedSignal } from '@angular/core';
import { Router } from '@angular/router';

import { Board } from './board';

interface State {
  board: string;
  isOpen: boolean;
}

/** Import from another project, which is asked for anywhere and shown on the home page. */
@Injectable({ providedIn: 'root' })
export class ImportPanel {
  private readonly router = inject(Router);
  /** Another board closes it. Losing the connection for a moment does not. */
  private readonly state = linkedSignal<string, State>({
    source: inject(Board).key,
    computation: (board, previous) =>
      previous && (!board || board === previous.value.board) ? previous.value : { board, isOpen: false },
  });
  readonly isOpen = computed(() => this.state().isOpen);

  /** The screens that receive something start again, so none can be in use. */
  async open(): Promise<void> {
    await this.router.navigateByUrl('/');
    // Already there, the router says that it did not go.
    if (this.router.url === '/') this.set(true);
  }

  close(): void {
    this.set(false);
  }

  private set(isOpen: boolean): void {
    this.state.update((state) => ({ ...state, isOpen }));
  }
}
