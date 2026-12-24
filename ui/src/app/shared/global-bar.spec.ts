import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { vi } from 'vitest';

import { Bridge } from '../core/bridge';
import { ImportPanel } from '../core/import-panel';
import { GlobalBar } from './global-bar';

describe('GlobalBar', () => {
  async function open() {
    const sent: unknown[] = [];
    const answers: Record<string, unknown> = {
      start: { theme: 'light', kicadTheme: 'light' }, refill: 'all', on_top: true, board: { file: 'demo.kicad_pcb', project: 'C:/demo', kicad: '10.0.9' },
    };
    const call = async (_tool: string, command: string, args?: unknown) => {
      if (command.startsWith('set_')) sent.push([command, args]);
      return answers[command] ?? null;
    };
    TestBed.configureTestingModule({
      providers: [provideRouter([{ path: '', children: [] }, { path: 'tool', children: [] }]), { provide: Bridge, useValue: { call } }],
    });
    const bar: HTMLElement = TestBed.createComponent(GlobalBar).nativeElement;
    await vi.waitFor(() => expect(bar.querySelectorAll('select')).toHaveLength(2));
    await vi.waitFor(() => expect(bar.querySelector<HTMLButtonElement>('[aria-label^="Import"]')!.disabled).toBe(false));
    return { bar, sent };
  }

  it('changes the refill and the theme of every tool', async () => {
    const { bar, sent } = await open();
    const [refill, theme] = bar.querySelectorAll('select');
    refill.value = 'none';
    refill.dispatchEvent(new Event('change'));
    theme.value = 'dark';
    theme.dispatchEvent(new Event('change'));
    expect(sent).toEqual([['set_refill', { mode: 'none' }], ['set_theme', { theme: 'dark' }]]);
  });

  it('opens the import from the home page too', async () => {
    const { bar } = await open();
    await TestBed.inject(Router).navigateByUrl('/tool');
    await TestBed.inject(Router).navigateByUrl('/');
    bar.querySelector<HTMLButtonElement>('[aria-label^="Import"]')!.click();
    await vi.waitFor(() => expect(TestBed.inject(ImportPanel).isOpen()).toBe(true));
  });

  it('goes home to import, so no tool is in use', async () => {
    const { bar } = await open();
    const router = TestBed.inject(Router);
    await vi.waitFor(() => expect(bar.querySelector('strong')!.textContent).toBe('PCB Tools'));
    await router.navigateByUrl('/tool');
    await vi.waitFor(() => expect(bar.querySelector('strong')!.textContent).toBe('demo'));
    bar.querySelector<HTMLButtonElement>('[aria-label^="Import"]')!.click();
    await vi.waitFor(() => expect(TestBed.inject(ImportPanel).isOpen()).toBe(true));
    expect(router.url).toBe('/');
  });
});
