import { computed, effect, inject, Injectable, signal, untracked } from '@angular/core';

import { Bridge, BridgeError } from './bridge';

interface BoardInfo {
  file: string;
  project: string;
  kicad: string;
}

const POLL_MS = 3000;

/** The board open in KiCad. The user can change it while the window is open. */
@Injectable({ providedIn: 'root' })
export class Board {
  readonly info = signal<BoardInfo | null>(null);
  readonly error = signal<BridgeError | null>(null);
  readonly name = computed(() => this.info()?.file.replace(/\.kicad_pcb$/, '') || 'Unsaved board');
  /** Changes when the open board is a different one. */
  readonly key = computed(() => (this.info() ? `${this.info()!.project}|${this.info()!.file}` : ''));

  private readonly bridge = inject(Bridge);

  constructor() {
    void this.watch();
  }

  async refresh(): Promise<void> {
    try {
      const info = await this.bridge.call<BoardInfo>('app', 'board');
      this.info.set(info);
      this.error.set(null);
    } catch (error) {
      // A busy KiCad is temporary: the last known state is kept.
      if (error instanceof BridgeError && error.kind !== 'busy') {
        this.info.set(null);
        this.error.set(error);
      }
    }
  }

  private async watch(): Promise<void> {
    await this.refresh();
    setTimeout(() => void this.watch(), POLL_MS);
  }
}

/**
 * Runs `read` when the screen is created and when KiCad switches to another board. Getting the connection
 * back with the same board does not count, so typed values are not overwritten, unless `pending` says a read is due.
 */
export function onBoard(read: () => void, pending: () => boolean = () => false): void {
  const board = inject(Board);
  let last = '';
  effect(() => {
    const key = board.key();
    if (!key) return;
    untracked(() => {
      if (key !== last || pending()) read();
      last = key;
    });
  });
}
