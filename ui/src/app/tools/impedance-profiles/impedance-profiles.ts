import { Component, computed, DestroyRef, effect, inject, linkedSignal, signal, untracked } from '@angular/core';

import { Bridge, messageOf } from '../../core/bridge';
import { Job } from '../../core/job';
import { boardLoader } from '../../core/loader';
import { pollWhileVisible } from '../../core/poll';
import { Glyph } from '../../shared/glyph';
import { JobStatus } from '../../shared/job-status';
import { NumberField } from '../../shared/number-field';
import { Segmented } from '../../shared/segmented';
import { ToolPage } from '../../shared/tool-page';
import { CrossSection } from './cross-section';
import { FieldSolver, GAPS, keyOf, Result } from './field-solver';
import { copperLayers, Cut, cutOf, isComplete, Layer, Line, lineOn, maskOver, Profile, references, topWidth } from './profile';
import { applyLabel, boardStatus, countTracks, defaultName, nameOf } from './wording';

type ValueName = 'trackWidth' | 'pairWidth' | 'pairGap' | 'clearance';

/** A null value is inherited from Default. */
type NetClass = { name: string } & Record<ValueName, number | null>;

interface State {
  /** Project folder, or '' if the board has not been saved. */
  folder: string;
  stackup: Layer[];
  classes: NetClass[];
}

/** Routed tracks of the class with the same dimensions on one layer, in mm. Without 'gap' they do not run next to the other one of the pair. */
interface Tracks {
  layer: string;
  width: number;
  gap: number | null;
  count: number;
  length: number;
  /** Locked, or in a length tuning pattern, or paired with one that is. */
  locked: number;
  tuned: number;
}

interface Checks {
  /** From Board Setup > Constraints, in mm. */
  minTrackWidth: number;
  /** Without one, the values are KiCad's defaults. */
  hasStackup: boolean;
  /** Copper layers with a zone. */
  planes: string[];
}

/** Tracks of a layer that run where their reference plane has no copper. */
interface Uncovered {
  layer: string;
  plane: string;
  /** Without fill it cannot be known. */
  filled: boolean;
  length: number;
  /** Ids. */
  tracks: string[];
}

interface Applied {
  classes: NetClass[];
  resized: number;
  /** Tracks that could not be moved. */
  stuck: number;
}

interface Case {
  profile: Profile;
  layer: Layer;
  line: Line;
  /** Distance to ground, already resolved. */
  ground: number;
  cut?: Cut;
  error?: string;
}

interface Reading {
  ohms: string;
  deviation: string;
  tone: 'ok' | 'bad' | '';
}

const ID = 'impedance-profiles';
const TRASH = 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13M10.5 11v5M13.5 11v5';
const SAVE_DELAY_MS = 300;

@Component({
  selector: 'app-impedance-profiles',
  imports: [CrossSection, Glyph, JobStatus, NumberField, Segmented, ToolPage],
  templateUrl: './impedance-profiles.html',
  styleUrl: './impedance-profiles.css',
})
export class ImpedanceProfiles {
  private readonly bridge = inject(Bridge);
  private readonly solver = new FieldSolver();
  protected readonly job = new Job(this.bridge);
  protected readonly busy = computed(() => this.job.state().kind === 'running');

  protected readonly folder = signal('');
  protected readonly stackup = signal<Layer[]>([], { equal: sameJson });
  protected readonly classes = signal<NetClass[]>([], { equal: sameJson });
  protected readonly profiles = signal<Profile[]>([]);
  private readonly selectedId = signal('');
  private readonly saved = signal('[]');
  protected readonly saveError = signal('');
  /** Id of the profile that waits for an answer. */
  protected readonly deleting = signal('');

  protected readonly types = [
    { value: 'single' as const, label: 'Single' },
    { value: 'pair' as const, label: 'Differential' },
  ];
  protected readonly profile = computed(
    () => this.profiles().find((p) => p.id === this.selectedId()) ?? this.profiles().at(0) ?? null,
  );
  private readonly copper = computed(() => copperLayers(this.stackup()));
  /** Layer being looked at. Which one feeds the net class is chosen apart, so looking changes nothing. */
  private readonly viewed = linkedSignal({ source: () => this.profile()?.id, computation: () => '' });
  protected readonly layer = computed(() => this.copper().find((l) => l.id === this.viewed()) ?? this.layerOf(this.profile()));
  protected readonly showField = signal(true);

