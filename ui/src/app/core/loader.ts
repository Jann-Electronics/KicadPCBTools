import { inject, signal } from '@angular/core';

import { onBoard } from './board';
import { Bridge, messageOf } from './bridge';

/** First read of a screen. It runs again by itself if KiCad switches to another board. */
export class Loader {
  readonly ready = signal(false);
  readonly error = signal('');

  constructor(private readonly read: () => Promise<void>) {}

  async load(): Promise<void> {
    this.error.set('');
    try {
      await this.read();
      this.ready.set(true);
    } catch (error) {
      this.ready.set(false);
      this.error.set(messageOf(error));
    }
  }
}

/** Only in the constructor or the fields of a component. */
export function boardLoader(read: (bridge: Bridge) => Promise<void>): Loader {
  const bridge = inject(Bridge);
  const loader = new Loader(() => read(bridge));
  onBoard(() => void loader.load(), () => !loader.ready());
  return loader;
}

