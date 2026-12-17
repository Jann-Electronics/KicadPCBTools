import { inject, Injectable, signal } from '@angular/core';

import { Bridge } from './bridge';

export const DEFAULT_PANEL_WIDTH = 350;

/** Width of the options panel: it is the same in every tool and is remembered. */
@Injectable({ providedIn: 'root' })
export class Panel {
  readonly width = signal(DEFAULT_PANEL_WIDTH);
  private readonly bridge = inject(Bridge);

  constructor() {
    this.bridge.call<number>('app', 'panel_width').then(
      (width) => this.width.set(width),
      () => undefined,
    );
  }

  save(): void {
    void this.bridge.call('app', 'set_panel_width', { width: this.width() }).catch(() => undefined);
  }
}
