import { Component, computed, inject, input } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';

import { Board } from '../core/board';
import { Loader } from '../core/loader';
import { Warnings } from '../core/warnings';
import { toolById, TOOLS } from '../core/tools';
import { Glyph } from './glyph';
import { OnTopButton } from './on-top-button';
import { Problem } from './problem';

/** Common frame of the tools: sidebar, title, content and actions. */
@Component({
  selector: 'app-tool-page',
  imports: [Glyph, OnTopButton, Problem, RouterLink, RouterLinkActive],
  templateUrl: './tool-page.html',
  styleUrl: './tool-page.css',
})
export class ToolPage {
  readonly toolId = input.required<string>();
  readonly loader = input.required<Loader>();

  protected readonly board = inject(Board);
  protected readonly tool = computed(() => toolById(this.toolId()));
  protected readonly warnings = inject(Warnings);
  protected readonly tools = TOOLS;
  protected readonly homeGlyph = 'M4 4h6v6H4ZM14 4h6v6h-6ZM4 14h6v6H4ZM14 14h6v6h-6Z';
  protected readonly problem = computed(() => this.board.error()?.message || this.loader().error());

  protected labelOf({ id, name }: { id: string; name: string }): string {
    const texts = this.warnings.of(id).map(({ text }) => text);
    return texts.length ? `${name}: ${texts.join(' ')}` : name;
  }

  protected async retry(): Promise<void> {
    await this.board.refresh();
    if (!this.board.error()) await this.loader().load();
  }
}
