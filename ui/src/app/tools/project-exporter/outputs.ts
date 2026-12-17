export type Kind =
  | 'schematic-pdf' | 'layers-pdf' | 'views-3d' | 'gerbers' | 'odb' | 'ipc2581' | 'dxf'
  | 'bom' | 'pnp' | 'model-3d' | 'netlist' | 'drc' | 'erc';

export interface Page {
  name: string;
  layers: string[];
  mirror: boolean;
}

export type Options = Record<string, boolean | string | string[] | Page[]>;

export interface Output {
  id: string;
  kind: Kind;
  enabled: boolean;
  folder: string;
  file: string;
  options: Options;
}

export interface Config {
  base: string;
  outputs: Output[];
}

export interface Layer {
  name: string;
  label: string;
}

export interface Group {
  name: string;
  kinds: Kind[];
}

export const GROUPS: Group[] = [
  { name: 'Documentation', kinds: ['schematic-pdf', 'layers-pdf', 'views-3d'] },
  { name: 'Fabrication', kinds: ['gerbers', 'odb', 'ipc2581', 'dxf'] },
  { name: 'Assembly', kinds: ['bom', 'pnp'] },
  { name: '3D and reports', kinds: ['model-3d', 'netlist', 'drc', 'erc'] },
];

interface Info {
  name: string;
  about: string;
  /** The file coordinates change if the board is turned with Board Rotate. */
  turns?: boolean;
}

export const KINDS: Record<Kind, Info> = {
  'schematic-pdf': { name: 'Schematic PDF', about: 'Every sheet of the schematic in one file.' },
  'layers-pdf': { name: 'Layers PDF', about: 'One file with the pages you choose. Each page can combine layers.', turns: true },
  'views-3d': { name: '3D views', about: 'Pictures of the board with its components.' },
  gerbers: { name: 'Gerbers and drills', about: 'What most manufacturers ask for.', turns: true },
  odb: { name: 'ODB++', about: 'The whole board in one file, for manufacturers that accept it.', turns: true },
  ipc2581: { name: 'IPC-2581', about: 'The whole board in one open format file.', turns: true },
  dxf: { name: 'DXF drawing', about: 'Layers for mechanical design, such as the board outline.', turns: true },
  bom: { name: 'BOM', about: 'The list of components to buy.' },
  pnp: { name: 'Pick and Place', about: 'The position of each component for assembly.', turns: true },
  'model-3d': { name: '3D model', about: 'The board as a solid model.', turns: true },
  netlist: { name: 'Netlist', about: 'The connections of the schematic or of the board.' },
  drc: { name: 'DRC report', about: 'Checks the board and reports what breaks the design rules.' },
  erc: { name: 'ERC report', about: 'Checks the electrical rules of the schematic.' },
};

/** These two have a single configuration per project. */
export const isTable = (kind: Kind): kind is 'bom' | 'pnp' => kind === 'bom' || kind === 'pnp';

export function readsBoard(output: Output): boolean {
  if (output.kind === 'netlist') return output.options['format'] === 'ipc-d-356';
  return !isTable(output.kind) && !readsSchematic(output);
}

export function readsSchematic(output: Output): boolean {
  if (output.kind === 'netlist') return output.options['format'] !== 'ipc-d-356';
  return output.kind === 'schematic-pdf' || output.kind === 'erc';
}

