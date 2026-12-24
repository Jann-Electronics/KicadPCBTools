import { Profile } from './profile';

/** What Apply is going to do. */
export interface Plan {
  name: string;
  create: boolean;
  /** Whether the net class gets other values. */
  updates: boolean;
  tracks: number;
}

export function countTracks(count: number): string {
  return count === 1 ? '1 track' : `${count} tracks`;
}

export function applyLabel({ name, create, updates, tracks }: Plan): string {
  if (create) return `Create class ${name}`;
  if (updates) return tracks ? `Update ${name} and ${countTracks(tracks)}` : `Update class ${name}`;
  return tracks ? `Change ${countTracks(tracks)}` : 'Nothing to change';
}

/** The line under each profile. `off` is null while its tracks are not known. */
export function boardStatus(netClass: string, stale: boolean, off: number | null): { text: string; warn: boolean } {
  if (!netClass) return { text: 'No net class yet', warn: false };
  const wrong = [...(stale ? ['class differs'] : []), ...(off ? [`${countTracks(off)} ${off === 1 ? 'differs' : 'differ'}`] : [])];
  return { text: `${netClass}: ${wrong.join(', ') || (off === null ? 'class up to date' : 'up to date')}`, warn: !!wrong.length };
}

type Named = Pick<Profile, 'name' | 'type' | 'target'>;

/** Without a name of its own, a profile is called by what it is, and follows its type and target. */
export function defaultName({ type, target }: Omit<Named, 'name'>): string {
  return `${type === 'pair' ? 'Pair' : 'Single'}${target > 0 ? ` ${target} Ω` : ''}`;
}

export function nameOf(profile: Named): string {
  return profile.name.trim() || defaultName(profile);
}
