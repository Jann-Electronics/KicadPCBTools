import { afterNextRender, Component, computed, ElementRef, inject, Injector, output, signal } from '@angular/core';

import { Glyph } from '../../shared/glyph';
import { Option, Segmented } from '../../shared/segmented';
import { Editor, ToolName } from './editor';
import { pathOf, rect, Shape } from './design';
import { READY_SHAPES, ReadyShape } from './ready-shapes';
import { toPath } from '../../core/geometry';

interface Entry {
  name: ToolName;
  label: string;
  glyph: string;
}

const STEPS = [0.25, 0.5, 0.635, 1, 1.27, 2.54];
const SMALLEST_STEP = 0.01;
const LARGEST_STEP = 25;

@Component({
  selector: 'app-label-toolbar',
  imports: [Glyph, Segmented],
  template: `
    <div class="tools" role="group" aria-label="Drawing tools">
      @for (entry of tools; track entry.name) {
        <button
          type="button"
          [class.on]="editor.tool() === entry.name"
          [attr.aria-pressed]="editor.tool() === entry.name"
          [attr.aria-label]="entry.label"
          [title]="entry.label"
          (click)="editor.tool.set(entry.name)"
        >
          <app-glyph [path]="entry.glyph" />
        </button>
      }
      <div class="ready" (focusout)="leaveShapes($event)" (keydown.escape)="shapesAreOpen.set(false)">
        <button
          type="button"
          aria-label="Shapes"
          title="Shapes: star, arrow, plus and others"
          [class.on]="editor.tool() === 'shape'"
          [attr.aria-expanded]="shapesAreOpen()"
          (click)="shapesAreOpen.set(!shapesAreOpen())"
        >
          <app-glyph path="M12 3l2.600 5.700 6.200.700-4.600 4.200 1.300 6.100L12 16.600l-5.500 3.100 1.300-6.100L3.200 9.400l6.200-.700Z" />
        </button>
        @if (shapesAreOpen()) {
          <div class="shapes" role="group" aria-label="Shapes">
            @for (entry of shapes; track entry.shape.name) {
              <button type="button" [attr.aria-label]="entry.shape.name" [title]="entry.shape.name" (click)="useShape(entry.shape)">
                <app-glyph [path]="entry.glyph" />
              </button>
            }
          </div>
        }
      </div>
      <button type="button" aria-label="Import an SVG file" title="Import an SVG file, such as a logo. You can also paste it with Ctrl+V" (click)="importSvg.emit()">
        <app-glyph path="M4 14v6h16v-6M12 3v12M7.500 10.500L12 15l4.500-4.500" />
      </button>
    </div>
    <div class="tools" role="group" aria-label="Edit">
      <button type="button" aria-label="Undo" title="Undo (Ctrl+Z)" [disabled]="!editor.canUndo()" (click)="editor.undo()">
        <app-glyph path="M8 5L4 9l4 4M4 9h9a5.5 5.5 0 0 1 0 11H9" />
      </button>
      <button type="button" aria-label="Redo" title="Redo (Ctrl+Y)" [disabled]="!editor.canRedo()" (click)="editor.redo()">
        <app-glyph path="M16 5l4 4-4 4M20 9h-9a5.5 5.5 0 0 0 0 11h4" />
      </button>
      <button
        type="button"
        aria-label="Duplicate"
        title="Duplicate (Ctrl+D)"
        [disabled]="!editor.selected().length"
        (click)="editor.duplicate()"
      >
        <app-glyph path="M9 9h11v11H9ZM5.500 15H4V4h11v1.500" />
      </button>
      <button
        type="button"
        aria-label="Rotate left"
        title="Rotate left (Space or R)"
        [disabled]="!editor.selected().length"
        (click)="editor.turn(90)"
      >
        <app-glyph path="M4 4v5h5M4.500 9A8 8 0 1 1 4 13" />
      </button>
      <button
        type="button"
        aria-label="Rotate right"
        title="Rotate right (Shift+Space or Shift+R)"
        [disabled]="!editor.selected().length"
        (click)="editor.turn(-90)"
      >
        <app-glyph path="M20 4v5h-5M19.500 9A8 8 0 1 0 20 13" />
      </button>
      <button
        type="button"
        aria-label="Mirror horizontally"
        title="Mirror horizontally (Shift+H)"
        [disabled]="!editor.canMirror()"
        (click)="editor.mirror('x')"
      >
        <app-glyph path="M12 3v18M8.500 7v10H3ZM15.500 7v10H21Z" />
      </button>
      <button
        type="button"
        aria-label="Mirror vertically"
        title="Mirror vertically (Shift+V)"
        [disabled]="!editor.canMirror()"
        (click)="editor.mirror('y')"
      >
        <app-glyph path="M3 12h18M7 8.500h10V3ZM7 15.500h10V21Z" />
      </button>
      <button type="button" aria-label="Merge" title="Merge the selected shapes into one, with a single outline" [disabled]="!editor.canMerge()" (click)="merge.emit()">
        <app-glyph path="M4 4h11v5h5v11H9v-5H4Z" />
      </button>
      <button type="button" aria-label="Delete" title="Delete (Del)" [disabled]="!editor.selected().length" (click)="editor.remove()">
        <app-glyph path="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13" />
      </button>
    </div>
    <div class="snaps">
      <button
        type="button"
        aria-label="Snap to centers"
        title="Snap to the centers of pads, components and other drawings"
        [class.on]="editor.aligns()"
        [attr.aria-pressed]="editor.aligns()"
        (click)="editor.aligns.set(!editor.aligns())"
      >
        <app-glyph path="M5 4v8a7 7 0 0 0 14 0V4h-4v8a3 3 0 0 1-6 0V4ZM5 8h4M15 8h4" />
      </button>
      <div class="step">
        <label for="grid">Grid</label>
        @if (adding()) {
          <input
            id="grid"
            class="input num"
            inputmode="decimal"
            autocomplete="off"
            placeholder="mm"
            aria-describedby="grid-hint"
            [attr.aria-invalid]="isWrong()"
            (input)="isWrong.set(false)"
            (keydown.enter)="addGrid($event)"
            (keydown.escape)="closeAdding($event)"
            (blur)="adding.set(false)"
          />
          <span id="grid-hint" class="hint" [class.wrong]="isWrong()">{{ smallest }} to {{ largest }} mm, then Enter</span>
        } @else {
          <select id="grid" class="select num" (change)="choose($any($event.target))">
            @for (step of steps(); track step) {
              <option [value]="step" [selected]="step === editor.step()">{{ step }} mm</option>
            }
            <option value="add">Custom...</option>
            @if (isOwn()) {
              <option value="remove">Remove {{ editor.step() }} mm</option>
            }
          </select>
        }
      </div>
    </div>
    <app-segmented label="Side of the board" title="Side you are looking at. F moves what is selected to the other side" [options]="sides" [value]="editor.design().back" (valueChange)="editor.view($event)" />
  `,
  styles: `
    :host { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; padding: 8px 12px; border-bottom: 1px solid var(--line); }
    .tools { display: flex; gap: 1px; }
    button {
      display: grid;
      place-items: center;
      width: 30px;
      height: 34px;
      padding: 0;
      border: 0;
      border-radius: var(--radius);
      background: none;
      cursor: pointer;
    }
    button:hover:not(:disabled) { background: var(--accent-soft); }
    button:disabled { opacity: 0.4; cursor: default; }
    button.on { background: var(--accent); color: var(--on-accent); }
    .ready { position: relative; }
    .shapes {
      position: absolute;
      z-index: 3;
      top: calc(100% + 6px);
      left: 0;
      display: grid;
      grid-template-columns: repeat(4, auto);
      gap: 2px;
      padding: 6px;
      border: 1px solid var(--line-strong);
      border-radius: var(--radius);
      background: var(--surface);
    }
    .snaps { position: relative; display: flex; align-items: center; gap: 12px; margin-left: auto; }
    .step { display: flex; align-items: center; gap: 8px; }
    .step :is(.select, .input) { width: 88px; padding-left: 8px; }
    .hint {
      position: absolute;
      z-index: 2;
      top: calc(100% + 6px);
      right: 0;
      padding: 4px 8px;
      border: 1px solid var(--line-strong);
      border-radius: var(--radius);
      background: var(--surface);
      white-space: nowrap;
    }
    .hint.wrong { border-color: var(--danger); color: var(--danger); }
    @media (max-width: 899px) {
      :host { gap: 6px 8px; padding: 6px 10px; }
      button { width: 30px; height: 30px; }
      .snaps { margin-left: 0; }
    }
  `,
})
export class LabelToolbar {
  readonly importSvg = output<void>();
  readonly merge = output<void>();
  protected readonly editor = inject(Editor);
  protected readonly tools: Entry[] = [
    { name: 'select', label: 'Select and move (V)', glyph: 'M6 4l13 8-6 1.500L10 19Z' },
    { name: 'poly', label: 'Polygon (P)', glyph: 'M4 10l8-6 8 6-3 10H7Z' },
    { name: 'rect', label: 'Rectangle (B)', glyph: 'M4 6h16v12H4Z' },
    { name: 'ellipse', label: 'Circle or ellipse (C)', glyph: 'M12 6c5 0 9 2.700 9 6s-4 6-9 6-9-2.700-9-6 4-6 9-6Z' },
    { name: 'line', label: 'Line (L)', glyph: 'M4 18L10 7l5 7 5-9' },
    { name: 'text', label: 'Text (T)', glyph: 'M5 8V5h14v3M12 5v14M9 19h6' },
  ];
  private readonly element: HTMLElement = inject(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  protected readonly smallest = SMALLEST_STEP;
  protected readonly largest = LARGEST_STEP;
  protected readonly steps = computed(() => [...new Set([...STEPS, ...this.editor.ownSteps(), this.editor.step()])].sort((a, b) => a - b));
  protected readonly isOwn = computed(() => !STEPS.includes(this.editor.step()));
  protected readonly adding = signal(false);
  protected readonly isWrong = signal(false);
  protected readonly sides: Option<boolean>[] = [
    { value: false, label: 'Front' },
    { value: true, label: 'Back' },
  ];

  protected readonly shapesAreOpen = signal(false);
  protected readonly shapes = READY_SHAPES.map((shape) => {
    const box = rect({ x: 12, y: 12, width: 8 * shape.size, height: 8 * shape.size });
    return { shape, glyph: toPath(pathOf(shape.make(box) as Shape), true) };
  });

  protected useShape(shape: ReadyShape): void {
    this.editor.readyShape.set(shape);
    this.editor.tool.set('shape');
    this.shapesAreOpen.set(false);
  }

  protected leaveShapes(event: FocusEvent): void {
    const isInside = (event.currentTarget as Element).contains(event.relatedTarget as Node | null);
    if (!isInside) this.shapesAreOpen.set(false);
  }

  protected choose(list: HTMLSelectElement): void {
    if (list.value === 'add') {
      this.isWrong.set(false);
      this.adding.set(true);
      this.focusGrid();
    } else if (list.value === 'remove') {
      const step = this.editor.step();
      const nearest = STEPS.reduce((best, s) => (Math.abs(s - step) < Math.abs(best - step) ? s : best));
      this.editor.useGrid(nearest, this.editor.ownSteps().filter((s) => s !== step));
    } else this.editor.useGrid(Number(list.value));
  }

  protected addGrid(event: Event): void {
    const text = (event.target as HTMLInputElement).value.trim().replace(',', '.');
    const step = Math.round(Number(text || NaN) * 1e4) / 1e4;
    if (!(step >= SMALLEST_STEP && step <= LARGEST_STEP)) {
      this.isWrong.set(true);
      return;
    }
    const own = this.editor.ownSteps();
    this.editor.useGrid(step, STEPS.includes(step) || own.includes(step) ? own : [...own, step]);
    this.closeAdding(event);
  }

  protected closeAdding(event: Event): void {
    event.preventDefault();
    this.adding.set(false);
    this.focusGrid();
  }

  private focusGrid(): void {
    afterNextRender(() => this.element.querySelector<HTMLElement>('#grid')?.focus(), { injector: this.injector });
  }
}
