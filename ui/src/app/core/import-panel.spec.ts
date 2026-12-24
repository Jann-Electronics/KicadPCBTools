import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { Board } from './board';
import { ImportPanel } from './import-panel';

describe('ImportPanel', () => {
  it('closes with another board, but not when the connection is lost for a moment', async () => {
    const key = signal('a');
    TestBed.configureTestingModule({ providers: [provideRouter([{ path: '', children: [] }]), { provide: Board, useValue: { key } }] });
    const panel = TestBed.inject(ImportPanel);
    await panel.open();
    expect(panel.isOpen()).toBe(true);
    for (const [board, isOpen] of [['', true], ['a', true], ['b', false], ['a', false]] as const) {
      key.set(board);
      expect(panel.isOpen()).toBe(isOpen);
    }
  });
});