  protected readonly mask = computed(() => maskOver(this.stackup(), this.layer()?.id ?? ''));

  protected readonly isInner = computed(() => {
    const { above, below } = references(this.stackup(), this.layer()?.id ?? '');
    return !!above.length && !!below.length;
  });

  private readonly cases = computed(() =>
    this.profiles().flatMap((profile) => this.copper().map((layer) => this.caseOf(profile, layer))),
  );
  protected readonly current = computed(
    () => this.cases().find((c) => c.profile === this.profile() && c.layer === this.layer()) ?? null,
  );
  /** The layer whose values go to the net class. */
  protected readonly source = computed(
    () => this.cases().find((c) => c.profile === this.profile() && c.layer === this.layerOf(this.profile())) ?? null,
  );
  protected readonly solution = computed(() => {
    const result = this.resultOf(this.current());
    return result && 'solution' in result ? result.solution : null;
  });
  protected readonly lineError = computed(() => this.errorOf(this.current()));
  protected readonly sourceError = computed(() => this.errorOf(this.source()));

  /** W2: what is left of the width after the etch. */
  protected readonly narrowWidth = computed(() => {
    const { line, layer } = this.current()!;
    const width = topWidth({ W1: line.width, T: layer.thickness, etch: line.etch });
    return width > 0 ? `${+width.toFixed(4)} mm` : '-';
  });

  protected readonly rows = computed(() =>
    this.cases()
      .filter((c) => c.profile === this.profile())
      .map((c) => {
        const { above, below } = references(this.stackup(), c.layer.id);
        const shown = c.line.used || c === this.current();
        return {
          ...c,
          shown,
          reading: shown ? this.reading(c) : null,
          planes: [
            { side: 'above' as const, layers: above, chosen: c.line.above },
            { side: 'below' as const, layers: below, chosen: c.line.below },
          ].filter((p) => p.layers.length),
        };
      }),
  );
  protected readonly list = computed(() =>
    this.profiles().map((profile) => {
      const readings = this.cases().filter((c) => c.profile === profile && c.line.used).map((c) => this.reading(c));
      const target = this.classes().find((c) => c.name === profile.netClass);
      const stale = !!target && this.changesFor(profile, target).some((c) => !c.same);
      const tracks = this.tracksByQuery().get(queryKey(profile));
      const off = tracks?.filter((t) => this.differs(profile, t)).reduce((sum, t) => sum + t.count, 0) ?? null;
      return {
        profile,
        reading: readings.find((r) => r.tone === 'bad') ?? readings.at(0),
        status: boardStatus(target?.name ?? '', stale, off),
      };
    }),
  );

  protected readonly target = computed(() => this.classes().find((c) => c.name === this.profile()?.netClass) ?? null);
  private readonly suggestedName = computed(() => {
    const profile = this.profile();
    return profile ? profile.netClass || `${profile.type === 'pair' ? 'DP' : 'SE'}${profile.target}` : '';
  });
  protected readonly newName = linkedSignal(() => this.suggestedName());
  protected readonly newNameError = computed(() => {
    const name = this.newName().trim();
    if (!name || name.includes(',')) return 'Write a name without commas.';
    return this.classes().some((c) => c.name === name) ? 'This class exists. Choose it in the list.' : '';
  });
  protected readonly changes = computed(() => {
    const profile = this.profile();
    return profile ? this.changesFor(profile, this.target()) : [];
  });
  protected readonly pendingValues = computed(() => this.changes().filter((c) => !this.target() || !c.same));
  protected readonly upToDate = computed(() => !!this.target() && !this.pendingValues().length);
  /** Other profile layers with their own dimensions: the class stores a single value for all of them. */
  protected readonly differing = computed(() => {
    const source = this.source();
    if (!source) return false;
    const pair = source.profile.type === 'pair';
    return this.inUse().some(
      ({ line }) => !same(line.width, source.line.width) || (pair && !same(line.gap, source.line.gap)),
    );
  });

  protected readonly clearance = computed(() => this.clearanceFor(this.profile()!));
  /** Layers that use a distance to ground other than the class one. */
  protected readonly otherGround = computed(() => {
    if (!this.profile()?.coplanar) return [];
    return this.inUse()
      .filter((c) => !same(c.ground, this.clearance()))
      .map((c) => `${c.ground} mm on ${c.layer.name}`);
  });

