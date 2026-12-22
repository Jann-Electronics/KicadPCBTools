import { Bridge } from '../../core/bridge';
import { Finding } from '../../core/warnings';
import { FieldSolver, keyOf } from './field-solver';
import { changesFor, clearanceFor, differs, NetClass, queryKey, Setup, Tracks, widthField } from './net-class';
import { copperLayers, cutOf, lineOn, Profile } from './profile';
import { countTracks, nameOf } from './wording';

const ID = 'impedance-profiles';
const solver = new FieldSolver();
const solved = new Map<string, number>();

/** The profiles that were applied and the board no longer follows. */
export async function review(bridge: Bridge): Promise<Finding[]> {
  const setup = await bridge.call<Setup & { profiles: Profile[] }>(ID, 'saved');
  const applied = setup.profiles.flatMap((profile) => {
    const target = setup.classes.find((c) => c.name === profile.netClass);
    return target ? [{ profile, target }] : [];
  });
  const tracks = new Map<string, Tracks[]>();
  for (const { profile } of applied) {
    const key = queryKey(profile);
    if (!tracks.has(key)) tracks.set(key, await bridge.call<Tracks[]>(ID, 'tracks', { name: profile.netClass, field: widthField(profile) }));
  }
  const off = applied.flatMap(({ profile }) => {
    const wrong = tracks.get(queryKey(profile))!.filter((t) => differs(profile, t, setup.stackup));
    return wrong.length ? [{ profile, wrong, count: wrong.reduce((sum, t) => sum + t.count, 0) }] : [];
  });
  const stale = applied.filter(({ profile, target }) => isStale(profile, target, setup));
  const missed: { profile: Profile; ohms: string }[] = [];
  for (const { profile } of applied) {
    const ohms = await offTarget(profile, setup);
    if (ohms) missed.push({ profile, ohms });
  }
  const count = off.reduce((sum, { count }) => sum + count, 0);
  const about = (list: { profile: Profile }[]) => list.map(({ profile }) => nameOf(profile)).join(', ');
  return [
    ...(count ? [{ key: `tracks ${off.map(({ profile, wrong }) => `${profile.id}=${JSON.stringify(wrong.map((t) => [t.layer, t.width, t.gap, t.count]))}`).join(' ')}`, text: `${countTracks(count)} ${count === 1 ? 'does' : 'do'} not have the width or gap of ${about(off)}.` }] : []),
    ...(stale.length ? [{ key: `class ${stale.map(({ profile, target }) => `${profile.id}=${JSON.stringify(target)}`).join(' ')}`, text: `The net class has other values than ${about(stale)}.` }] : []),
    ...(missed.length ? [{ key: `target ${missed.map(({ profile, ohms }) => `${profile.id}=${ohms}`).join(' ')}`, text: `With this stackup, ${missed.map(({ profile, ohms }) => `${nameOf(profile)} gives ${ohms} Ω`).join(', ')}.` }] : []),
  ];
}

function isStale(profile: Profile, target: NetClass, setup: Setup): boolean {
  return changesFor(profile, target, setup).some((change) => !change.same);
}

/** What the worst layer gives if it is out of tolerance, or ''. */
async function offTarget(profile: Profile, setup: Setup): Promise<string> {
  let worst = 0;
  let ohms = '';
  for (const layer of copperLayers(setup.stackup).filter(({ id }) => lineOn(profile, id, setup.stackup).used)) {
    try {
      const { section } = cutOf(profile, layer.id, setup.stackup, clearanceFor(profile, setup));
      const key = keyOf(section);
      const found = solved.get(key) ?? (await solver.impedance(section));
      solved.set(key, found);
      const deviation = Math.abs(found / profile.target - 1) * 100;
      if (deviation > profile.tolerance && deviation > worst) [worst, ohms] = [deviation, found.toFixed(1)];
    } catch {
      // The screen of the tool says what is missing.
    }
  }
  return ohms;
}
