import { computed, inject, Injectable, signal } from '@angular/core';

import { Bridge, messageOf } from '../../core/bridge';
import { boardChange } from '../../core/job';
import { stepsOf } from './artwork';
import { follow as placeOf, isCut, Pose, resolve, Text } from './design';
import { Drawing, Part } from './drawing';
import { Editor } from './editor';
import { contentOf, follow, has, keyFor, nameOf, Piece, put, Scene, Stored, toStored, withFreshIds, without } from './pieces';

type Label = NonNullable<Part['label']>;

/** The drawing that KiCad has for a piece, as it was in the last reading. */
interface Bound {
  id: string;
  /** Of the piece that matches it. */
  content: string;
  /** null until it is read after saving it. */
  read: { design: string; pose: Pose } | null;
}

interface Written {
  ids: (string | null)[];
  /** By position. */
  refused: Record<number, string>;
}

/** What did not reach the board, kept in case the window closes. */
export interface Draft {
  drawings: readonly (Stored & { label: { id: string; pose: Pose } | null })[];
  /** Drawings that were left to delete. */
  removed: readonly string[];
}

const ID = 'label-editor';
const NOTHING: Drawing = { parts: [], loose: { front: [], back: [] }, exposed: { front: [], back: [] }, componentSilk: { front: [], back: [] }, looseSilk: { front: [], back: [] }, labelSilk: { front: [], back: [] }, overlaps: [], outline: '', area: '', bounds: null };

/** Keeps the board and the editor equal: it writes what changed here and follows what changed in KiCad. */
@Injectable()
export class Sync {
  private readonly bridge = inject(Bridge);
  private readonly editor = inject(Editor);

  readonly board = signal<Drawing>(NOTHING);
  readonly saving = signal(false);
  /** The drawings that would be cut in another way now, because something moved. */
  private readonly outdatedIds = signal<readonly string[]>([]);
  readonly outdated = computed((): ReadonlySet<string> => new Set([...this.shown()].filter(([, id]) => this.outdatedIds().includes(id)).map(([key]) => key)));
  /** Why the last save failed, or ''. */
  readonly failure = signal('');
  private readonly bound = signal<ReadonlyMap<string, Bound>>(new Map());
  /** What cannot be printed as it is: it is not sent again until it changes. */
  private readonly refused = signal<ReadonlyMap<string, { content: string; reason: string }>>(new Map());
  /** The piece each drawing has been: KiCad brings it back with the same id when it undoes. */
  private readonly former = new Map<string, string>();
  private path = '';
  private queue: Promise<unknown> = Promise.resolve();
  private isBehind = false;

  private readonly contents = computed(() => new Map(this.editor.pieces().map((piece) => [piece.key, contentOf(piece)])));
  readonly pending = computed(() => this.editor.pieces().filter(({ key }) => this.bound().get(key)?.content !== this.contents().get(key)));
  readonly removed = computed(() => [...this.bound()].filter(([key]) => !this.contents().has(key)).map(([, { id }]) => id));
  readonly refusals = computed(() =>
    this.pending().flatMap((piece) => {
      const refusal = this.refused().get(piece.key);
      return refusal && refusal.content === this.contents().get(piece.key) ? [{ piece, reason: refusal.reason }] : [];
    }),
  );
  /** The pieces that KiCad has exactly as they are here. */
  readonly shown = computed(() => {
    const pending = new Set(this.pending().map(({ key }) => key));
    return new Map([...this.bound()].filter(([key, { read }]) => read && !pending.has(key)).map(([key, { id }]) => [key, id]));
  });

  /** The pieces that print one over another, by sets. `now` adds the pairs that the board does not have yet. */
  overlapping(now: readonly (readonly [string, string])[]): ReadonlySet<string>[] {
    const keys = new Map([...this.bound()].map(([key, { id }]) => [id, key]));
    const shown = this.shown();
    const saved = this.board().overlaps.map(([a, b]) => [keys.get(a) ?? '', keys.get(b) ?? ''] as const).filter((pair) => pair.every((key) => shown.has(key)));
    const sets: Set<string>[] = [];
    for (const pair of [...saved, ...now]) {
      const joined = new Set([...pair, ...sets.filter((set) => pair.some((key) => set.has(key))).flatMap((set) => [...set])]);
      sets.splice(0, sets.length, ...sets.filter((set) => !pair.some((key) => set.has(key))), joined);
    }
    return sets;
  }

  /** Is there something to save now? What is selected waits, and with it what it replaces. */
  readonly isDue = computed(() => {
    const refused = new Set(this.refusals().map(({ piece }) => piece.key));
    const waiting = this.pending().filter(({ key }) => !refused.has(key));
    const isSelected = ({ key }: Piece) => this.editor.selectedKeys().has(key);
    // A new object, so that each change starts the wait again.
    if (waiting.some((piece) => !isSelected(piece))) return { at: this.contents() };
    return this.removed().length && !waiting.length && !refused.size ? { at: this.contents() } : null;
  });

