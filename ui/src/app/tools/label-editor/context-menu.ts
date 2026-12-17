import { afterNextRender, Component, computed, ElementRef, inject, input, output } from '@angular/core';

import { Point } from '../../core/geometry';
import { elementSize, Size } from '../../shared/element-size';

export interface MenuEntry {
  label: string;
  /** Key that does the same. */
  hint?: string;
  /** Only in options that exclude each other. */
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  run: () => void;
}

const EDGE_PX = 6;

/** Menu next to the pointer. Each list in `groups` is separated by a line. */
@Component({
  selector: 'app-context-menu',
  template: `
    @for (group of groups(); track $index) {
      <div class="part" role="group">
        @for (entry of group; track entry.label) {
          <button
            type="button"
            tabindex="-1"
            [attr.role]="entry.checked === undefined ? 'menuitem' : 'menuitemradio'"
            [attr.aria-checked]="entry.checked ?? null"
            [class.danger]="entry.danger"
            [disabled]="entry.disabled"
            (click)="choose(entry)"
            (pointerenter)="$any($event.target).focus()"
          >
            <svg class="mark" viewBox="0 0 12 12" aria-hidden="true">
              @if (entry.checked) {
                <path d="M2 6.500l3 3 5-7" />
              }
            </svg>
            <span>{{ entry.label }}</span>
            <kbd>{{ entry.hint }}</kbd>
          </button>
        }
      </div>
    }
  `,
  styles: `
    :host {
      position: absolute;
      z-index: 4;
      box-sizing: border-box;
      min-width: 210px;
      padding: 4px;
      overflow-y: auto;
      border: 1px solid var(--line-strong);
      border-radius: var(--radius);
      background: var(--surface);
      box-shadow: 0 6px 20px rgb(0 0 0 / 35%);
    }
    .part + .part { margin-top: 4px; padding-top: 4px; border-top: 1px solid var(--line); }
    button {
      display: grid;
      grid-template-columns: 12px 1fr auto;
      align-items: center;
      gap: 8px;
      width: 100%;
      min-height: 30px;
      padding: 2px 10px 2px 6px;
      border: 0;
      border-radius: 4px;
      background: none;
      color: inherit;
      text-align: left;
      white-space: nowrap;
      cursor: pointer;
    }
    button:focus { outline: none; background: var(--accent-soft); }
    button:disabled { opacity: 0.45; cursor: default; }
    .danger { color: var(--danger); }
    .mark { width: 12px; height: 12px; fill: none; stroke: var(--accent); stroke-width: 2; }
    kbd { color: var(--muted); font: inherit; font-size: 12px; }
  `,
  host: {
    role: 'menu',
    '[attr.aria-label]': 'label()',
    '[style.left.px]': 'place()[0]',
    '[style.top.px]': 'place()[1]',
    '[style.max-height.px]': 'frame().height - 12',
    '[style.opacity]': 'size().width ? 1 : 0',
    '(keydown)': 'press($event)',
    '(contextmenu)': '$event.preventDefault()',
    '(document:pointerdown)': 'leave($event)',
  },
})
export class ContextMenu {
  readonly label = input.required<string>();
  readonly groups = input.required<MenuEntry[][]>();
  readonly at = input.required<Point>();
  readonly frame = input.required<Size>();
  readonly closed = output<void>();

  private readonly element: HTMLElement = inject(ElementRef).nativeElement;
  protected readonly size = elementSize();
  protected readonly place = computed((): Point => {
    const [x, y] = this.at();
    const { width, height } = this.size();
    const frame = this.frame();
    return [
      Math.max(EDGE_PX, Math.min(x, frame.width - width - EDGE_PX)),
      Math.max(EDGE_PX, Math.min(y, frame.height - height - EDGE_PX)),
    ];
  });

  constructor() {
    afterNextRender(() => this.buttons()[0]?.focus({ preventScroll: true }));
  }

  protected choose(entry: MenuEntry): void {
    this.closed.emit();
    entry.run();
  }

  protected leave(event: Event): void {
    if (!this.element.contains(event.target as Node)) this.closed.emit();
  }

  protected press(event: KeyboardEvent): void {
    const buttons = this.buttons();
    const now = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const moves: Record<string, number> = { ArrowDown: now + 1, ArrowUp: now - 1, Home: 0, End: -1 };
    event.stopPropagation();
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      this.closed.emit();
    } else if (event.key in moves) {
      event.preventDefault();
      buttons.at(moves[event.key] % buttons.length)?.focus();
    }
  }

  private buttons(): HTMLButtonElement[] {
    return [...this.element.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
  }
}
