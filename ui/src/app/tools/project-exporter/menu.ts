import { Component, ElementRef, inject, input, signal, viewChild } from '@angular/core';

/** Button that opens a list of actions upward. Choosing one closes it. */
@Component({
  selector: 'app-menu',
  host: {
    '(document:pointerdown)': 'leave($event)',
    '(focusout)': 'blur($event)',
    '(keydown.escape)': 'close()',
  },
  template: `
    <button #button class="btn" type="button" [attr.aria-expanded]="open()" (click)="open.set(!open())">{{ label() }}</button>
    @if (open()) {
      <div (click)="close()"><ng-content /></div>
    }
  `,
  styles: `
    :host { position: relative; display: grid; }
    div {
      position: absolute;
      left: var(--menu-left, auto);
      right: var(--menu-right, 0);
      bottom: calc(100% + 6px);
      z-index: 5;
      display: grid;
      width: max-content;
      min-width: 100%;
      max-height: min(460px, 60vh);
      padding: 4px;
      overflow-y: auto;
      border: 1px solid var(--line-strong);
      border-radius: var(--radius);
      background: var(--surface);
      box-shadow: 0 8px 24px rgb(0 20 15 / 18%);
    }
    div ::ng-deep button {
      padding: 7px 10px;
      border: 0;
      border-radius: 4px;
      background: none;
      text-align: left;
      cursor: pointer;
    }
    div ::ng-deep button:hover:not(:disabled) { background: var(--accent-soft); }
    div ::ng-deep button:focus-visible { outline-offset: -2px; }
    div ::ng-deep button:disabled { color: var(--muted); opacity: 0.6; cursor: default; }
  `,
})
export class Menu {
  readonly label = input.required<string>();
  protected readonly open = signal(false);
  private readonly button = viewChild.required<ElementRef<HTMLElement>>('button');
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  protected close(): void {
    if (!this.open()) return;
    this.open.set(false);
    this.button().nativeElement.focus();
  }

  protected leave(event: Event): void {
    if (!this.element.contains(event.target as Node)) this.open.set(false);
  }

  protected blur(event: FocusEvent): void {
    if (event.relatedTarget && !this.element.contains(event.relatedTarget as Node)) this.open.set(false);
  }
}