  /** Starts with another board. */
  reset(path: string): void {
    this.outdatedIds.set([]);
    this.path = path;
    this.former.clear();
    this.bound.set(new Map());
    this.refused.set(new Map());
    this.failure.set('');
  }

  labelOf(key: string): string {
    return this.bound().get(key)?.id ?? '';
  }

  keysOf(labels: readonly string[]): string[] {
    return [...this.bound()].filter(([, { id }]) => labels.includes(id)).map(([key]) => key);
  }

  read(): Promise<void> {
    return this.enqueue(async () => {
      this.isBehind = true;
      await this.follow();
    });
  }

  /** `all` also saves what is selected, and tries again with what was refused. */
  save(all = false): Promise<void> {
    return this.enqueue(async () => {
      if (all) this.refused.set(new Map());
      if (!this.isDue() && !(all && (this.pending().length || this.removed().length))) return;
      this.saving.set(true);
      try {
        // What moved in KiCad is saved where it is now.
        if (this.isBehind) await this.follow();
        await this.write(all);
        this.failure.set('');
      } catch (error) {
        this.failure.set(messageOf(error));
      } finally {
        this.saving.set(false);
      }
    });
  }

  /** Looks for drawings whose cut is no longer that of the board. */
  async review(): Promise<void> {
    const board = this.board();
    const shown = this.shown();
    const pieces = this.editor.pieces().filter(({ key, cut }) => shown.has(key) && isCut(cut));
    await this.loadLetters(pieces);
    const ids = pieces.length ? await this.bridge.call<string[]>(ID, 'outdated', { drawings: pieces.map((piece) => this.toWrite(piece)) }) : [];
    if (board === this.board()) this.outdatedIds.set(ids);
  }

  /** Writes those that are outdated again, as they are. Gives why some of them could not be. */
  cutAgain(): Promise<string[]> {
    let reasons: string[] = [];
    return this.enqueue(async () => {
      if (this.isBehind) await this.follow();
      const pieces = this.editor.pieces().filter(({ key }) => this.outdated().has(key));
      if (!pieces.length) return;
      await this.loadLetters(pieces);
      const { refused } = await this.bridge.call<Written>(ID, 'write', { path: this.path, drawings: pieces.map((piece) => this.toWrite(piece)), remove: [] });
      reasons = Object.entries(refused).map(([i, reason]) => `${nameOf(pieces[Number(i)].items)}: ${reason}`);
      const kept = new Set(Object.keys(refused).map((i) => pieces[Number(i)].key));
      const written = new Set(pieces.map(({ key }) => key).filter((key) => !kept.has(key)));
      // What was written has another center: it is not a change made in KiCad.
      this.bound.update((bound) => new Map([...bound].map(([key, own]) => [key, written.has(key) ? { ...own, read: null } : own])));
      this.isBehind = true;
      await this.follow();
    }).then(() => reasons);
  }

  private loadLetters(pieces: readonly Piece[]): Promise<void> {
    return this.editor.letters.load(pieces.flatMap(({ items }) => items.filter((item): item is Text => item.kind === 'text')));
  }

  /** As Python writes it. */
  private toWrite(piece: Piece) {
    const { metricOf } = this.editor.letters;
    const stored = toStored(piece, metricOf);
    return { ...stored, steps: stepsOf(resolve(stored.items, metricOf), metricOf), replace: this.labelOf(piece.key) };
  }

  draft(): Draft | null {
    const { metricOf } = this.editor.letters;
    const drawings = this.pending().map((piece) => {
      const bound = this.bound().get(piece.key);
      return { ...toStored(piece, metricOf), label: bound?.read ? { id: bound.id, pose: bound.read.pose } : null };
    });
    return drawings.length || this.removed().length ? { drawings, removed: this.removed() } : null;
  }

  restore({ drawings, removed }: Draft): void {
    let scene: Scene = this.editor.design();
    for (const key of this.keysOf(removed)) scene = without(scene, key);
    const keys = drawings.map(({ label, ...stored }) => {
      const key = label && this.keysOf([label.id])[0];
      const items = withFreshIds(stored.items, idsIn(key ? without(scene, key) : scene));
      const own = key || keyFor(items);
      scene = put(scene, own, { ...stored, items });
      // It may have been moved since then.
      const now = key && this.bound().get(key)?.read?.pose;
      if (now && now.back === label.pose.back) scene = follow(scene, key, label.pose, now);
      return own;
    });
    this.editor.change(scene);
    this.editor.selectPieces(keys);
  }

