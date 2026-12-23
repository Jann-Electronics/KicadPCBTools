import { inject, Injectable, signal } from '@angular/core';

import { Bridge } from './bridge';

export type RefillMode = 'all' | 'touched' | 'none';

/** Which zones are refilled after a change: it is the same in every tool and is remembered. */
@Injectable({ providedIn: 'root' })
export class Refill {
  readonly mode = signal<RefillMode>('all');
  private readonly bridge = inject(Bridge);

  constructor() {
    this.bridge.call<RefillMode>('app', 'refill').then(
      (mode) => mode && this.mode.set(mode),
      () => undefined,
    );
  }

  set(mode: RefillMode): void {
    this.mode.set(mode);
    void this.bridge.call('app', 'set_refill', { mode }).catch(() => undefined);
  }
}
