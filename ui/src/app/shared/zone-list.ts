import { Component, computed, input, model, OnDestroy } from '@angular/core';

import { ViaSession, ZoneRow } from './via-session';

export function toggled(ids: string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id];
}

/** Copper zones with a check box each. The one under the pointer is outlined here and in the preview. */
@Component({
  selector: 'app-zone-list',
  template: `
    <header>
      <h3>{{ heading() }}</h3>
      <span class="muted">{{ zones().length }} found</span>
    </header>
    @if (hint()) {
      <p class="hint">{{ hint() }}</p>
    }
    <div class="table">
      <div class="line head">
        <label class="check">
          <input
            type="checkbox"
            [checked]="marked() === zones().length"
            [indeterminate]="marked() > 0 && marked() < zones().length"
            (change)="markAll($any($event.target).checked)"
          />
          <span>{{ marked() === zones().length ? 'All marked' : marked() + ' marked' }}</span>
        </label>
        <span class="num" title="Filled area, all the layers of the zone together">Copper</span>
        <span class="num">Vias</span>
      </div>
      <ul>
        @for (zone of zones(); track zone.id) {
          <li
            [class.hovered]="session().hovered() === zone.id"
            [class.off]="!isMarked(zone.id)"
            (pointerenter)="session().hovered.set(zone.id)"
            (pointerleave)="session().hovered.set('')"
          >
            <div class="line">
              <label class="check">
                <input type="checkbox" [checked]="isMarked(zone.id)" (change)="toggle(zone.id)" />
                <span class="name">
                  <span class="title" [title]="title(zone)">{{ title(zone) }}</span>
                  <span class="layers">
                    @for (layer of zone.layers; track layer) {
                      <span class="layer" [class.front]="layer === 'F.Cu'" [class.back]="layer === 'B.Cu'">{{ layer }}</span>
                    }
                  </span>
                </span>
              </label>
              <span class="num">{{ area(zone.copper) }}</span>
              <span class="num">{{ zone.vias ?? '' }}</span>
            </div>
            @if (zone.problem || forced().includes(zone.id)) {
              <details [open]="forced().includes(zone.id)">
                <summary [class.done]="zone.done">{{ zone.problem || 'Copper on one layer only' }}</summary>
                @if (zone.advice) {
                  <p>{{ zone.advice }}</p>
                }
                @if (zone.oneLayer) {
                  <label class="check">
                    <input type="checkbox" [checked]="forced().includes(zone.id)" (change)="force(zone.id)" />
                    <span>Place vias anyway. The DRC will report them as dangling.</span>
                  </label>
                }
              </details>
            }
          </li>
        }
      </ul>
    </div>
  `,
  styles: `
    :host { display: grid; gap: 6px; margin-top: 14px; }
    header { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
    h3 { font-size: 1em; font-weight: 640; }
    .muted { color: var(--muted); font-size: 13px; }
    .table { border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
    .line { display: grid; grid-template-columns: minmax(0, 1fr) 74px 44px; align-items: start; gap: 6px; }
    .line > .num { padding-top: 1px; text-align: right; font-size: 13px; }
    .head { padding: 7px 10px; border-bottom: 1px solid var(--line); color: var(--muted); font-size: 13px; }
    ul { max-height: 380px; margin: 0; padding: 0; overflow-y: auto; list-style: none; }
    li { padding: 7px 10px; }
    li + li { border-top: 1px solid var(--line); }
    li.hovered { background: var(--accent-soft); }
    li.off .name, li.off .line > .num { opacity: 0.6; }
    .name { display: grid; gap: 2px; min-width: 0; }
    .title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .layers { display: flex; flex-wrap: wrap; gap: 2px 8px; color: var(--muted); font-size: 12px; }
    .layer::before { content: ''; display: inline-block; width: 8px; height: 8px; margin-right: 4px; border-radius: 2px; background: #7f93ab; }
    .layer.front::before { background: var(--kc-front); }
    .layer.back::before { background: var(--kc-back); }
    details { margin: 4px 0 0 24px; font-size: 13px; }
    summary { color: var(--warn); cursor: pointer; }
    summary.done { color: var(--muted); }
    details p { margin: 4px 0; color: var(--muted); }
  `,
})
export class ZoneList implements OnDestroy {
  readonly session = input.required<ViaSession<any>>();
  readonly heading = input.required<string>();
  readonly hint = input('');
  readonly zones = input.required<ZoneRow[]>();
  readonly listed = model.required<string[]>();
  /** The list has the zones that are not marked. */
  readonly inverted = input(false);
  /** Zones filled even if their vias connect nothing. */
  readonly forced = model<string[]>([]);

  protected readonly marked = computed(() => this.zones().filter((zone) => this.isMarked(zone.id)).length);

  ngOnDestroy(): void {
    this.session().hovered.set('');
  }

  protected isMarked(id: string): boolean {
    return this.listed().includes(id) !== this.inverted();
  }

  protected title(zone: ZoneRow): string {
    return this.inverted() ? zone.name : [zone.net || 'No net', zone.name].filter(Boolean).join(', ');
  }

  protected area(mm2: number): string {
    return mm2 ? `${mm2 < 100 ? mm2 : Math.round(mm2)} mm\u00b2` : '-';
  }

  protected toggle(id: string): void {
    this.listed.update((ids) => toggled(ids, id));
  }

  protected markAll(mark: boolean): void {
    this.listed.set(mark === this.inverted() ? [] : this.zones().map((zone) => zone.id));
  }

  protected force(id: string): void {
    this.forced.update((ids) => toggled(ids, id));
  }
}
