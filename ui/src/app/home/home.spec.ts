import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { vi } from 'vitest';

import { Bridge } from '../core/bridge';
import { ImportPanel } from '../core/import-panel';
import { Home } from './home';

describe('Home', () => {
  it('says that the refill is off in every tool until something is chosen', async () => {
    const sent: unknown[] = [];
    const answers: Record<string, unknown> = { start: { theme: 'light', kicadTheme: 'light' }, refill: 'none', refill_notice: true };
    const bridge = {
      call: async (_tool: string, command: string, args?: unknown) => {
        if (command === 'set_refill') sent.push(args);
        return answers[command] ?? null;
      },
      progress: async () => null,
      cancel: async () => undefined,
    };
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: Bridge, useValue: bridge }] });
    const page: HTMLElement = TestBed.createComponent(Home).nativeElement;
    await vi.waitFor(() => expect(page.querySelector('.notice')).toBeTruthy());
    [...page.querySelectorAll('button')].find((button) => button.textContent === 'Turn it on')!.click();
    await vi.waitFor(() => expect(page.querySelector('.notice')).toBeNull());
    expect(sent).toEqual([{ mode: 'all' }]);
  });

  it('closes the import when it is left, so that the tools can ask for it again', async () => {
    const bridge = { call: async () => null, progress: async () => null, cancel: async () => undefined };
    TestBed.configureTestingModule({
      providers: [provideRouter([{ path: '', component: Home }, { path: 'tool', children: [] }]), { provide: Bridge, useValue: bridge }],
    });
    const harness = await RouterTestingHarness.create('/');
    const panel = TestBed.inject(ImportPanel);
    await panel.open();
    expect(panel.isOpen()).toBe(true);
    await harness.navigateByUrl('/tool');
    expect(panel.isOpen()).toBe(false);
    await panel.open();
    expect(panel.isOpen()).toBe(true);
  });
});
