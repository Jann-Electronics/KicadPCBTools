import { effect, inject, Injectable, signal } from '@angular/core';

import { Bridge } from './bridge';

export type ThemeMode = 'kicad' | 'light' | 'dark';

interface Start {
  theme: ThemeMode;
  kicadTheme: 'light' | 'dark' | 'auto';
}

@Injectable({ providedIn: 'root' })
export class Theme {
  readonly mode = signal<ThemeMode>('kicad');
  private readonly kicadTheme = signal<Start['kicadTheme']>('auto');
  private readonly bridge = inject(Bridge);

  constructor() {
    effect(() => {
      document.documentElement.dataset['theme'] = this.mode() === 'kicad' ? this.kicadTheme() : this.mode();
    });
    this.bridge.call<Start>('app', 'start').then(
      ({ theme, kicadTheme }) => {
        this.kicadTheme.set(kicadTheme);
        this.mode.set(theme);
      },
      () => undefined,
    );
  }

  choose(mode: ThemeMode): void {
    this.mode.set(mode);
    void this.bridge.call('app', 'set_theme', { theme: mode }).catch(() => undefined);
  }
}
