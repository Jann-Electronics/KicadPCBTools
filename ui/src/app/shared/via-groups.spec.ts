import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';

import { Bridge } from '../core/bridge';
import { ViaActions } from './via-actions';
import { ViaGroups } from './via-groups';
import { ViaSession } from './via-session';

const VALUES = { net: 'GND', copper: 0.5, drill: 0.3, clearance: 0.1, refill: true };
const GROUPS = ['a', 'b'].map((id) => ({ id, name: id, net: 'GND', vias: 1, created: 0, copper: 0.5, options: { copper: 0.8 } }));
const ANSWERS: Record<string, unknown> = {
  board: { file: 'a.kicad_pcb', project: 'a', kicad: '10' },
  defaults: { nets: ['GND'], options: VALUES },
  nets: ['GND'],
  selection: [],
  groups: GROUPS,
  highlight_group: [[1, 1]],
  preview: { vias: [[1, 1]], skipped: 0, reason: '', problem: '', route: [], arrows: '', zones: [], focus: null, board: null },
};

@Component({
  selector: 'app-screen',
  imports: [ViaActions, ViaGroups],
  template: '<app-via-groups [session]="session" /><app-via-actions [session]="session" hint="" />',
})
class Screen {
  readonly session = new ViaSession<object>('tool', { read: () => ({}), write: () => undefined, valid: () => true });
}

describe('ViaGroups', () => {
  it('lets go of the group with a second click and when the edit is cancelled', async () => {
    const calls: string[] = [];
    const bridge = {
      call: async (_tool: string, command: string) => {
        calls.push(command);
        return ANSWERS[command];
      },
      progress: async () => null,
      cancel: async () => undefined,
    };
    TestBed.configureTestingModule({
      imports: [Screen],
      providers: [provideRouter([]), { provide: Bridge, useValue: bridge }],
    });
    const fixture = TestBed.createComponent(Screen);
    const page: HTMLElement = fixture.nativeElement;
    document.body.append(page);
    const { session } = fixture.componentInstance;
    const press = async (text: string) => {
      const find = () => [...page.querySelectorAll('button')].find((b) => b.textContent!.includes(text) && !b.disabled);
      await vi.waitFor(() => expect(find()).toBeTruthy());
      find()!.click();
    };
    const cleared = () => calls.filter((c) => c === 'clear_highlight').length;

    await press('1 vias');
    await vi.waitFor(() => expect(session.chosen()).not.toBeNull());
    await vi.waitFor(() => expect(page.querySelector('li.selected .btn:not(:disabled)')).toBeTruthy());
    await press('1 vias');
    await vi.waitFor(() => expect(session.chosen()).toBeNull());
    expect(cleared()).toBe(1);

    await press('Edit');
    await vi.waitFor(() => expect(session.copper()).toBe(0.8));
    await press('Cancel edit');
    await vi.waitFor(() => expect(session.chosen()).toBeNull());
    expect(session.copper()).toBe(0.5);
    expect(page.querySelector('li.selected')).toBeNull();
    expect(cleared()).toBe(2);
  });
});