const EXTENSIONS: Record<string, string> = {
  'schematic-pdf': '.pdf', 'layers-pdf': '.pdf', gerbers: '.zip', odb: '.zip', ipc2581: '.xml', dxf: '.dxf',
  kicad: '.net', spice: '.cir', 'ipc-d-356': '.d356', report: '.rpt',
};
const INVALID = /[<>:"/\\|?*]/g;

export function fillVariables(text: string, variables: Record<string, string>): string {
  return text.replace(/\$\{([A-Z_]+)\}/g, (whole, name: string) => variables[name] ?? whole);
}

const isAbsolute = (path: string) => /^([a-z]:)?[\\/]/i.test(path);

/** What the output is going to write, relative to the project folder if it is inside it. */
export function targetOf(output: Output, base: string, variables: Record<string, string>): string {
  const own = output.folder.trim();
  const template = own.startsWith('${KIPRJMOD}') || isAbsolute(own) ? own : [base.trim(), own].filter(Boolean).join('/');
  const project = tidy(variables['KIPRJMOD'] ?? '');
  let folder = tidy(fillVariables(template, variables));
  if (project && `${folder}/`.toLowerCase().startsWith(`${project}/`.toLowerCase())) folder = folder.slice(project.length + 1);

  const format = output.options['format'] as string;
  const extension = EXTENSIONS[output.kind] ?? EXTENSIONS[format] ?? `.${format}`;
  let name = fillVariables(output.file, variables).replace(INVALID, '_').trim().replace(/[. ]+$/, '');
  if (name.toLowerCase().endsWith(extension)) name = name.slice(0, -extension.length);
  if (output.kind === 'gerbers' && !output.options['zip']) return folder ? `${folder}/` : 'Project folder';
  if (output.kind === 'views-3d' && format === 'png') name += '-*';
  return [folder, name + extension].filter(Boolean).join('/');
}

const tidy = (path: string) => path.replace(/[\\/]+/g, '/').replace(/\/$/, '');

/** The path without the common folder, which is already shown in the title. */
export function withoutBase(path: string, base: string, variables: Record<string, string>): string {
  const common = `${tidy(fillVariables(base.trim(), variables))}/`;
  return common !== '/' && path.length > common.length && path.startsWith(common) ? path.slice(common.length) : path;
}

/** The name of each output, with a number if there are several of the same kind. */
export function nameOutputs(outputs: Output[]): Record<string, string> {
  const seen: Partial<Record<Kind, number>> = {};
  return Object.fromEntries(
    outputs.map(({ id, kind }) => {
      const count = (seen[kind] = (seen[kind] ?? 0) + 1);
      return [id, count > 1 ? `${KINDS[kind].name} ${count}` : KINDS[kind].name];
    }),
  );
}

/** A new output with an id and a file name that do not clash with the existing ones. */
export function addOutput(outputs: Output[], fresh: Output): Output[] {
  const taken = new Set(outputs.map((output) => output.id));
  let number = 1;
  while (taken.has(number > 1 ? `${fresh.kind}-${number}` : fresh.kind)) number++;
  const suffix = number > 1 ? `-${number}` : '';
  return [...outputs, { ...structuredClone(fresh), id: fresh.kind + suffix, file: fresh.file + suffix }];
}

export const canAdd = (kind: Kind, outputs: Output[]) => !isTable(kind) || !outputs.some((output) => output.kind === kind);

/** Layer colors in the KiCad default theme. */
const COLORS: Record<string, string> = {
  'F.Cu': '#c83434', 'B.Cu': '#4d7fc4', 'F.Adhes': '#840084', 'B.Adhes': '#000084', 'F.Paste': '#b4a09a', 'B.Paste': '#00c2c2',
  'F.SilkS': '#f2eda1', 'B.SilkS': '#e8b2a7', 'F.Mask': '#d864ff', 'B.Mask': '#02ffee', 'Dwgs.User': '#c2c2c2',
  'Cmts.User': '#5994dc', 'Eco1.User': '#b4dbd2', 'Eco2.User': '#d8c852', 'Edge.Cuts': '#d0d2cd', Margin: '#ff26e2',
  'F.CrtYd': '#ff26e2', 'B.CrtYd': '#26e9ff', 'F.Fab': '#afafaf', 'B.Fab': '#585d84',
};
const INNER = ['#7fc87f', '#ce7d2c', '#4fcbcb', '#db628b', '#a7a5c6', '#28ccd9', '#e8b2a7', '#f2eda1'];

export function layerColor(name: string): string {
  const inner = /^In(\d+)\.Cu$/.exec(name);
  return inner ? INNER[(Number(inner[1]) - 1) % INNER.length] : (COLORS[name] ?? '#8c9bb0');
}
