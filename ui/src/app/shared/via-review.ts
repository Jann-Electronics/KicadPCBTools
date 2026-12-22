import { Bridge } from '../core/bridge';
import { Finding } from '../core/warnings';

/** A group with vias that no longer do their work. Each number is how many of `vias`. */
export interface GroupReview {
  id: string;
  net: string;
  vias: number;
  /** With copper of their net on fewer than two layers. */
  loose: number;
  /** In a zone that is not filled. */
  unfilled: number;
  /** Without a track at the gap they were placed with. */
  off: number;
  /** Length of the route that got no vias beside it, in mm. */
  bare: number;
  /** The nets of the route. */
  route?: string;
  /** Made before what it left without vias was kept. */
  partial?: boolean;
  /** Nothing is kept yet of where its vias are. */
  unsaved?: boolean;
  /** Each one changes when what it is about changes. */
  marks: Partial<Record<Kind | 'bare', string>>;
}

type Kind = 'loose' | 'unfilled' | 'off';

const total = (rows: GroupReview[], kind: Kind) => rows.reduce((sum, row) => sum + row[kind], 0);

/** What is wrong with these groups, one text for each kind. */
export function viaFindings(rows: GroupReview[], accept?: (groups: string[]) => void): Finding[] {
  const found = (kind: Kind, text: (count: string, one: boolean) => string): Finding[] => {
    const own = rows.filter((row) => row[kind]);
    const count = total(own, kind);
    if (!count) return [];
    const all = own.reduce((sum, row) => sum + row.vias, 0);
    return [{
      key: `${kind} ${own.map((row) => `${row.id}=${row.marks[kind]}`).join(' ')}`,
      text: text(count === all && count > 1 ? `All ${count} vias` : `${count} of ${all} vias`, count === 1),
      ...(kind === 'off' && accept && { onIgnore: () => accept(own.map(({ id }) => id)) }),
    }];
  };
  const bare = rows.filter((row) => row.bare);
  return [
    ...found('off', (count, one) => `${count} no longer ${one ? 'keeps its' : 'keep their'} gap to the track. Edit the group to place ${one ? 'it' : 'them'} again.`),
    ...(bare.length ? [{
      key: `bare ${bare.map((row) => `${row.id}=${row.marks.bare}`).join(' ')}`,
      text: `${lengthsOf(bare)} without shielding. ${bare.some((row) => !row.partial) ? 'Edit the group to add it.' : 'Ignore this if it is on purpose.'}`,
    }] : []),
    ...found('loose', (count, one) => `${count} no longer ${one ? 'joins' : 'join'} two layers.`),
    ...found('unfilled', (count, one) => `${count} ${one ? 'waits' : 'wait'} for a zone to be filled. Press B in KiCad.`),
  ];
}

export function reviewVias(tool: string) {
  return async (bridge: Bridge): Promise<Finding[]> => {
    const rows = (await bridge.call<GroupReview[]>(tool, 'review')) ?? [];
    const remember = (groups: string[], accept: boolean) =>
      bridge.call(tool, 'remember', { group_ids: groups, accept }).catch(() => undefined);
    const unsaved = rows.filter((row) => row.unsaved).map(({ id }) => id);
    if (unsaved.length) await remember(unsaved, false);
    return viaFindings(rows, (groups) => void remember(groups, true));
  };
}

/** Two groups can be beside the same route, which counts once. */
function lengthsOf(rows: GroupReview[]): string {
  const longest = new Map<string, number>();
  for (const { route = '', bare } of rows) longest.set(route, Math.max(bare, longest.get(route) ?? 0));
  const texts = [...longest].map(([route, mm]) => `${+mm.toFixed(1)} mm of ${route}`);
  return `${texts.join(', ')} ${texts.length === 1 ? 'is' : 'are'}`;
}
