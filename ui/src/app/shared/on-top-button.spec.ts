import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';

import { Bridge } from '../core/bridge';
import { OnTopButton } from './on-top-button';

describe('OnTopButton', () => {
  async function open(saved: boolean, set: (args: unknown) => Promise<null>) {
    const bridge = { call: (_tool: string, command: string, args?: unknown) => (command === 'on_top' ? Promise.resolve(saved) : set(args)) };
    TestBed.configureTestingModule({ providers: [{ provide: Bridge, useValue: bridge }] });
    const button: HTMLButtonElement = TestBed.createComponent(OnTopButton).nativeElement.querySelector('button');
    await vi.waitFor(() => expect(button.ariaPressed ?? button.getAttribute('aria-pressed')).toBe(String(saved)));
    return button;
  }

  it('starts as it was saved and turns it on and off', async () => {
    const sent: unknown[] = [];
    const button = await open(false, async (args) => (sent.push(args), null));
    button.click();
    await vi.waitFor(() => expect(button.getAttribute('aria-pressed')).toBe('true'));
    button.click();
    await vi.waitFor(() => expect(button.getAttribute('aria-pressed')).toBe('false'));
    expect(sent).toEqual([{ on: true }, { on: false }]);
  });

  it('goes back if the window could not change', async () => {
    const set = vi.fn().mockRejectedValue(new Error('no'));
    const button = await open(false, set);
    button.click();
    await vi.waitFor(() => expect(set).toHaveBeenCalled());
    await vi.waitFor(() => expect(button.getAttribute('aria-pressed')).toBe('false'));
  });
});
