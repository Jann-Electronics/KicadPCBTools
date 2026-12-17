import { Routes } from '@angular/router';

import { TOOLS } from './core/tools';
import { Home } from './home/home';

export const routes: Routes = [
  { path: '', component: Home, title: 'PCB Tools' },
  ...TOOLS.map((tool) => ({ path: tool.id, loadComponent: tool.load, title: tool.name })),
  { path: '**', redirectTo: '' },
];
