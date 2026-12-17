/** A physical layer of the board, from top to bottom. Dimensions in mm. */
export interface Layer {
  id: string;
  name: string;
  kind: 'copper' | 'core' | 'prepreg' | 'mask';
  material: string;
  thickness: number;
  er: number | null;
}

/** Geometry of a profile on a copper layer. `above` and `below` are the reference planes, or ''. */
export interface Line {
  used: boolean;
  above: string;
  below: string;
  width: number;
  gap: number;
  /** Distance to the ground copper on the same layer. When null it is the class clearance. */
  ground: number | null;
  /** Altium etch factor: T / ((W1 - W2) / 2). With 0 the section is rectangular. */
  etch: number;
  mask: boolean;
  /** Mask thickness beside the copper (C1) and on top (C2). When null it is the stackup one. */
  c1: number | null;
  c2: number | null;
  flipped: boolean;
}

export interface Profile {
  id: string;
  name: string;
  type: 'single' | 'pair';
  coplanar: boolean;
  target: number;
  tolerance: number;
  /** Layer that is shown and whose values go to the class. */
  layer: string;
  /** Net class it was applied to, or ''. */
  netClass: string;
  setClearance: boolean;
  lines: Record<string, Line>;
}

/** The cross section that solver.js understands. */
export interface Section {
  kind: 'single' | 'diff';
  coplanar: boolean;
  W1: number;
  etch: number;
  T: number;
  gap?: number;
  clr?: number;
  baseBottom: boolean;
  ys: number;
  slabs: { y0: number; y1: number; er: number }[];
  gndBottom: boolean;
  gndTop: boolean;
  mask: { er: number; c1: number; c2: number } | null;
}

export interface Cut {
  section: Section;
  structure: string;
  /** The only reference is above: the solver sees it mirrored, with the reference below. */
  mirrored: boolean;
}

const isCopper = (layer: Layer) => layer.kind === 'copper';

export function copperLayers(stackup: Layer[]): Layer[] {
  return stackup.filter(isCopper);
}

/** Copper layers that can be a reference for a layer, from nearest to farthest. */
export function references(stackup: Layer[], id: string): { above: Layer[]; below: Layer[] } {
  const index = stackup.findIndex((l) => l.id === id);
  return { above: stackup.slice(0, index).filter(isCopper).reverse(), below: stackup.slice(index + 1).filter(isCopper) };
}

/** The mask that covers an outer layer. */
export function maskOver(stackup: Layer[], id: string): Layer | undefined {
  const index = stackup.findIndex((l) => l.id === id);
  return [stackup[index - 1], stackup[index + 1]].find((l) => l?.kind === 'mask');
}

/** The saved geometry or a starting one, with references that exist in this stackup. */
export function lineOn(profile: Profile, id: string, stackup: Layer[]): Line {
  const { above, below } = references(stackup, id);
  const saved = profile.lines[id];
  const nearest = (layers: Layer[]) => layers[0]?.id ?? '';
  const line = saved ?? {
    used: !above.length || !below.length,
    above: nearest(above),
    below: nearest(below),
    width: 0.2,
    gap: 0.15,
    ground: null,
    etch: 0,
    mask: true,
    c1: null,
    c2: null,
    flipped: false,
  };
  const known = (layers: Layer[], reference: string) =>
    reference === '' || layers.some((l) => l.id === reference) ? reference : nearest(layers);
  return { ...line, above: known(above, line.above), below: known(below, line.below) };
}

export function topWidth({ W1, T, etch }: Pick<Section, 'W1' | 'T' | 'etch'>): number {
  return etch > 0 ? W1 - (2 * T) / etch : W1;
}

