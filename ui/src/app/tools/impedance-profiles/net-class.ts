import { copperLayers, Layer, lineOn, Profile } from './profile';

type ValueName = 'trackWidth' | 'pairWidth' | 'pairGap' | 'clearance';

/** A null value is inherited from Default. */
export type NetClass = { name: string } & Record<ValueName, number | null>;

/** Routed tracks of the class with the same dimensions on one layer, in mm. Without 'gap' they do not run next to the other one of the pair. */
export interface Tracks {
  layer: string;
  width: number;
  gap: number | null;
  count: number;
  length: number;
  /** Locked, or in a length tuning pattern, or paired with one that is. */
  locked: number;
  tuned: number;
}

/** What a profile is compared with. */
export interface Setup {
  stackup: Layer[];
  classes: NetClass[];
}

/** KiCad stores nanometers: less than that is not a difference. */
export function same(a: number, b: number): boolean {
  return Math.abs(a - b) < 1e-6;
}

/** The track gap is read to the micron. */
export function nearly(a: number, b: number): boolean {
  return Math.abs(a - b) < 6e-4;
}

export function widthField(profile: Profile | null): 'pairWidth' | 'trackWidth' {
  return profile?.type === 'pair' ? 'pairWidth' : 'trackWidth';
}

/** The tracks depend on the class and on whether they are read as pairs. */
export function queryKey(profile: Profile): string {
  return `${widthField(profile)} ${profile.netClass}`;
}

/** The layer whose values go to the class: the chosen one if the profile uses it, or else the first it uses. */
export function layerOf(profile: Profile | null, stackup: Layer[]): Layer | null {
  const copper = copperLayers(stackup);
  const used = profile ? copper.filter((l) => lineOn(profile, l.id, stackup).used) : [];
  const candidates = used.length ? used : copper;
  return candidates.find((l) => l.id === profile?.layer) ?? candidates.at(0) ?? null;
}

export function classClearance(profile: Profile, classes: NetClass[]): number {
  const find = (name: string) => classes.find((c) => c.name === name)?.clearance;
  return find(profile.netClass) ?? find('Default') ?? 0.2;
}

/** The clearance the class will end up with: its own, or the one the profile sets. */
export function clearanceFor(profile: Profile, { stackup, classes }: Setup): number {
  const own = profile.coplanar && profile.setClearance ? profile.lines[layerOf(profile, stackup)?.id ?? '']?.ground : null;
  return own ?? classClearance(profile, classes);
}

/** What the profile would write in the class. */
export function changesFor(profile: Profile, target: NetClass | null, setup: Setup) {
  const layer = layerOf(profile, setup.stackup);
  if (!layer) return [];
  const line = lineOn(profile, layer.id, setup.stackup);
  const base = setup.classes.find((c) => c.name === 'Default');
  const change = (name: ValueName, label: string, after: number) => {
    const own = target?.[name] ?? null;
    const now = own ?? base?.[name] ?? null;
    return { name, label, after, now, inherited: own === null, same: now !== null && same(now, after) };
  };
  const changes =
    profile.type === 'pair'
      ? [change('pairWidth', 'Pair width', line.width), change('pairGap', 'Pair gap', line.gap)]
      : [change('trackWidth', 'Track width', line.width)];
  if (profile.coplanar && profile.setClearance) changes.push(change('clearance', 'Clearance', line.ground ?? clearanceFor(profile, setup)));
  return changes;
}

/** Whether the profile gives other dimensions to these tracks. */
export function differs(profile: Profile, { layer, width, gap }: Tracks, stackup: Layer[]): boolean {
  if (!copperLayers(stackup).some((l) => l.id === layer)) return false;
  const line = lineOn(profile, layer, stackup);
  return line.used && !(same(line.width, width) && nearly(gap ? line.gap : 0, gap ?? 0));
}
