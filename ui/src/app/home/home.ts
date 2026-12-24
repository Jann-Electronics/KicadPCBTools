import { NgComponentOutlet } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { Board, onBoard } from '../core/board';
import { Bridge } from '../core/bridge';
import { Refill, RefillMode } from '../core/refill';
import { Theme, ThemeMode } from '../core/theme';
import { TOOLS } from '../core/tools';
import { Warnings } from '../core/warnings';
import { OnTopButton } from '../shared/on-top-button';
import { About } from './about';
import { ImportProject } from './import-project';

interface Details {
  size: [number, number] | null;
  layers: number;
  components: number;
}

@Component({
  selector: 'app-home',
  imports: [About, ImportProject, NgComponentOutlet, OnTopButton, RouterLink],
  templateUrl: './home.html',
  styleUrl: './home.css',
})
export class Home {
  protected readonly tools = TOOLS;
  protected readonly board = inject(Board);
  protected readonly warnings = inject(Warnings);
  protected readonly refill = inject(Refill);
  protected readonly theme = inject(Theme);
  protected readonly details = signal('');
  protected readonly importing = signal(false);

  constructor() {
    const bridge = inject(Bridge);
    onBoard(() => {
      this.details.set('');
      this.importing.set(false);
      bridge.call<Details>('app', 'board_details').then(
        ({ size, layers, components }) => {
          const parts = [`${layers} layers`, `${components} components`];
          if (size) parts.unshift(size.map((side) => +side.toFixed(1)).join(' x ') + ' mm');
          this.details.set(parts.join(', '));
        },
        () => undefined,
      );
    });
  }

  protected setRefill(event: Event): void {
    this.refill.set((event.target as HTMLSelectElement).value as RefillMode);
  }

  protected setTheme(event: Event): void {
    this.theme.choose((event.target as HTMLSelectElement).value as ThemeMode);
  }
}
