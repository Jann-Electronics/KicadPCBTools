import { DestroyRef, ElementRef, inject } from '@angular/core';

const MIN_INTERVAL_MS = 300;
// Waiting 5 times as long as the last read took leaves KiCad free more than 80% of the time.
const INTERVAL_FACTOR = 5;

/**
 * Repeats a read while the screen is visible. Screens are not destroyed
 * when switching tools, so `onReturn` tells when one comes back into view.
 */
export function pollWhileVisible(read: () => Promise<void>, onReturn?: () => void): void {
  const element: HTMLElement = inject(ElementRef).nativeElement;
  let stopped = false;
  let wasVisible = true;
  inject(DestroyRef).onDestroy(() => (stopped = true));

  const tick = async () => {
    if (stopped) return;
    const started = performance.now();
    if (element.isConnected) {
      if (!wasVisible) onReturn?.();
      // A failed poll does no harm: the board and the connection are watched separately.
      await read().catch(() => undefined);
    }
    wasVisible = element.isConnected;
    setTimeout(tick, Math.max(MIN_INTERVAL_MS, (performance.now() - started) * INTERVAL_FACTOR));
  };
  setTimeout(tick);
}