  private readonly checks = signal<Checks | null>(null, { equal: sameJson });
  protected readonly noStackup = computed(() => this.checks()?.hasStackup === false);
  protected readonly minWidth = computed(() => this.checks()?.minTrackWidth ?? 0);
  protected readonly inUse = computed(() => {
    const source = this.source();
    return this.cases().filter((c) => c.profile === source?.profile && (c.line.used || c === source));
  });
  /** Widths below the minimum of the board. */
  protected readonly tooThin = computed(() =>
    this.inUse().filter((c) => c.line.width < this.minWidth() - 1e-6).map((c) => `${c.line.width} mm on ${c.layer.name}`),
  );
  /** Layers in use that do not reach the target, like after changing it without fitting the width. */
  protected readonly offTarget = computed(() =>
    this.inUse()
      .map((c) => ({ name: c.layer.name, reading: this.reading(c) }))
      .filter(({ reading }) => reading.tone === 'bad' && reading.deviation)
      .map(({ name, reading }) => `${name} gives ${reading.ohms}`),
  );
  /** Reference layers without a copper zone. */
  protected readonly emptyPlanes = computed(() => {
    const planes = this.checks()?.planes;
    if (!planes) return [];
    const used = new Set(this.inUse().flatMap(({ line }) => [line.above, line.below]));
    return this.copper().filter((l) => used.has(l.id) && !planes.includes(l.id)).map((l) => l.name);
  });

  /** Of every class with a profile, so the list can tell how each one is. */
  private readonly tracksByQuery = signal<ReadonlyMap<string, Tracks[]>>(new Map());
  private readonly queries = computed(
    () => {
      const known = this.profiles().filter((p) => this.classes().some((c) => c.name === p.netClass));
      return [...new Map(known.map((p) => [queryKey(p), { name: p.netClass, field: widthField(p) }]))].sort(([a], [b]) => a.localeCompare(b));
    },
    { equal: sameJson },
  );
  private readonly tracks = computed(
    () => {
      const profile = this.profile();
      return (profile && this.target() && this.tracksByQuery().get(queryKey(profile))) || [];
    },
    { equal: sameJson },
  );
  protected readonly tracksError = signal('');
  protected readonly tracksState = computed(() => {
    const profile = this.profile();
    if (profile && this.tracksByQuery().has(queryKey(profile))) return 'ready';
    return this.tracksError() ? 'failed' : 'reading';
  });
  /** Whether the tracks of length tuning patterns change too. */
  protected readonly withTuned = signal(false);
  /** Widths the user prefers to keep, like the thin segments that reach a pad. */
  private readonly kept = signal<ReadonlySet<string>>(new Set());
  private reads = 0;
  private readonly widthField = computed(() => widthField(this.profile()));
  /** Each layer with its own width: a routed track does not depend on the single class value. */
  protected readonly routed = computed(() => {
    const profile = this.profile();
    if (!profile || !this.target()) return [];
    return this.tracks().flatMap((group) => {
      const layer = this.copper().find((l) => l.id === group.layer);
      if (!layer) return [];
      const key = `${group.layer} ${group.width} ${group.gap}`;
      const planned = this.caseOf(profile, layer);
      const after = planned.line.used && planned.cut ? { width: planned.line.width, gap: group.gap && planned.line.gap } : null;
      // A pair track that runs alone has no differential impedance.
      const apart = profile.type === 'pair' && group.gap === null;
      const now = apart ? null : this.caseOf(profile, layer, { width: group.width, gap: group.gap ?? 0 });
      const changes = !!after && this.differs(profile, group);
      const free = group.count - group.locked - (this.withTuned() ? 0 : group.tuned);
      return [{ ...group, key, name: layer.name, used: planned.line.used, now, after, changes, free, resize: changes && free > 0 && !this.kept().has(key) }];
    });
  });
  protected readonly wrong = computed(() => this.routed().filter((t) => t.changes));
  protected readonly right = computed(() => this.routed().filter((t) => !t.changes));
  protected readonly rightSummary = computed(() => {
    const total = (groups: Tracks[]) => groups.reduce((sum, t) => sum + t.count, 0);
    const matching = total(this.right().filter((t) => t.after));
    const outside = total(this.right().filter((t) => !t.used));
    const unknown = total(this.right().filter((t) => t.used && !t.after));
    return [
      ...(matching ? [`${countTracks(matching)} already right`] : []),
      ...(outside ? [`${countTracks(outside)} on layers without this profile`] : []),
      ...(unknown ? [`${countTracks(unknown)} waiting for valid measures`] : []),
    ].join(', ');
  });
  private readonly changing = computed(() => this.routed().filter((t) => t.changes && !this.kept().has(t.key)));
  protected readonly toResize = computed(() => this.routed().filter((t) => t.resize));
  protected readonly resizeCount = computed(() => this.toResize().reduce((sum, t) => sum + t.free, 0));
  protected readonly lockedCount = computed(() => this.changing().reduce((sum, t) => sum + t.locked, 0));
  protected readonly tunedCount = computed(() => this.changing().reduce((sum, t) => sum + t.tuned, 0));
  /** Whether any pair has to move apart or closer. */
  protected readonly moves = computed(() =>
    this.toResize().some((t) => t.gap !== null && !nearly(t.width + t.gap, t.after!.width + t.after!.gap!)),
  );
  /** Distance between the centers of the longest pair on each profile layer. */
  private readonly centres = computed(() => {
    const longest = new Map<string, Tracks>();
    for (const t of this.routed()) {
      if (t.gap !== null && t.after && t.length > (longest.get(t.layer)?.length ?? 0)) longest.set(t.layer, t);
    }
    return new Map([...longest].map(([layer, t]) => [layer, t.width + t.gap!]));
  });
  protected readonly canKeepCentres = computed(() => this.moves() && this.canFit());
  protected readonly unusedLayers = computed(() => [...new Set(this.routed().filter((t) => !t.used).map((t) => t.name))]);

