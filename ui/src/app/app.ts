import { Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';

import { GlobalBar } from './shared/global-bar';

@Component({
  selector: 'app-root',
  imports: [GlobalBar, RouterOutlet],
  template: `
    <app-global-bar />
    <div class="screen"><router-outlet /></div>
  `,
  styles: `
    :host { display: grid; grid-template-rows: auto minmax(0, 1fr); height: 100dvh; }
    .screen { min-width: 0; overflow: auto; }
  `,
})
export class App {}
