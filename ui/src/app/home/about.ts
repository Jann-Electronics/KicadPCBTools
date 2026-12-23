import { Component } from '@angular/core';

import { version } from '../../../package.json';

/** The button of the home page that says who makes the plugin and which version it is. */
@Component({
  selector: 'app-about',
  template: `
    <button type="button" class="btn small" (click)="dialog.showModal()">About</button>
    <dialog #dialog aria-labelledby="about-title" (click)="$event.target === dialog && dialog.close()">
      <div class="content">
        <svg viewBox="0 0 48 48" width="56" height="56" aria-hidden="true">
          <rect width="48" height="48" rx="9" fill="#006655" />
          <path d="M6 6h14v14H6ZM6 28h14v14H6ZM28 28h14v14H28Z" fill="#e0b95c" />
          <rect x="28" y="6" width="14" height="14" rx="1.5" fill="#fff" transform="rotate(45 35 13)" />
        </svg>
        <div>
          <h2 id="about-title">PCB Tools</h2>
          <p class="num">Version {{ version }}</p>
          <p>By Jann Electronics</p>
          <a href="https://jannelectronics.com" target="_blank" rel="noopener">jannelectronics.com</a>
        </div>
        <button type="button" class="btn small" autofocus (click)="dialog.close()">Close</button>
      </div>
    </dialog>
  `,
  styles: `
    dialog { padding: 0; border: 1px solid var(--line-strong); border-radius: 12px; background: var(--surface); color: var(--text); font-size: 14px; }
    dialog::backdrop { background: rgb(0 0 0 / 45%); }
    .content { display: grid; grid-template-columns: auto 1fr; gap: 16px 18px; min-width: 300px; padding: 22px; }
    h2 { margin-bottom: 4px; font-size: 1.25rem; }
    a { color: var(--accent); }
    .btn.small { justify-self: end; }
    .content > .btn { grid-column: 1 / -1; }
  `,
})
export class About {
  protected readonly version = version;
}
