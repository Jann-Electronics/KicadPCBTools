import { Component, computed, input, signal } from '@angular/core';

import { NumberField } from './number-field';

const LIGHT_MM_GHZ = 299.792458;

/** A twentieth of the wavelength inside the board, in mm, rounded down to 0.05. */
export function maxSpacing(ghz: number, dielectric: number): number {
  return Math.floor(LIGHT_MM_GHZ / ghz / Math.sqrt(dielectric) / 20 / 0.05 + 1e-9) / 20;
}

/** Warns if the vias are too far apart for the highest frequency of the board. It never changes the value. */
@Component({
  selector: 'app-frequency-hint',
  imports: [NumberField],
  template: `
    <details>
      <summary>Check against a frequency</summary>
      <div class="fields">
        <app-number-field label="Highest frequency" unit="GHz" [step]="0.1" [(value)]="frequency" [error]="frequencyError()" />
        <app-number-field label="Dielectric (Er)" unit="" [step]="0.1" [min]="1" [(value)]="dielectric" />
        @if (maximum(); as mm) {
          <p class="result">Theoretical maximum: <strong class="num">{{ mm }} mm</strong>. Closer is fine too.</p>
          @if (value() > mm + 1e-9) {
            <p class="result warn" role="status">{{ value() }} mm is above it: the vias may let {{ frequency() }} GHz through.</p>
          }
        }
        <p class="hint">The maximum is a twentieth of the wavelength. 4.3 is typical of FR4. In digital signals, what counts is how fast the edges are, not the clock.</p>
      </div>
    </details>
  `,
  styles: `
    summary { color: var(--muted); font-size: 13px; cursor: pointer; }
    .fields { display: grid; gap: 10px; margin-top: 10px; padding-left: 12px; border-left: 2px solid var(--line); }
    .result { font-size: 13px; }
    .warn { color: var(--warn); }
  `,
})
export class FrequencyHint {
  /** The distance between vias to check, in mm. */
  readonly value = input.required<number>();

  protected readonly frequency = signal(2.4);
  protected readonly dielectric = signal(4.3);
  protected readonly frequencyError = computed(() => (this.frequency() <= 0 ? 'Must be greater than 0.' : ''));
  /** NaN while a field is not valid. */
  protected readonly maximum = computed(() =>
    this.frequency() > 0 && this.dielectric() >= 1 ? Math.max(maxSpacing(this.frequency(), this.dielectric()), 0.05) : NaN,
  );
}
