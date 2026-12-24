import { inject, Injectable, signal } from '@angular/core';

import { Bridge } from './bridge';

/** Whether the window stays over the others. It is remembered. */
@Injectable({ providedIn: 'root' })
export class OnTop {
  readonly on = signal(true);
  private readonly bridge = inject(Bridge);

  constructor() {
    this.bridge.call<boolean>('app', 'on_top').then(
      (on) => this.on.set(on !== false),
      () => undefined,
    );
  }

  toggle(): void {
    const on = !this.on();
    this.on.set(on);
    void this.bridge.call('app', 'set_on_top', { on }).catch(() => this.on.set(!on));
  }
}
