import { FIELDS } from './option-fields';
import { addOutput, canAdd, GROUPS, isTable, Kind, KINDS, nameOutputs, Options, Output, readsBoard, targetOf, withoutBase } from './outputs';

const variables = { KIPRJMOD: 'C:\\work\\demo', PROJECTNAME: 'demo', REVISION: 'B' };
const output = (kind: Kind, options: Options = {}, change: Partial<Output> = {}): Output => ({
  id: kind, kind, enabled: true, folder: 'doc', file: '${PROJECTNAME}', options, ...change,
});

describe('targetOf', () => {
  it('joins the output folder, the own folder and the name', () => {
    expect(targetOf(output('layers-pdf'), 'outputs\\${REVISION}', variables)).toBe('outputs/B/doc/demo.pdf');
    expect(targetOf(output('layers-pdf', {}, { folder: '' }), '', variables)).toBe('demo.pdf');
  });

  it('leaves the output folder when the own one is complete', () => {
    expect(targetOf(output('erc', { format: 'json' }, { folder: '${KIPRJMOD}/other' }), 'outputs', variables)).toBe('other/demo.json');
    expect(targetOf(output('odb', {}, { folder: 'D:\\fab' }), 'outputs', variables)).toBe('D:/fab/demo.zip');
  });

  it('shows the path without the common folder', () => {
    expect(withoutBase('outputs/B/doc/a.pdf', 'outputs\\${REVISION}', variables)).toBe('doc/a.pdf');
    expect(withoutBase('other/a.pdf', 'outputs', variables)).toBe('other/a.pdf');
    expect(withoutBase('a.pdf', '', variables)).toBe('a.pdf');
  });

  it('follows the format', () => {
    expect(targetOf(output('bom', { format: 'xlsx' }), '', variables)).toBe('doc/demo.xlsx');
    expect(targetOf(output('netlist', { format: 'spice' }), '', variables)).toBe('doc/demo.cir');
    expect(targetOf(output('gerbers', { zip: false }), '', variables)).toBe('doc/');
    expect(targetOf(output('views-3d', { format: 'png' }), '', variables)).toBe('doc/demo-*.png');
  });

  it('cleans the name like Python does', () => {
    expect(targetOf(output('layers-pdf', {}, { file: '${PROJECTNAME}:${REVISION}.pdf' }), '', variables)).toBe('doc/demo_B.pdf');
    expect(targetOf(output('layers-pdf', {}, { file: '${OTHER}' }), '', variables)).toBe('doc/${OTHER}.pdf');
  });
});

describe('outputs', () => {
  it('gives repeated outputs their own id, name and file', () => {
    const outputs = addOutput(addOutput([output('gerbers')], output('gerbers')), output('gerbers'));
    expect(outputs.map((o) => o.id)).toEqual(['gerbers', 'gerbers-2', 'gerbers-3']);
    expect(outputs[1].file).toBe('${PROJECTNAME}-2');
    expect(Object.values(nameOutputs(outputs))).toEqual(['Gerbers and drills', 'Gerbers and drills 2', 'Gerbers and drills 3']);
  });

  it('allows only one BOM', () => {
    expect(canAdd('bom', [output('bom')])).toBe(false);
    expect(canAdd('drc', [output('drc')])).toBe(true);
  });

  it('knows which ones read the saved board', () => {
    expect((['bom', 'pnp', 'erc', 'schematic-pdf'] as Kind[]).some((kind) => readsBoard(output(kind)))).toBe(false);
    expect(readsBoard(output('gerbers'))).toBe(true);
    expect(readsBoard(output('netlist', { format: 'ipc-d-356' }))).toBe(true);
    expect(readsBoard(output('netlist', { format: 'kicad' }))).toBe(false);
  });

  it('has a group and options for every kind', () => {
    const kinds = Object.keys(KINDS) as Kind[];
    expect(GROUPS.flatMap((group) => group.kinds).sort()).toEqual([...kinds].sort());
    expect(kinds.filter((kind) => !isTable(kind) && !FIELDS[kind])).toEqual([]);
  });
});
