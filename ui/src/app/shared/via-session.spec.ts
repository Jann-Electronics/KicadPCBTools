import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';

import { Bridge } from '../core/bridge';
import { ViaPreview } from './via-preview';
import { describeVias, INNER_ZONES_BLOCK, ViaResult, ViaSession } from './via-session';

const BOARD = { outline: '', bounds: [0, 0, 10, 10], zones: [], tracks: [], pads: [], vias: [], holes: [] };
const PLAN = { vias: [[1, 1]], skipped: 0, skipped_inner_zones: 0, problem: '', route: [], arrows: '', zones: [], focus: null };
const RESULT: ViaResult = {
  placed: 1, skipped: 0, skipped_inner_zones: 0, cancelled: false, group_error: '', refilled: true, refill_error: '',
};

@Component({ selector: 'app-screen', imports: [ViaPreview], template: '<app-via-preview [session]="session" />' })
class Screen {
  readonly session = new ViaSession<object>('tool', { read: () => ({}), write: () => undefined, valid: () => true });
}

describe('ViaSession', () => {
  it('says that the preview failed after placing, and recovers', async () => {
    let busy = false;
    const answers: Record<string, () => unknown> = {
      board: () => ({ file: 'a.kicad_pcb', project: 'a', kicad: '10' }),
      defaults: () => ({
        nets: ['GND'],
        options: { net: 'GND', copper: 0.5, drill: 0.3, clearance: 0.1, refill: true, cross: false },
      }),
      nets: () => ['GND'],
      selection: () => [],
      apply: () => {
        busy = true;
        return RESULT;
      },
      preview: () => {
        if (busy) throw new Error('KiCad is busy.');
        return { ...PLAN, board: BOARD };
      },
    };
    const bridge = {
      call: async (_tool: string, command: string) => answers[command](),
      progress: async () => null,
      cancel: async () => undefined,
    };
    TestBed.configureTestingModule({ imports: [Screen], providers: [{ provide: Bridge, useValue: bridge }] });
    const fixture = TestBed.createComponent(Screen);
    document.body.append(fixture.nativeElement);
    const { session } = fixture.componentInstance;
    const text = () => fixture.nativeElement.textContent as string;
    await vi.waitFor(() => expect(session.plan().vias.length).toBe(1));

    await session.place((result) => describeVias(result, 'Placed', [], ''));
    await vi.waitFor(() => expect(text()).toContain('could not be updated. KiCad is busy.'));
    expect(session.board()).toBeNull();
    expect(session.job.state()).toMatchObject({ kind: 'done', title: 'Placed' });

    busy = false;
    session.reload();
    await vi.waitFor(() => expect(text()).not.toContain('could not be updated'));
    expect(session.board()).toEqual(BOARD);
  });
});

describe('describeVias', () => {
  it('says when inner planes leave no room', () => {
    const none = describeVias({ ...RESULT, placed: 0, skipped: 5, skipped_inner_zones: 5 }, '', [], 'Other reason.');
    expect(none.detail).toBe(INNER_ZONES_BLOCK);
  });
});
