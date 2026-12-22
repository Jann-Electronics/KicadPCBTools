import { Result, summarize } from './import-project';

const result = (error = ''): Result => ({ id: 'bom', name: 'BOM', tool: 'project-exporter', done: error ? '' : 'imported', error });

describe('import from another project', () => {
  it('says what was done and what failed', () => {
    expect(summarize([result()])).toEqual({ title: 'Imported into this project', detail: 'BOM: imported.', tone: 'ok' });
    expect(summarize([result(), result('Damaged')])).toMatchObject({ title: '1 of 2 imported', tone: 'warn' });
    expect(summarize([result('Damaged')]).tone).toBe('error');
  });
});
