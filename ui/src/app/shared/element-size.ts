import { afterNextRender, computed, DestroyRef, ElementRef, inject, Signal, signal } from '@angular/core';

export interface Size {
  width: number;
  height: number;
}

/** Inner size of the component that calls it, without the scrollbar. 0 until it is drawn. */
export function elementSize(): Signal<Size> {
  const element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  const destroyRef = inject(DestroyRef);
  const size = signal<Size>({ width: 0, height: 0 }, { equal: (a, b) => a.width === b.width && a.height === b.height });
  afterNextRender(() => {
    // A kept screen is outside the document and measures 0: the last size is kept.
    const read = () => element.clientWidth && size.set({ width: element.clientWidth, height: element.clientHeight });
    read();
    const observer = new ResizeObserver(read);
    observer.observe(element);
    destroyRef.onDestroy(() => observer.disconnect());
  });
  return size.asReadonly();
}

export function elementWidth(): Signal<number> {
  const size = elementSize();
  return computed(() => size().width);
}
