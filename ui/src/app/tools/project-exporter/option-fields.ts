import { Kind, Options } from './outputs';

interface Base {
  name: string;
  label: string;
  hint?: string;
  /** If it returns false, the field does nothing and is not shown. */
  when?: (options: Options) => boolean;
}

export type Field =
  | (Base & { type: 'check' | 'text' | 'layers' | 'pages' })
  | (Base & { type: 'file'; pick: 'sheet' | 'image'; empty: string })
  | (Base & { type: 'choice'; choices: { value: string; label: string }[] })
  | (Base & { type: 'several'; choices: { value: string; label: string }[] });

export interface Section {
  title: string;
  fields: Field[];
}

const choices = (...pairs: [string, string][]) => pairs.map(([value, label]) => ({ value, label }));
const UNITS = choices(['mm', 'mm'], ['in', 'in']);
const REPORT = choices(['report', 'Text'], ['json', 'JSON']);
const sheet = (when?: Base['when']): Field => ({
  type: 'file', name: 'sheet', label: 'Drawing sheet', pick: 'sheet', empty: 'The one of the project', when,
});
const withDrills = (options: Options) => options['drills'] === true;
const inExcellon = (options: Options) => withDrills(options) && options['drillFormat'] === 'excellon';

/** The options of each output. The BOM and the Pick and Place have their own screen. */
export const FIELDS: Partial<Record<Kind, Section[]>> = {
  'schematic-pdf': [
    { title: 'Page', fields: [sheet(), { type: 'check', name: 'blackAndWhite', label: 'Black and white' }] },
  ],
  'layers-pdf': [
    { title: 'Pages', fields: [{ type: 'pages', name: 'pages', label: 'Pages' }] },
    {
      title: 'All pages',
      fields: [
        {
          type: 'choice', name: 'scale', label: 'Scale',
          choices: choices(['fit', 'Fit'], ['1', '1:1'], ['1.5', '1.5:1'], ['2', '2:1'], ['3', '3:1']),
        },
        {
          type: 'choice', name: 'drillMarks', label: 'Drill marks',
          choices: choices(['none', 'None'], ['small', 'Small'], ['actual', 'Actual size']),
        },
        { type: 'check', name: 'border', label: 'Border and title block' },
        { type: 'check', name: 'references', label: 'References of the components' },
        { type: 'check', name: 'values', label: 'Values of the components' },
        { type: 'check', name: 'blackAndWhite', label: 'Black and white' },
        sheet((options) => options['border'] === true),
      ],
    },
  ],
  'views-3d': [
    {
      title: 'Views',
      fields: [{
        type: 'several', name: 'views', label: 'Views',
        choices: choices(['top', 'Top'], ['bottom', 'Bottom'], ['isometric', 'Isometric'], ['front', 'Front'], ['back', 'Back'],
          ['left', 'Left'], ['right', 'Right']),
      }],
    },
    {
      title: 'Picture',
      fields: [
        { type: 'choice', name: 'format', label: 'Save as', choices: choices(['pdf', 'One PDF'], ['png', 'PNG per view']) },
        { type: 'choice', name: 'quality', label: 'Quality', choices: choices(['basic', 'Fast'], ['high', 'High']) },
        {
          type: 'text', name: 'preset', label: 'Preset',
          hint: 'The name of an appearance preset saved in the 3D viewer of KiCad. If it does not exist, KiCad ignores it without a warning.',
        },
        {
          type: 'file', name: 'logo', label: 'Logo', pick: 'image', empty: 'Without logo',
          when: (options) => options['format'] === 'pdf',
        },
      ],
    },
  ],
  gerbers: [
    { title: 'Layers', fields: [{ type: 'layers', name: 'layers', label: 'Layers' }] },
    {
      title: 'Gerbers',
      fields: [
        { type: 'choice', name: 'origin', label: 'Origin', choices: choices(['drill', 'Drill/place origin'], ['absolute', 'Page corner']) },
        { type: 'check', name: 'zip', label: 'One ZIP with all the files' },
        { type: 'check', name: 'refill', label: 'Refill the zones first, slower on large boards' },
        { type: 'check', name: 'protelNames', label: 'Protel file extensions, such as .gtl and .gbl' },
        { type: 'check', name: 'subtractMask', label: 'Remove silkscreen over the solder mask openings' },
        { type: 'check', name: 'x2', label: 'Extended X2 format' },
        { type: 'check', name: 'netAttributes', label: 'Net names in the copper layers' },
        { type: 'check', name: 'apertureMacros', label: 'Aperture macros' },
      ],
    },
    {
      title: 'Drills',
      fields: [
        { type: 'check', name: 'drills', label: 'Include the drill files' },
        {
          type: 'choice', name: 'drillFormat', label: 'Format', when: withDrills,
          choices: choices(['excellon', 'Excellon'], ['gerber', 'Gerber X2']),
        },
        { type: 'choice', name: 'drillUnits', label: 'Units', choices: UNITS, when: inExcellon },
        {
          type: 'choice', name: 'ovalHoles', label: 'Oval holes', when: inExcellon,
          choices: choices(['route', 'Route'], ['alternate', 'Drill G85']),
        },
        { type: 'check', name: 'separateHoles', label: 'Separate file for holes without plating', when: inExcellon },
        { type: 'check', name: 'drillMap', label: 'Drill map', when: withDrills },
      ],
    },
  ],
  odb: [
    {
      title: 'Options',
      fields: [
        { type: 'choice', name: 'units', label: 'Units', choices: UNITS },
        { type: 'check', name: 'refill', label: 'Refill the zones first, slower on large boards' },
      ],
    },
  ],
  ipc2581: [
    {
      title: 'Options',
      fields: [
        { type: 'choice', name: 'units', label: 'Units', choices: UNITS },
        { type: 'choice', name: 'version', label: 'Version', choices: choices(['B', 'B'], ['C', 'C']) },
      ],
    },
  ],
  dxf: [
    { title: 'Layers', fields: [{ type: 'layers', name: 'layers', label: 'Layers' }] },
    { title: 'Options', fields: [{ type: 'choice', name: 'units', label: 'Units', choices: UNITS }] },
  ],
  'model-3d': [
    {
      title: 'Model',
      fields: [
        {
          type: 'choice', name: 'format', label: 'Format',
          choices: choices(['step', 'STEP'], ['glb', 'GLB'], ['pdf', '3D PDF'], ['stl', 'STL']),
        },
        { type: 'check', name: 'components', label: 'Components' },
        {
          type: 'check', name: 'dnp', label: 'Components marked DNP (do not place)',
          when: (options) => options['components'] === true,
        },
        { type: 'check', name: 'copper', label: 'Tracks, pads and zones' },
        { type: 'check', name: 'silkscreen', label: 'Silkscreen and solder mask' },
      ],
    },
  ],
  netlist: [
    {
      title: 'Options',
      fields: [{
        type: 'choice', name: 'format', label: 'Format',
        choices: choices(['kicad', 'KiCad'], ['spice', 'SPICE'], ['ipc-d-356', 'IPC-D-356']),
        hint: 'IPC-D-356 comes from the board and is for the electrical test. The others come from the schematic.',
      }],
    },
  ],
  drc: [
    {
      title: 'Report',
      fields: [
        { type: 'choice', name: 'format', label: 'Format', choices: REPORT },
        { type: 'check', name: 'warnings', label: 'Include warnings' },
        { type: 'check', name: 'parity', label: 'Compare the board with the schematic' },
        { type: 'check', name: 'refill', label: 'Refill the zones first, slower on large boards' },
      ],
    },
  ],
  erc: [
    {
      title: 'Report',
      fields: [
        { type: 'choice', name: 'format', label: 'Format', choices: REPORT },
        { type: 'check', name: 'warnings', label: 'Include warnings' },
      ],
    },
  ],
};