  private async write(all: boolean): Promise<void> {
    const { editor } = this;
    await this.loadLetters(this.pending());
    const removed = this.removed();
    const refused = new Set(this.refusals().map(({ piece }) => piece.key));
    // What is deleted may be inside a piece that is selected, so they go together.
    const isReady = ({ key }: Piece) => !refused.has(key) && (all || removed.length > 0 || !editor.selectedKeys().has(key));
    const sent = this.pending().filter(isReady).map((piece) => ({ key: piece.key, content: contentOf(piece), drawing: this.toWrite(piece) }));
    if (!sent.length && !removed.length) return;
    const result = await this.bridge.call<Written>(ID, 'write', { path: this.path, drawings: sent.map(({ drawing }) => drawing), remove: removed });
    const [reason] = Object.values(result.refused);
    const isBlocked = !!reason && removed.length > 0;
    this.refused.update((known) => {
      const failed = sent.flatMap(({ key, content }, i) => (result.ids[i] ? [] : [[key, { content, reason: result.refused[i] ?? reason }] as const]));
      return new Map([...known, ...failed]);
    });
    this.bound.update((bound) => {
      const kept = [...bound].filter(([, { id }]) => isBlocked || !removed.includes(id));
      const saved = sent.flatMap(({ key, content }, i): [string, Bound][] => (result.ids[i] ? [[key, { id: result.ids[i]!, content, read: null }]] : []));
      return new Map([...kept, ...saved]);
    });
    for (const [key, { id }] of this.bound()) this.former.set(id, key);
    this.isBehind = true;
    await this.follow();
    boardChange.set({ tool: ID });
  }

  private async follow(): Promise<void> {
    const board = await this.bridge.call<Drawing>(ID, 'drawing');
    await this.editor.released();
    this.show(board);
  }

  /** Follows what changed in KiCad. It is one more step, so it can be undone here too. */
  private show(board: Drawing): void {
    const { editor } = this;
    const contents = this.contents();
    const labels = new Map(board.parts.flatMap((part) => (part.label ? [[part.id, part.label] as const] : [])));
    const bound = new Map(this.bound());
    const changes: ((scene: Scene) => Scene)[] = [];
    /** Those that are here as in KiCad once the changes are made. */
    const equal: string[] = [];
    const arrivals: { id: string; label: Label; key: string }[] = [];
    for (const [key, { id, content, read }] of bound) {
      const label = labels.get(id);
      labels.delete(id);
      if (!label) {
        bound.delete(key);
        changes.push((scene) => without(scene, key));
        continue;
      }
      const now = readingOf(label);
      bound.set(key, { id, content, read: now });
      if (!read) continue;
      const { pose } = read;
      if (now.design !== read.design || now.pose.back !== pose.back) arrivals.push({ id, label, key });
      else if (now.pose.x !== pose.x || now.pose.y !== pose.y || now.pose.angle !== pose.angle) {
        changes.push((scene) => follow(scene, key, pose, now.pose));
        if (content === contents.get(key)) equal.push(key);
        else bound.set(key, { id, content: '', read: now });
      }
    }
    for (const [id, label] of labels) {
      // KiCad saved it, but its answer did not arrive.
      const lost = editor.pieces().find(({ key, items }) => !bound.has(key) && items.map((item) => item.id).join() === label.items.map((item) => item.id).join());
      if (lost) bound.set(lost.key, { id, content: '', read: readingOf(label) });
      else arrivals.push({ id, label, key: '' });
    }
    const scene = changes.reduce((next, change) => change(next), editor.design());
    const taken = idsIn(arrivals.reduce((next, { key }) => without(next, key), scene));
    for (const { id, label, key: known } of arrivals) {
      const { items: turned, origin } = placeOf(label.items, label.anchor, label);
      const items = withFreshIds(turned, taken);
      for (const item of items) taken.add(item.id);
      const former = this.former.get(id);
      const key = known || (former && !bound.has(former) ? former : keyFor(items));
      changes.push((next) => (known && !has(next, key) ? next : put(next, key, { items, origin, back: label.back, cut: label.cut })));
      bound.set(key, { id, content: '', read: readingOf(label) });
      this.former.set(id, key);
      equal.push(key);
    }
    if (changes.length) editor.change(changes.reduce((next, change) => change(next), editor.design()));
    for (const key of equal) bound.set(key, { ...bound.get(key)!, content: this.contents().get(key) ?? '' });
    this.bound.set(bound);
    this.board.set(board);
    this.isBehind = false;
  }

  /** One at a time: a reading that started before a save would bring back what it changed. */
  private enqueue(work: () => Promise<void>): Promise<void> {
    const done = this.queue.then(work);
    this.queue = done.catch(() => undefined);
    return done;
  }
}

function readingOf(label: Label): NonNullable<Bound['read']> {
  const { items, anchor, cut, x, y, angle, back } = label;
  return { design: JSON.stringify([items, anchor, cut]), pose: { x, y, angle, back } };
}

function idsIn({ items, other }: Scene): Set<string> {
  return new Set([...items, ...other].map((item) => item.id));
}