/** Turns the profile and the stackup into the solver cross section. Throws an Error with what must be fixed. */
export function cutOf(profile: Profile, id: string, stackup: Layer[], clearance: number): Cut {
  const index = stackup.findIndex((l) => l.id === id);
  if (index < 0) throw new Error('This layer is no longer on the board.');
  const layer = stackup[index];
  const line = lineOn(profile, id, stackup);
  const pair = profile.type === 'pair';
  const ground = line.ground ?? clearance;

  const missing = stackup.find((l) => !(l.thickness > 0) || (l.er !== null && !(l.er >= 1)));
  if (missing) throw new Error(`${missing.name} needs a thickness and a Dk in Board Setup > Physical Stackup.`);
  if (!line.above && !line.below) throw new Error('Choose at least one reference plane.');
  if (!(line.width > 0)) throw new Error('The width must be greater than zero.');
  if (pair && !(line.gap > 0)) throw new Error('The gap must be greater than zero.');
  if (profile.coplanar && !(ground > 0)) throw new Error('The distance to ground must be greater than zero.');
  if (!(line.etch >= 0)) throw new Error('The etch factor cannot be negative.');
  const measures = { W1: line.width, T: layer.thickness, etch: line.etch };
  if (!(topWidth(measures) > 0)) throw new Error('With this etch factor the top of the track has no width.');

  const cover = line.mask ? maskOver(stackup, id) : undefined;
  const mask = cover && { er: cover.er!, c1: line.c1 ?? cover.thickness, c2: line.c2 ?? cover.thickness };
  if (mask && !(mask.c1 >= 0 && mask.c2 >= 0)) throw new Error('The solder mask needs a thickness of zero or more.');

  const above = line.above ? stackup.findIndex((l) => l.id === line.above) : -1;
  const below = line.below ? stackup.findIndex((l) => l.id === line.below) : -1;
  const around = references(stackup, id);
  const surface = !around.above.length || !around.below.length;
  const mirrored = below < 0;

  const between = stackup.slice(above + 1, mirrored ? stackup.length : below);
  // On the surface the mask is not one more sheet: it covers the track.
  const sheets = (mirrored ? between : between.reverse()).filter((l) => !surface || l.kind !== 'mask');
  // Between inner tracks there is the resin around them.
  const fillEr = (copper: Layer) => {
    const at = stackup.indexOf(copper);
    const sides = [stackup[at - 1], stackup[at + 1]].filter((l) => l && l.er !== null);
    const order = ['prepreg', 'core', 'mask'];
    return sides.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))[0]?.er ?? 1;
  };
  const slabs: Section['slabs'] = [];
  let y = 0;
  let ys = 0;
  for (const sheet of sheets) {
    const own = sheet === layer;
    if (own) ys = y;
    const er = own && surface ? 1 : (sheet.er ?? fillEr(sheet));
    slabs.push({ y0: y, y1: y + sheet.thickness, er });
    y += sheet.thickness;
  }

  // The wide side of an inner track faces the core.
  let baseBottom = true;
  if (!surface) {
    const coreAbove = stackup[index - 1]?.kind === 'core';
    const coreBelow = stackup[index + 1]?.kind === 'core';
    const coreUnder = !coreAbove || coreBelow;
    baseBottom = (mirrored ? !coreUnder : coreUnder) !== line.flipped;
  }

  const section: Section = {
    kind: pair ? 'diff' : 'single',
    coplanar: profile.coplanar,
    ...measures,
    ...(pair ? { gap: line.gap } : {}),
    ...(profile.coplanar ? { clr: ground } : {}),
    baseBottom,
    ys,
    slabs,
    gndBottom: true,
    gndTop: above >= 0 && below >= 0,
    mask: mask ?? null,
  };
  const base = surface ? 'Microstrip' : section.gndTop ? 'Stripline' : 'Embedded microstrip';
  return { section, structure: profile.coplanar ? `${base}, coplanar` : base, mirrored };
}

export function isComplete(profile: Profile): boolean {
  const numbers = [profile.target, profile.tolerance];
  for (const line of Object.values(profile.lines)) {
    numbers.push(line.width, line.gap, line.ground ?? 0, line.etch);
    if (line.mask) numbers.push(line.c1 ?? 0, line.c2 ?? 0);
  }
  return numbers.every(Number.isFinite);
}
