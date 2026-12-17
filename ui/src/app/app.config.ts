import { ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideRouter, RouteReuseStrategy, withHashLocation, withViewTransitions } from '@angular/router';

import { routes } from './app.routes';
import { KeepScreens } from './core/keep-screens';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    { provide: RouteReuseStrategy, useClass: KeepScreens },
    provideRouter(routes, withHashLocation(), withViewTransitions({ skipInitialTransition: true })),
  ],
};