  private readonly uncovered = signal<Uncovered[]>([], { equal: sameJson });
  private uncoveredReads = 0;
  private readonly planeQuery = computed(
    () => {
      const name = this.target()?.name;
      const layers = new Set(this.tracks().map((t) => t.layer));
      const references = this.inUse()
        .filter((c) => layers.has(c.layer.id))
        .map(({ layer, line }) => [layer.id, [line.above, line.below].filter(Boolean)]);
      return name && references.length ? { name, field: this.widthField(), references: Object.fromEntries(references) } : null;
    },
    { equal: sameJson },
  );
  protected readonly offPlane = computed(() =>
    this.uncovered().filter((u) => u.filled).map((u) => ({ ...u, layer: this.layerName(u.layer), plane: this.layerName(u.plane) })),
  );
  protected readonly unfilled = computed(() => [
    ...new Set(this.uncovered().filter((u) => !u.filled).map((u) => this.layerName(u.plane))),
  ]);

  protected readonly targetError = computed(() => (this.profile()!.target > 0 ? '' : 'Use more than 0 Ω.'));
  protected readonly toleranceError = computed(() => (this.profile()!.tolerance > 0 ? '' : 'Use more than 0%.'));
  protected readonly canFit = computed(() => {
    const profile = this.profile();
    return !this.busy() && !!profile && isComplete(profile) && profile.target > 0;
  });
  protected readonly canApply = computed(
    () =>
      !this.busy() && !!this.source()?.cut && (!this.upToDate() || !!this.resizeCount()) &&
      (this.target() ? this.tracksState() === 'ready' : !this.newNameError()) && this.changes().every((c) => c.after > 0),
  );

  protected readonly applyLabel = computed(() =>
    applyLabel({
      name: this.target()?.name ?? this.newName().trim(),
      create: !this.target(),
      updates: !this.upToDate(),
      tracks: this.resizeCount(),
    }),
  );

  protected readonly loader = boardLoader(async () => {
    const { folder, stackup, classes, profiles } = await this.bridge.call<State & { profiles: Profile[] }>(ID, 'open');
    this.folder.set(folder);
    this.stackup.set(stackup);
    this.classes.set(classes);
    this.saved.set(JSON.stringify(profiles));
    this.profiles.set(profiles);
    this.selectedId.set(profiles.at(0)?.id ?? '');
    this.saveError.set('');
    this.deleting.set('');
    this.job.dismiss();
    this.checks.set(null);
    void this.readChecks();
  });

