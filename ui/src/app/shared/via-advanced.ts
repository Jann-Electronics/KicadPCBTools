import { Component, computed, inject, input, OnInit, signal } from '@angular/core';

import { Bridge } from '../core/bridge';
import { NumberField } from './number-field';
import { ViaSession } from './via-session';

/** The options few people need. While closed, it says what is wrong and how many are not the usual ones. */
@Component({
  selector: 'app-via-advanced',
  imports: [NumberField],
  template: `
    @let s = session();
    <button class="toggle" type="button" [attr.aria-expanded]="open()" (click)="setOpen(!open())">
      Advanced
      @if (allChanges(); as count) {
        <span>{{ count }} {{ count === 1 ? 'change' : 'changes' }}</span>
      }
    </button>
    @if (!open()) {
      @if (notice()) {
        <p class="notice">{{ notice() }} <button type="button" (click)="setOpen(true)">See why</button></p>
      }
    } @else {
      <ng-content />
      <section class="group more">
        <h2>More options</h2>
        <ng-content select="[more]" />
        <app-number-field label="Extra clearance" [step]="0.01" [(value)]="s.extraClearance" [error]="s.clearanceError()" />
        <p class="hint">
          @if (s.plan().clearance; as clearance) { The board already asks for {{ clearance }} mm. }
          This is added to it, to keep the vias farther from other nets.
          <ng-content select="[clearanceHint]" />
        </p>
        <label class="check">
          <input type="checkbox" [checked]="s.refill()" (change)="s.refill.set($any($event.target).checked)" />
          Refill zones after placing
        </label>
      </section>
      @if (s.plan().skips?.length) {
        <details>
          <summary>Why {{ s.plan().skipped }} spots are skipped</summary>
          <ul>
            @for (skip of s.plan().skips; track skip.text) {
              <li><strong class="num">{{ skip.count }}</strong> <span>{{ skip.text }}</span></li>
            }
          </ul>
        </details>
      }
    }
  `,
  styles: `
    :host { display: block; }
    .toggle { display: flex; align-items: center; gap: 8px; width: 100%; margin-top: 22px; padding: 10px 0; border: 0; border-top: 1px solid var(--line); background: none; color: inherit; font: inherit; font-weight: 640; text-align: left; cursor: pointer; }
    .toggle::before { content: ''; width: 7px; height: 7px; border: solid; border-width: 0 2px 2px 0; transform: rotate(-45deg); transition: transform 0.15s; }
    .toggle[aria-expanded='true']::before { transform: rotate(45deg); }
    .toggle span { margin-left: auto; color: var(--accent); font-size: 13px; font-weight: 400; }
    .notice { margin-top: 4px; font-size: 13px; color: var(--warn); }
    .notice button { padding: 0; border: 0; background: none; color: inherit; font: inherit; text-decoration: underline; cursor: pointer; }
    .more, details { margin-top: 22px; }
    summary { cursor: pointer; font-weight: 640; }
    ul { display: grid; gap: 6px; margin: 8px 0 0; padding: 0; list-style: none; font-size: 13px; }
    li { display: grid; grid-template-columns: 4ch 1fr; gap: 8px; }
    li span { color: var(--muted); }
  `,
})
export class ViaAdvanced implements OnInit {
  readonly session = input.required<ViaSession<any>>();
  /** Options of the tool in here that are not the usual ones. */
  readonly changes = input.required<number>();
  readonly notice = input('');

  private readonly bridge = inject(Bridge);
  private readonly opened = signal(false);
  /** A wrong value is never hidden. */
  readonly open = computed(() => this.opened() || !!this.session().clearanceError());
  protected readonly allChanges = computed(() => {
    const { refill, extraClearance } = this.session();
    return this.changes() + (refill() ? 0 : 1) + (extraClearance() ? 1 : 0);
  });

  ngOnInit(): void {
    this.bridge.call<boolean>(this.session().toolId, 'advanced').then(
      (open) => this.opened.set(open),
      () => undefined,
    );
  }

  protected setOpen(open: boolean): void {
    this.opened.set(open);
    void this.bridge.call(this.session().toolId, 'set_advanced', { is_open: open }).catch(() => undefined);
  }
}
