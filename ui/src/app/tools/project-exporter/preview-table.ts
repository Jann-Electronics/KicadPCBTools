import { afterRenderEffect, Component, computed, ElementRef, input, output, signal, viewChild } from '@angular/core';

import { elementWidth } from '../../shared/element-size';
import { Resizer } from '../../shared/resizer';

const MIN_COLUMN = 48;
const MAX_COLUMN = 1200;
/** If they do not all fit, no column shrinks by itself below this. */
const MIN_FITTED = 110;

/** Shrinks only the widest columns, all to the same limit, until they fit in 'space'. */
function fitWidths(natural: number[], space: number): number[] {
  let rest = space;
  let cap = Infinity;
  const sorted = [...natural].sort((a, b) => a - b);
  for (const [i, width] of sorted.entries()) {
    const share = rest / (sorted.length - i);
    if (width > share) {
      cap = Math.max(MIN_FITTED, Math.floor(share));
      break;
    }
    rest -= width;
  }
  return natural.map((width) => Math.min(width, cap));
}

/** File preview, with columns that change width and name. */
@Component({
  selector: 'app-preview-table',
  imports: [Resizer],
  templateUrl: './preview-table.html',
  styleUrl: './preview-table.css',
})
export class PreviewTable {
  readonly headers = input.required<string[]>();
  readonly rows = input.required<string[][]>();
  /** Identifies each column even if it changes name or place, to keep its width. */
  readonly keys = input.required<string[]>();
  readonly rename = output<{ column: number; input: HTMLInputElement }>();

  protected readonly min = MIN_COLUMN;
  protected readonly max = MAX_COLUMN;

  private readonly table = viewChild.required<ElementRef<HTMLTableElement>>('table');
  private readonly room = elementWidth();
  private readonly natural = signal<number[]>([]);
  /** Widths set by the user. */
  private readonly chosen = signal<ReadonlyMap<string, number>>(new Map());
  private readonly fontsReady = signal(false);

  protected readonly widths = computed(() => {
    const chosen = this.keys().map((key) => this.chosen().get(key));
    const automatic = this.keys().map((_, i) => this.natural()[i] ?? MIN_FITTED);
    const taken = chosen.reduce<number>((sum, width) => sum + (width ?? 0), 0);
    const fitted = fitWidths(automatic.filter((_, i) => chosen[i] === undefined), this.room() - taken);
    return chosen.map((width) => width ?? fitted.shift()!);
  });

  constructor() {
    void document.fonts.ready.then(() => this.fontsReady.set(true));
    afterRenderEffect({
      read: () => {
        this.fontsReady();
        this.rows();
        const columns = this.headers().length;
        const [head, ...body] = this.table().nativeElement.rows;
        this.natural.set(
          Array.from({ length: columns }, (_, i) => {
            const title = textWidth(head.cells[i]) + 34;
            return Math.max(MIN_COLUMN, title, ...body.map((row) => textWidth(row.cells[i]) + 22));
          }),
        );
      },
    });
  }

  protected resize(column: number, width: number): void {
    // All of them are fixed: if the others moved around, the edge would slip away from the pointer.
    const widths = this.widths();
    this.chosen.update((chosen) => {
      const next = new Map(chosen);
      this.keys().forEach((key, i) => next.set(key, i === column ? width : widths[i]));
      return next;
    });
  }

  protected fit(column: number): void {
    this.resize(column, Math.min(MAX_COLUMN, this.natural()[column]));
  }

  /** The full text shows on hover, only if it is cut. */
  protected hint(event: Event): void {
    const cell = (event.target as HTMLElement).closest('td');
    if (cell) cell.title = cell.scrollWidth > cell.clientWidth ? cell.textContent! : '';
  }
}

function textWidth(cell: HTMLTableCellElement): number {
  return cell.querySelector('span')!.offsetWidth;
}