  constructor() {
    effect(() => {
      const selected = this.current();
      const own = (c: Case) => Number(c.profile === selected?.profile);
      const shown = this.cases().filter((c) => c.line.used || c === this.source()).sort((a, b) => own(b) - own(a));
      const routed = this.routed().filter((t) => t.after).map((t) => t.now);
      const sections = [selected, ...routed, ...shown].flatMap((c) => (c?.cut ? [c.cut.section] : []));
      untracked(() => this.solver.want(sections));
    });
    effect((onCleanup) => {
      const profiles = this.profiles();
      const text = JSON.stringify(profiles);
      const folder = untracked(this.folder);
      // With a half typed field, it waits until it has a number.
      if (!folder || text === untracked(this.saved) || !profiles.every(isComplete)) return;
      const timer = setTimeout(() => void this.save(folder, text), SAVE_DELAY_MS);
      onCleanup(() => clearTimeout(timer));
    });
    effect(() => {
      // Also if the classes change: which one gives each net its width may have changed.
      this.classes();
      this.queries();
      untracked(() => void this.readTracks());
    });
    effect(() => {
      this.planeQuery();
      this.tracks();
      untracked(() => {
        this.uncovered.set([]);
        void this.readUncovered();
      });
    });
    // Reading all the tracks is slow for a poll: doing it when coming back from KiCad is enough.
    const refresh = () => {
      void this.readTracks();
      void this.readChecks();
      void this.readUncovered();
    };
    window.addEventListener('focus', refresh);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('focus', refresh));
    pollWhileVisible(async () => {
      if (this.busy() || !this.loader.ready()) return;
      const { folder, stackup, classes } = await this.bridge.call<State>(ID, 'state');
      if (this.busy() || folder !== this.folder()) return;
      this.stackup.set(stackup);
      this.classes.set(classes);
      // With a tool active, KiCad does not allow reading the tracks.
      if (this.tracksState() === 'failed') await this.readTracks();
    });
  }

  protected select(profile: Profile): void {
    this.job.dismiss();
    this.deleting.set('');
    this.kept.set(new Set());
    this.withTuned.set(false);
    this.selectedId.set(profile.id);
  }

  protected edit(change: Partial<Profile>): void {
    const id = this.profile()?.id;
    this.job.dismiss();
    this.profiles.update((profiles) => profiles.map((p) => (p.id === id ? { ...p, ...change } : p)));
  }

  protected setPlane(side: 'above' | 'below', plane: string, layer: string): void {
    this.editLine({ [side]: plane }, layer);
  }

  protected look(layer: Layer): void {
    this.viewed.set(layer.id);
  }

  protected editLine(change: Partial<Line>, layer = this.layer()!.id): void {
    const profile = this.profile()!;
    this.edit({ lines: { ...profile.lines, [layer]: { ...lineOn(profile, layer, this.stackup()), ...change } } });
  }

  protected setWithTuned(change: boolean): void {
    this.job.dismiss();
    this.withTuned.set(change);
  }

  protected setResize(key: string, resize: boolean): void {
    this.job.dismiss();
    this.kept.update((kept) => new Set(resize ? [...kept].filter((k) => k !== key) : [...kept, key]));
  }

  protected add(): void {
    const profile: Profile = {
      id: crypto.randomUUID(),
      name: '',
      type: 'single',
      coplanar: false,
      target: 50,
      tolerance: 10,
      layer: this.copper().at(0)?.id ?? '',
      netClass: '',
      setClearance: false,
      lines: {},
    };
    this.profiles.update((profiles) => [...profiles, profile]);
    this.select(profile);
    this.fit('width');
  }

  protected askDelete(profile: Profile): void {
    this.deleting.set(profile.id);
    setTimeout(() => document.getElementById('keep-profile')?.focus());
  }

  protected remove({ id }: Profile): void {
    this.job.dismiss();
    this.deleting.set('');
    this.profiles.update((profiles) => profiles.filter((p) => p.id !== id));
  }

  /** With the same distance as the class, the profile follows the class. */
  protected setGround(value: number, layer: string): void {
    this.editLine({ ground: same(value, this.classClearance(this.profile()!)) ? null : value }, layer);
  }

  /** All layers with the distance the class is going to have, and the matching width. */
  protected followClass(): void {
    const { lines, setClearance } = this.profile()!;
    // If the clearance comes from this layer, its own stays.
    const own = setClearance ? this.source()!.layer.id : '';
    const follow = ([id, line]: [string, Line]) => [id, id === own ? line : { ...line, ground: null }];
    this.edit({ lines: Object.fromEntries(Object.entries(lines).map(follow)) });
    this.fit('width');
  }

  /** With the same thickness as the stackup, the profile follows the stackup. */
  protected coat(value: number): number | null {
    return value === this.mask()!.thickness ? null : value;
  }

  /** Finds the width or the gap on each profile layer, plus the one on screen. */
  protected fit(measure: 'width' | 'gap'): void {
    const profile = this.profile()!;
    const cases = this.cases().filter((c) => c.profile === profile && (c.line.used || c === this.current()));
    void this.job.run(`Looking for the ${measure}...`, async () => {
      const broken = cases.find((c) => !c.cut);
      if (broken) return { title: `${broken.layer.name}: ${broken.error}`, tone: 'warn' };
      const lines = { ...profile.lines };
      const missed: string[] = [];
      for (const { layer, line, cut } of cases) {
        const { section } = cut!;
        const found = await (measure === 'gap'
          ? this.solver.fitGap(section, profile.target)
          : this.solver.fitWidth(section, profile.target));
        // Finer than a micron cannot be manufactured, and two equal layers would end up with different widths.
        if ('width' in found) lines[layer.id] = { ...line, width: +found.width.toFixed(3) };
        else if ('gap' in found) lines[layer.id] = { ...line, gap: +found.gap.toFixed(3) };
        else if ('lowest' in found) {
          const reach = `${found.lowest.toFixed(1)} to ${found.highest.toFixed(1)} Ω`;
          missed.push(`${layer.name} goes from ${reach} with gaps of ${GAPS.min} to ${GAPS.max} mm.`);
        } else missed.push(`${layer.name} reaches ${found.highest.toFixed(1)} Ω with a ${+found.narrowest.toFixed(4)} mm track.`);
      }
      // If the profile changed meanwhile, these dimensions no longer match what is on screen.
      if (this.profile() !== profile) return null;
      this.profiles.update((profiles) => profiles.map((p) => (p === profile ? { ...p, lines } : p)));
      if (!missed.length) return null;
      const other = profile.type === 'pair' ? 'a larger gap or ' : '';
      const advice = measure === 'gap' ? 'Fit the width instead.' : `Try ${other}a farther reference plane.`;
      return {
        title: `No ${measure} gives ${profile.target} Ω`,
        detail: `${missed.join('\n')}\n${advice}`,
        tone: 'warn',
      };
    });
  }

  /** Fits each layer with the center distance its tracks already have. */
  protected fitInPlace(): void {
    const profile = this.profile()!;
    const centres = this.centres();
    void this.job.run('Looking for the width...', async () => {
      const lines = { ...profile.lines };
      const missed: string[] = [];
      for (const { layer, line, cut } of this.cases().filter((c) => c.profile === profile && centres.has(c.layer.id))) {
        const between = centres.get(layer.id)!;
        const found = await this.solver.fitBetween(cut!.section, between, profile.target);
        if ('width' in found) {
          const width = +found.width.toFixed(3);
          lines[layer.id] = { ...line, width, gap: +(between - width).toFixed(4) };
        } else missed.push(`${layer.name} goes from ${found.lowest.toFixed(1)} to ${found.highest.toFixed(1)} Ω.`);
      }
      if (this.profile() !== profile) return null;
      this.profiles.update((profiles) => profiles.map((p) => (p === profile ? { ...p, lines } : p)));
      if (!missed.length) return null;
      return {
        title: `${profile.target} Ω needs the tracks to move`,
        detail: `${missed.join('\n')}\nUse Fit width and then Apply to move them.`,
        tone: 'warn',
      };
    });
  }

  /** Selects them in KiCad to see them on the board. Without 'group', all the ones of the class. */
  protected showInKiCad(group?: Tracks): void {
    const name = this.target()!.name;
    const only = group ? { layer: group.layer, width: group.width, gap: group.gap } : null;
    void this.job.run('Selecting the tracks...', async (job) => {
      const count = await this.bridge.call<number>(ID, 'select', { name, field: this.widthField(), group: only }, job);
      if (count) return { title: `${countTracks(count)} selected in KiCad` };
      await this.readTracks();
      return { title: 'Those tracks changed in KiCad', detail: 'The table was read again.', tone: 'warn' };
    });
  }

  protected showUncovered({ tracks }: Uncovered): void {
    void this.job.run('Selecting the tracks...', async (job) => {
      await this.bridge.call(ID, 'select_tracks', { ids: tracks }, job);
      return { title: `${countTracks(tracks.length)} selected in KiCad` };
    });
  }

  protected apply(): void {
    const create = !this.target();
    const name = this.target()?.name ?? this.newName().trim();
    const values = Object.fromEntries(this.changes().map((c) => [c.name, c.after]));
    const id = this.profile()!.id;
    const tracks = this.toResize().map(({ layer, width, gap, after }) => ({ layer, width, gap, toWidth: after!.width, toGap: after!.gap }));
    void this.job.run('Writing the net class...', async (job) => {
      const args = { folder: this.folder(), name, create, values, field: this.widthField(), tracks, tuned: this.withTuned() };
      const { classes, resized, stuck } = await this.bridge.call<Applied>(ID, 'apply', args, job);
      this.classes.set(classes);
      await this.readTracks();
      this.profiles.update((profiles) => profiles.map((p) => (p.id === id ? { ...p, netClass: name } : p)));
      const next = create
        ? 'Then assign nets to the class in Board Setup > Net Classes.'
        : 'Save the board in KiCad to keep it.';
      const changed = `Net class ${name} ${create ? 'created' : 'updated'}`;
      const left = stuck ? `${countTracks(stuck)} had no room to move, or would have left a via or a branch, and stayed as they were. Route them again by hand.\n` : '';
      if (stuck && !resized) return { title: changed, detail: left.trim(), tone: 'warn' };
      if (!resized) return { title: changed, detail: create ? `Save the board in KiCad to keep it. ${next}` : next };
      return {
        title: `${changed}, ${countTracks(resized)} resized`,
        detail: `${left}In KiCad, press B to refill the zones and run the DRC. Ctrl+Z brings the tracks back, but not the class.`,
        tone: stuck ? 'warn' : 'ok',
      };
    });
  }

  protected valueOf(event: Event): string {
    return (event.target as HTMLInputElement | HTMLSelectElement).value;
  }

  protected checkedOf(event: Event): boolean {
    return (event.target as HTMLInputElement).checked;
  }

  protected sectionLabel({ profile, layer, cut }: Case): string {
    const solution = this.solution();
    const result = solution ? `, ${solution.Z.toFixed(1)} ohm` : '';
    return `Cross section of ${nameOf(profile)} on ${layer.name}: ${cut!.structure}${result}`;
  }

  protected readonly countTracks = countTracks;
  protected readonly defaultName = defaultName;
  protected readonly nameOf = nameOf;
  protected readonly trash = TRASH;

  protected measures(width: number, gap?: number | null): string {
    return gap ? `${width} mm, gap ${gap}` : `${width} mm`;
  }

  /** Below 10 mm, one decimal: the short segments are the ones worth recognizing. */
  protected lengthOf(mm: number): number {
    return mm < 10 ? +mm.toFixed(1) : Math.round(mm);
  }

  protected reading(found: Case): Reading {
    const result = this.resultOf(found);
    if (found.error || (result && 'error' in result)) return { ohms: 'Check values', deviation: '', tone: 'bad' };
    if (!result || 'error' in result) return { ohms: '...', deviation: '', tone: '' };
    const ohms = `${result.solution.Z.toFixed(1)} Ω`;
    // Adding 0 removes the sign of -0.
    const percent = Math.round((result.solution.Z / found.profile.target - 1) * 1000) / 10 + 0;
    if (!Number.isFinite(percent)) return { ohms, deviation: '', tone: '' };
    return {
      ohms,
      deviation: `${percent > 0 ? '+' : ''}${percent.toFixed(1)}%`,
      tone: Math.abs(percent) <= found.profile.tolerance ? 'ok' : 'bad',
    };
  }

  /** The profile on one layer, with its dimensions or with those of tracks already routed. */
  private caseOf(profile: Profile, layer: Layer, routed?: { width: number; gap: number }): Case {
    const line = lineOn(profile, layer.id, this.stackup());
    const clearance = this.clearanceFor(profile);
    const ground = line.ground ?? clearance;
    if (routed) {
      profile = { ...profile, lines: { ...profile.lines, [layer.id]: { ...line, ...routed } } };
    }
    try {
      return { profile, layer, line, ground, cut: cutOf(profile, layer.id, this.stackup(), clearance) };
    } catch (error) {
      return { profile, layer, line, ground, error: messageOf(error) };
    }
  }

  private classClearance(profile: Profile): number {
    const find = (name: string) => this.classes().find((c) => c.name === name)?.clearance;
    return find(profile.netClass) ?? find('Default') ?? 0.2;
  }

  /** The clearance the class will end up with: its own, or the one the profile sets. */
  private clearanceFor(profile: Profile): number {
    const own = profile.coplanar && profile.setClearance ? profile.lines[this.layerOf(profile)?.id ?? '']?.ground : null;
    return own ?? this.classClearance(profile);
  }

  /** Only for the warnings: if they cannot be read, there are none. */
  private async readChecks(): Promise<void> {
    const checks = await this.bridge.call<Checks>(ID, 'checks').catch(() => null);
    if (checks) this.checks.set(checks);
  }

  private async readUncovered(): Promise<void> {
    const query = this.planeQuery();
    const read = ++this.uncoveredReads;
    if (!query) return;
    const found = await this.bridge.call<Uncovered[]>(ID, 'uncovered', query).catch(() => null);
    if (found && read === this.uncoveredReads) this.uncovered.set(found);
  }

  private layerName(layer: string): string {
    return this.copper().find((l) => l.id === layer)?.name ?? layer;
  }

  /** One class at a time, starting with the one on screen. */
  private async readTracks(): Promise<void> {
    const read = ++this.reads;
    const profile = this.profile();
    const first = profile ? queryKey(profile) : '';
    const queries = [...this.queries()].sort(([a], [b]) => Number(b === first) - Number(a === first));
    const wanted = new Set(queries.map(([key]) => key));
    this.tracksByQuery.update((found) => new Map([...found].filter(([key]) => wanted.has(key))));
    try {
      for (const [key, { name, field }] of queries) {
        const tracks = await this.bridge.call<Tracks[]>(ID, 'tracks', { name, field });
        // The classes may have changed while reading.
        if (read !== this.reads) return;
        this.tracksByQuery.update((found) => new Map(found).set(key, tracks));
      }
      this.tracksError.set('');
    } catch (error) {
      if (read !== this.reads) return;
      this.tracksByQuery.set(new Map());
      this.tracksError.set(messageOf(error));
    }
  }

  /** Whether the profile gives other dimensions to these tracks. */
  private differs(profile: Profile, { layer, width, gap }: Tracks): boolean {
    if (!this.copper().some((l) => l.id === layer)) return false;
    const line = lineOn(profile, layer, this.stackup());
    return line.used && !(same(line.width, width) && nearly(gap ? line.gap : 0, gap ?? 0));
  }

  /** The layer whose values go to the class: the chosen one if the profile uses it, or else the first it uses. */
  private layerOf(profile: Profile | null): Layer | null {
    const used = profile ? this.copper().filter((l) => lineOn(profile, l.id, this.stackup()).used) : [];
    const candidates = used.length ? used : this.copper();
    return candidates.find((l) => l.id === profile?.layer) ?? candidates.at(0) ?? null;
  }

  private errorOf(found: Case | null): string {
    const result = this.resultOf(found);
    return found?.error ?? (result && 'error' in result ? result.error : '');
  }

  private resultOf(found: Case | null): Result | undefined {
    return found?.cut && this.solver.results().get(keyOf(found.cut.section));
  }

  private changesFor(profile: Profile, target: NetClass | null) {
    const layer = this.layerOf(profile);
    if (!layer) return [];
    const line = lineOn(profile, layer.id, this.stackup());
    const base = this.classes().find((c) => c.name === 'Default');
    const change = (name: ValueName, label: string, after: number) => {
      const own = target?.[name] ?? null;
      const now = own ?? base?.[name] ?? null;
      return { name, label, after, now, inherited: own === null, same: now !== null && same(now, after) };
    };
    const changes =
      profile.type === 'pair'
        ? [change('pairWidth', 'Pair width', line.width), change('pairGap', 'Pair gap', line.gap)]
        : [change('trackWidth', 'Track width', line.width)];
    if (profile.coplanar && profile.setClearance) changes.push(change('clearance', 'Clearance', line.ground ?? this.clearanceFor(profile)));
    return changes;
  }

  private async save(folder: string, text: string): Promise<void> {
    try {
      await this.bridge.call(ID, 'save', { folder, profiles: JSON.parse(text) });
      this.saved.set(text);
      this.saveError.set('');
    } catch (error) {
      this.saveError.set(messageOf(error));
    }
  }
}

/** KiCad stores nanometers: less than that is not a difference. */
function same(a: number, b: number): boolean {
  return Math.abs(a - b) < 1e-6;
}

/** The track gap is read to the micron. */
function nearly(a: number, b: number): boolean {
  return Math.abs(a - b) < 6e-4;
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function widthField(profile: Profile | null): 'pairWidth' | 'trackWidth' {
  return profile?.type === 'pair' ? 'pairWidth' : 'trackWidth';
}

/** The tracks depend on the class and on whether they are read as pairs. */
function queryKey(profile: Profile): string {
  return `${widthField(profile)} ${profile.netClass}`;
}
