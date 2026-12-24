import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { vi } from 'vitest';

import { viaFindings } from '../shared/via-review';
import { Bridge, BridgeError } from './bridge';
import { boardChange, runningJobs } from './job';
import { Warnings } from './warnings';

const GROUP = { id: 'g', net: 'GND', vias: 10, loose: 0, unfilled: 0, off: 4, bare: 0, marks: { off: 'm1' } };

@Component({ template: '' })
class Empty {}

describe('Warnings', () => {
  let answers: Record<string, unknown>;
  let calls: [string, string, any][];
  let warnings: Warnings;
  const texts = () => warnings.all().map(({ tool, text }) => `${tool}: ${text}`);

  beforeEach(() => {
    calls = [];
    runningJobs.set(0);
    answers = {
      'app board': { file: 'a.kicad_pcb', project: 'a', kicad: '10' },
      'app ignored': [], 'app file_problem': '',
      'route-shielding review': [GROUP], 'via-stitching review': [],
      'impedance-profiles saved': { stackup: [], classes: [], profiles: [] },
      'label-editor placed': { labels: [], overlaps: [['a', 'b', 'm']] },
      'board-rotate angle': 30,
    };
    const call = async (tool: string, command: string, args: unknown) => {
      calls.push([tool, command, args]);
      const answer = answers[`${tool} ${command}`];
      if (answer instanceof Error) throw answer;
      return answer;
    };
    TestBed.configureTestingModule({ providers: [provideRouter([{ path: '**', component: Empty }]), { provide: Bridge, useValue: { call } }] });
    warnings = TestBed.inject(Warnings);
    TestBed.tick();
  });

  const reviewed = async () => {
    await vi.waitFor(() => {
      TestBed.tick();
      expect(warnings.of('project-exporter').length).toBe(1);
    }, 3000);
  };

  it('gathers what each tool finds, and hides what is ignored until it changes', async () => {
    await reviewed();
    // Each tool is loaded on its own, and the last one can take a bit more.
    await vi.waitFor(() => expect(texts().length).toBe(3), 3000);
    expect(texts()).toEqual([
      'route-shielding: 4 of 10 vias no longer keep their gap to the track. Edit the group to place them again.',
      'label-editor: 2 drawings overlap.',
      'project-exporter: The board is turned 30° from home, and the files would come out turned.',
    ]);
    warnings.ignore(warnings.of('route-shielding')[0]);
    expect(warnings.of('route-shielding')).toEqual([]);
    expect(warnings.ignored()).toBe(1);
    expect(calls.at(-2)).toEqual(['app', 'set_ignored', { board: 'a|a.kicad_pcb', warnings: ['route-shielding off g=m1'] }]);

    answers['route-shielding review'] = [{ ...GROUP, marks: { off: 'm2' } }];
    boardChange.set({ tool: 'route-shielding' });
    TestBed.tick();
    await vi.waitFor(() => expect(warnings.of('route-shielding')[0]?.text).toContain('4 of 10'), 3000);
    warnings.ignore(warnings.of('route-shielding')[0]);
    expect(calls.at(-1)).toEqual(['route-shielding', 'remember', { group_ids: ['g'], accept: true }]);
    warnings.showIgnored();
    expect(warnings.of('route-shielding').length).toBe(1);
  });

  it('keeps the last ones while KiCad is busy, and waits for a running operation', async () => {
    await reviewed();
    answers['route-shielding review'] = new BridgeError('busy', 'KiCad is busy');
    boardChange.set({ tool: 'route-shielding' });
    TestBed.tick();
    const reads = () => calls.filter(([tool, command]) => tool === 'route-shielding' && command === 'review').length;
    await vi.waitFor(() => expect(reads()).toBe(2), 3000);
    expect(warnings.of('route-shielding').length).toBe(1);

    runningJobs.set(1);
    await TestBed.inject(Router).navigateByUrl('/x');
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(reads()).toBe(2);
  });

  it('remembers the groups that were never seen', async () => {
    answers['route-shielding review'] = [{ ...GROUP, off: 0, unsaved: true }];
    await reviewed();
    expect(calls).toContainEqual(['route-shielding', 'remember', { group_ids: ['g'], accept: false }]);
    expect(warnings.of('route-shielding')).toEqual([]);
  });

  it('says how many vias of all the groups are wrong', () => {
    const row = { ...GROUP, off: 0 };
    const said = (...rows: object[]) => viaFindings(rows.map((r) => ({ ...row, ...r }))).map(({ text }) => text);
    expect(said({ loose: 1 })).toEqual(['1 of 10 vias no longer joins two layers.']);
    expect(said({ loose: 10 }, { id: 'h', loose: 10 })).toEqual(['All 20 vias no longer join two layers.']);
    expect(said({ bare: 3.2, route: 'SIG' }, { id: 'h', bare: 5, route: 'SIG' })).toEqual(['5 mm of SIG is without shielding. Edit the group to add it.']);
    expect(said({ bare: 3.2, route: 'SIG', partial: true })).toEqual(['3.2 mm of SIG is without shielding. Ignore this if it is on purpose.']);
    expect(said({ unfilled: 3 }, {})).toEqual(['3 of 10 vias wait for a zone to be filled. Press B in KiCad.']);
  });
});
