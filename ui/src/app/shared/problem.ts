import { Component, input, output } from '@angular/core';

/** Takes the place of the content when the board could not be read. */
@Component({
  selector: 'app-problem',
  template: `
    <p>{{ message() }}</p>
    <button class="btn" type="button" (click)="retry.emit()">Try again</button>
  `,
  styles: `
    :host { place-self: center; display: grid; justify-items: center; gap: 14px; max-width: 46ch; padding: 24px; text-align: center; }
  `,
})
export class Problem {
  readonly message = input.required<string>();
  readonly retry = output();
}
