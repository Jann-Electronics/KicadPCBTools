import { ActivatedRouteSnapshot, destroyDetachedRouteHandle, DetachedRouteHandle, RouteReuseStrategy } from '@angular/router';

/** Keeps the screens when switching tools, with the values typed in them. */
export class KeepScreens implements RouteReuseStrategy {
  private readonly screens = new Map<string, DetachedRouteHandle>();

  shouldDetach(route: ActivatedRouteSnapshot): boolean {
    return !!route.routeConfig?.path;
  }

  store(route: ActivatedRouteSnapshot, handle: DetachedRouteHandle | null): void {
    if (handle) this.screens.set(route.routeConfig!.path!, handle);
  }

  shouldAttach(route: ActivatedRouteSnapshot): boolean {
    return this.screens.has(route.routeConfig?.path ?? '');
  }

  retrieve(route: ActivatedRouteSnapshot): DetachedRouteHandle | null {
    return this.screens.get(route.routeConfig?.path ?? '') ?? null;
  }

  /** The screen starts again next time, because what it had loaded changed. */
  forget(path: string): void {
    const handle = this.screens.get(path);
    this.screens.delete(path);
    if (handle) destroyDetachedRouteHandle(handle);
  }

  shouldReuseRoute(future: ActivatedRouteSnapshot, current: ActivatedRouteSnapshot): boolean {
    return future.routeConfig === current.routeConfig;
  }
}
