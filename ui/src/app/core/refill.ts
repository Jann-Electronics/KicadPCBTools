import { inject, Injectable, signal } from '@angular/core';

import { Bridge } from './bridge';

export type RefillMode = 'all' | 'touched' | 'none';

/** Which zones are refilled after a change: it is the same in every tool and is remembered. */
@Injectable({ providedIn: 'root' })
export class Refill {
  readonly mode = signal<RefillMode>('all');
  /** It is off in every tool because an earlier version had it off in one. Choosing any takes this away. */
  readonly isCarried = signal(false);
  private readonly bridge = inject(Bridge);

  constructor() {
    this.bridge.call<RefillMode>('app', 'refill').then(
      (mode) => mode && this.mode.set(mode),
      () => undefined,
    );
    this.bridge.call<boolean>('app', 'refill_notice').then(
      (isCarried) => this.isCarried.set(isCarried === true),
      () => undefined,
    );
  }

  set(mode: RefillMode): void {
    this.mode.set(mode);
    this.isCarried.set(false);
    void this.bridge.call('app', 'set_refill', { mode }).catch(() => undefined);
  }
}
