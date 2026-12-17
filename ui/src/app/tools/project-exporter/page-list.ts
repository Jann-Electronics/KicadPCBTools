import { Component, computed, input, linkedSignal, model } from '@angular/core';

import { Glyph } from '../../shared/glyph';
import { LayerChips } from './layer-chips';
import { Layer, layerColor, Page } from './outputs';

/** The pages of a layer PDF: their order, their name and what each one shows. */
@Component({
  selector: 'app-page-list',
  imports: [Glyph, LayerChips],
  templateUrl: './page-list.html',
  styleUrl: './page-list.css',
})
export class PageList {
  readonly layers = input.required<Layer[]>();
  readonly pages = model.required<Page[]>();

  protected readonly index = linkedSignal<number, number>({
    source: () => this.pages().length,
    computation: (count, previous) => Math.max(0, Math.min(previous?.value ?? 0, count - 1)),
  });
  protected readonly page = computed(() => this.pages()[this.index()] as Page | undefined);
  protected readonly rows = computed(() => {
    const labels = new Map(this.layers().map((layer) => [layer.name, layer.label]));
    return this.pages().map((page, i) => {
      const layers = page.layers.filter((name) => labels.has(name));
      return {
        name: page.name || `Page ${i + 1}`,
        colors: layers.map(layerColor),
        detail: layers.map((name) => labels.get(name)).join(', ') || 'No layers of this board',
        mirror: page.mirror,
      };
    });
  });
  protected readonly glyphs = { up: 'M6 14l6-6 6 6', down: 'M6 10l6 6 6-6', remove: 'M7 7l10 10M17 7L7 17' };

  protected change(change: Partial<Page>): void {
    this.pages.update((pages) => pages.map((page, i) => (i === this.index() ? { ...page, ...change } : page)));
  }

  protected add(): void {
    const name = `Page ${this.pages().length + 1}`;
    this.pages.update((pages) => [...pages, { name, layers: ['Edge.Cuts'], mirror: false }]);
    this.index.set(this.pages().length - 1);
  }

  protected move(step: -1 | 1): void {
    const from = this.index();
    const to = from + step;
    this.pages.update((pages) => {
      const next = [...pages];
      [next[from], next[to]] = [next[to], next[from]];
      return next;
    });
    this.index.set(to);
  }

  protected remove(): void {
    this.pages.update((pages) => pages.filter((_, i) => i !== this.index()));
  }
}
