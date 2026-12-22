import { Component, computed, DestroyRef, effect, ElementRef, inject, linkedSignal, signal, untracked } from '@angular/core';

import { Board } from '../../core/board';
import { Bridge, messageOf } from '../../core/bridge';
import { Point } from '../../core/geometry';
import { Job, Outcome } from '../../core/job';
import { boardLoader } from '../../core/loader';
import { pollWhileVisible } from '../../core/poll';
import { ZoomView } from '../../core/zoom-view';
import { JobStatus } from '../../shared/job-status';
import { NumberField } from '../../shared/number-field';
import { Option, Segmented } from '../../shared/segmented';
import { Split } from '../../shared/split';
import { ToolPage } from '../../shared/tool-page';
import { stepsOf } from './artwork';
import { Clash, clashWarnings, fineWarning } from './checks';
import { labelFor, pinTextSize, rowOf, Side as RowSide, titleOf } from './connector';
import { Around, art, boundsOfAll, Box, boxOf, follow, Item, newId, Pose, resolve, round, Text, text } from './design';
import { Drawing, Part } from './drawing';
import { Editor } from './editor';
import { ItemProperties } from './item-properties';
import { LabelArt } from './label-art';
import { Importing, LabelCanvas } from './label-canvas';
import { LabelToolbar } from './label-toolbar';
import { SpotEdit } from './spot-edit';
import { readSvg, SvgFile } from './svg-file';

interface Template {
  id: string;
  name: string;
  items: Item[];
}

interface Opened {
  /** Project folder, or '' if the board has not been saved. */
  folder: string;
  fonts: string[];
  templates: Template[];
  /** Those kept for every project. */
  shared: Template[];
  grid: { step: number; own: number[] };
  cut: Around;
  /** The board file, or '' if it has not been saved. */
  path: string;
  draft: Draft | null;
}

type Scope = 'project' | 'all';

/** The KiCad label that belongs to a design, and where it was the last time it was read. */
interface Placed {
  id: string;
  pose: Pose;
}

/** A label that was not placed, kept in case the window closes. */
interface Draft {
  items: readonly Item[];
  origin: Point;
  back: boolean;
  reference: string;
  cut: Around;
  /** The one that was being changed, if it was already on the board. */
  label: Placed | null;
}

const ID = 'label-editor';
const CHECK_MS = 300;
const KEEP_MS = 500;
/** Longest side of an imported drawing that does not say its real size, or that is larger than the board. */
const IMPORTED_MM = 10;

@Component({
  selector: 'app-label-editor',
  imports: [ItemProperties, JobStatus, LabelArt, LabelCanvas, LabelToolbar, NumberField, Segmented, Split, ToolPage],
  providers: [Editor, SpotEdit],
  templateUrl: './label-editor.html',
  styleUrl: './label-editor.css',
})
export class LabelEditor {
  private readonly bridge = inject(Bridge);
  private readonly kicad = inject(Board);
  private readonly element: HTMLElement = inject(ElementRef).nativeElement;
  protected readonly editor = inject(Editor);
  protected readonly job = new Job(this.bridge);
  protected readonly busy = computed(() => this.job.state().kind === 'running');
  protected readonly zoom = new ZoomView();

  protected readonly board = signal<Drawing>({ parts: [], loose: { front: [], back: [] }, exposed: { front: [], back: [] }, componentSilk: { front: [], back: [] }, looseSilk: { front: [], back: [] }, outline: '', area: '', bounds: null });
  protected readonly selectedIds = signal<string[]>([], { equal: (a, b) => a.join() === b.join() });
  private readonly placed = signal<ReadonlyMap<string, Placed>>(new Map());
  protected readonly current = computed(() => this.placed().get(this.editor.design().key) ?? null);
  private boardKey = '';

  protected readonly folder = signal('');
  private readonly ownTemplates = signal<Template[]>([]);
  private readonly sharedTemplates = signal<Template[]>([]);
  protected readonly templates = computed(() => [
    ...this.ownTemplates().map((template) => ({ ...template, shared: false })),
    ...this.sharedTemplates().map((template) => ({ ...template, shared: true })),
  ]);
  protected readonly scopes: Option<Scope>[] = [
    { value: 'project', label: 'This project' },
    { value: 'all', label: 'All projects' },
  ];
  protected readonly scope = linkedSignal<Scope>(() => (this.folder() ? 'project' : 'all'));
  protected readonly templateName = signal('');
  protected readonly deleting = signal('');
  protected readonly saveError = signal('');
  protected readonly metricOf = this.editor.letters.metricOf;
  protected readonly thumbnails = computed(() =>
    this.templates().map((template) => {
      const items = resolve(template.items, this.metricOf);
      const bounds = boundsOfAll(items, this.metricOf) ?? [0, 0, 1, 1];
      const [x0, y0, x1, y1] = bounds;
      const steps = stepsOf(items, this.metricOf);
      return { template, steps, bounds, viewBox: `${x0} ${y0} ${x1 - x0} ${y1 - y0}` };
    }),
  );
  /** The one that would be replaced when saving. */
  protected readonly namesake = computed(() => {
    const templates = this.scope() === 'all' ? this.sharedTemplates() : this.ownTemplates();
    return templates.find((t) => t.name === this.templateName().trim());
  });

  private readonly clash = signal<{ key: string; found: Clash } | null>(null);
  private readonly drawn = computed(() => {
    const { origin, back, cut } = this.editor.design();
    return { steps: this.editor.steps().map(({ item, ...step }) => step), origin, back, cut };
  });
  private readonly drawnKey = computed(() => JSON.stringify(this.drawn()));
  /** Hidden while the label changes: it would stay behind. */
  protected readonly clashMark = computed(() => {
    const clash = this.clash();
    return clash?.key === this.drawnKey() ? clash.found.mark : '';
  });
  protected readonly warnings = computed(() => {
    const clash = this.clash();
    return [
      this.editor.crowded().size ? 'Some texts do not fit: they are marked in orange.' : '',
      ...(clash ? clashWarnings(clash.found) : []),
      fineWarning(this.editor.items()),
    ].filter(Boolean);
  });

  /** With the last check: the letters may need another place. */
  protected readonly isCut = computed(() => !!this.clash()?.found.cut);

  private readonly path = signal('');
  /** Label left without placing the last time this board was open. */
  protected readonly offer = signal<Draft | null>(null);
  protected readonly offerTexts = computed(() => wordsIn(this.offer()?.items ?? []));
  /** An offer that was not answered is still kept once there is nothing newer. */
  private readonly draft = computed((): Draft | null => {
    if (!this.editor.pending()) return this.offer();
    const { items, origin, back, reference, cut } = this.editor.design();
    return { items, origin, back, reference, cut, label: this.current() };
  });
  private kept = '';

  protected readonly selectedPart = computed(() => {
    const ids = this.selectedIds();
    return (ids.length === 1 && this.board().parts.find((p) => p.id === ids[0])) || null;
  });
  protected readonly selectedCount = computed(() => this.selectedIds().length);
  /** Toward the center of the board: the edge is on the other side of the connector. */
  protected readonly side = linkedSignal<Part | null, RowSide>({
    source: this.selectedPart,
    computation: (part) => {
      const { bounds } = this.board();
      if (!part || !bounds) return 'after';
      const { back } = untracked(this.editor.design);
      const row = rowOf(part, back, 'after');
      if (!row) return 'after';
      const middle = row.vertical ? ((bounds[0] + bounds[2]) / 2) * (back ? -1 : 1) : (bounds[1] + bounds[3]) / 2;
      return row.centre[row.vertical ? 0 : 1] > middle ? 'before' : 'after';
    },
  });
  protected readonly row = computed(() => {
    const part = this.selectedPart();
    return part && !part.label ? rowOf(part, this.editor.design().back, this.side()) : null;
  });
  protected readonly sides = computed((): Option<RowSide>[] => {
    const vertical = this.row()?.vertical;
    return [
      { value: 'before', label: vertical ? 'Left' : 'Above' },
      { value: 'after', label: vertical ? 'Right' : 'Below' },
    ];
  });
  protected readonly labels = computed(() =>
    this.board()
      .parts.filter((part) => part.label)
      .map((part) => ({ part, texts: wordsOf(part) }))
      .sort((a, b) => a.texts.localeCompare(b.texts, undefined, { numeric: true })),
  );

  protected readonly loader = boardLoader(async () => {
    const { folder, fonts, templates, shared, grid, cut, path, draft } = await this.bridge.call<Opened>(ID, 'open');
    await this.draw();
    this.folder.set(folder);
    this.editor.fonts.set(fonts);
    this.editor.step.set(grid.step);
    this.editor.ownSteps.set(grid.own);
    this.editor.newCut.set(cut);
    this.ownTemplates.set(templates);
    this.sharedTemplates.set(shared);
    this.saveError.set('');
    const key = this.kicad.key();
    if (key === this.boardKey) return;
    this.keepDraft();
    this.boardKey = key;
    this.kept = JSON.stringify(draft);
    this.path.set(path);
    this.offer.set(draft);
    this.placed.set(new Map());
    // The drawing is kept, but it is no longer the label that was on the other board.
    const [x0, y0, x1, y1] = this.frame();
    this.editor.restart([Math.round((x0 + x1) / 2), Math.round((y0 + y1) / 2)]);
    this.zoom.fit();
    this.job.dismiss();
  });

  constructor() {
    let wasBack = false;
    effect(() => {
      const { back } = this.editor.design();
      untracked(() => {
        if (back === wasBack) return;
        wasBack = back;
        // The other side is seen mirrored, with the same part of the board in view.
        const view = this.zoom.view();
        this.zoom.show(this.frame());
        this.zoom.go({ ...view, x: -view.x - view.width });
      });
    });
    effect(() => {
      const key = this.editor.emptied();
      if (!key || this.busy()) return;
      untracked(() => {
        this.editor.emptied.set('');
        const id = this.placed().get(key)?.id;
        if (id) this.remove(id);
      });
    });
    effect(() => {
      const id = this.selectedPart()?.label && this.selectedPart()!.id;
      if (id) setTimeout(() => this.element.querySelector(`[data-row="${id}"]`)?.scrollIntoView({ block: 'nearest' }));
    });
    effect((onCleanup) => {
      this.drawnKey();
      this.board();
      this.current();
      if (this.busy() || !this.loader.ready()) return;
      if (!this.editor.items().length) {
        this.clash.set(null);
        return;
      }
      const timer = setTimeout(() => void this.check(), CHECK_MS);
      onCleanup(() => clearTimeout(timer));
    });
    effect((onCleanup) => {
      this.draft();
      const timer = setTimeout(() => this.keepDraft(), KEEP_MS);
      onCleanup(() => clearTimeout(timer));
    });
    inject(DestroyRef).onDestroy(() => this.keepDraft());
    effect((onCleanup) => {
      const texts = this.templates().flatMap((t) => textsOf(t.items));
      const load = () => this.editor.letters.load(texts).catch(() => (timer = setTimeout(load, 1000)));
      let timer = setTimeout(load);
      onCleanup(() => clearTimeout(timer));
    });
    pollWhileVisible(async () => {
      if (this.busy() || !this.loader.ready()) return;
      const ids = await this.bridge.call<string[]>(ID, 'selection');
      if (ids.some((id) => !this.board().parts.some((p) => p.id === id))) await this.draw();
      this.selectedIds.set(ids);
    });
    // The board changes in KiCad: when coming back to this window it must be read again.
    const refresh = () => !this.busy() && this.loader.ready() && void this.draw().catch(() => undefined);
    window.addEventListener('focus', refresh);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('focus', refresh));
  }

  protected reload(): void {
    void this.job.run('Reading the board...', async () => {
      await this.draw();
      return null;
    });
  }

  protected start(part: Part): void {
    const { editor } = this;
    const side = this.side();
    const row = this.row()!;
    void this.job.run('Reading the pins...', async (job) => {
      const left = editor.isUntouched() ? null : await this.keep(job);
      const { font } = editor.textStyle();
      const names = row.pins.map((pin) => text({ text: pin.name, font, size: pinTextSize(row) }));
      const title = text({ text: titleOf(part, row), font });
      await editor.letters.load([...names, title]);
      const width = (t: Text) => {
        const { bounds } = this.metricOf(t);
        return bounds ? bounds[2] - bounds[0] : 0;
      };
      const items = labelFor(row, side, {
        font,
        title: title.text,
        widest: Math.max(...names.map(width)),
        cap: this.metricOf(names[0]).cap,
        titleCap: this.metricOf(title).cap,
      });
      editor.suggest(items, row.centre, part.reference, editor.design().back);
      this.look(part);
      return left;
    });
  }

  /** Selects a label here and in KiCad, without opening it. */
  protected choose(part: Part | null): void {
    // An empty click does not take away a connector selected in KiCad.
    if (!part && !this.selectedPart()?.label) return;
    const ids = part ? [part.id] : [];
    this.selectedIds.set(ids);
    this.bridge.call(ID, 'select', { label: part?.id ?? '' }).then(() => this.selectedIds.set(ids)).catch(() => undefined);
  }

  protected edit(part: Part, zoom = true): void {
    this.leave(() => {
      const label = (this.board().parts.find((p) => p.id === part.id) ?? part).label!;
      const { items, origin } = follow(label.items, label.anchor, label);
      this.editor.load(items, origin, '', label.back, label.cut);
      this.editor.settle();
      this.editor.selectAll();
      this.remember(this.editor.design().key, { id: part.id, pose: label });
      if (zoom) this.look();
    });
  }

  protected restore(): void {
    const { items, origin, back, reference, cut, label } = this.offer()!;
    this.leave(() => {
      this.offer.set(null);
      this.editor.load(items, origin, reference, back, cut);
      if (label) this.remember(this.editor.design().key, label);
      // The label may have been moved or deleted since then.
      this.show(this.board());
      this.look();
    });
  }

  protected remove(id: string): void {
    void this.job.run('Deleting the drawing...', async (job) => {
      await this.bridge.call(ID, 'remove', { label: id }, job);
      if (this.current()?.id === id) this.editor.clear();
      const gone = [...this.placed()].filter(([, label]) => label.id === id).map(([key]) => key);
      this.editor.forget(gone);
      this.placed.update((placed) => new Map([...placed].filter(([key]) => !gone.includes(key))));
      await this.draw();
      return { title: 'Drawing deleted', detail: 'Press Ctrl+Z in KiCad to undo.' };
    });
  }

  /** Pastes what was copied as another label. Without a place, it goes to the center of the view. */
  protected paste(at: Point | null): void {
    const { editor } = this;
    const { items } = editor.clip()!;
    const { back } = editor.design();
    this.leave(() => {
      editor.load(items, editor.wayTo(items, at ?? this.viewCentre()), '', back);
      editor.selectAll();
    });
  }

  /** Adds an SVG to what is being edited. Without a place, it goes to the center of the view. */
  protected importSvg({ at, file: pasted }: Importing): void {
    void this.job.run('Reading the drawing...', async (job) => {
      const file = await (pasted ?? this.bridge.call<SvgFile | null>(ID, 'open_svg', {}, job));
      if (!file) return pasted ? { title: 'There is no SVG to paste', detail: 'Copy a drawing as SVG, its code or its file.', tone: 'warn' } : null;
      const { shapes, mm, notes } = await readSvg(file.content);
      const traced = await this.bridge.call<{ rings: Point[][]; width: number; height: number; heavy: boolean }>(ID, 'trace', { shapes }, job);
      const [x0, y0, x1, y1] = this.frame();
      const fits = mm > 0 && traced.width * mm <= x1 - x0 && traced.height * mm <= y1 - y0;
      const scale = fits ? mm : IMPORTED_MM / Math.max(traced.width, traced.height);
      const [width, height] = [round(traced.width * scale), round(traced.height * scale)];
      const [[x, y], [ox, oy]] = [this.viewCentre(), this.editor.design().origin];
      this.editor.addImported(art({ name: file.name, rings: traced.rings, width, height }), at ?? [x - ox, y - oy]);
      if (traced.heavy) notes.push('It has a lot of detail, so the editor may be slow.');
      return notes.length ? { title: 'Drawing imported', detail: notes.join('\n'), tone: 'warn' } : null;
    });
  }

  protected startOver(): void {
    this.leave(() => this.editor.clear());
  }

  protected measureFrom(part: Part): void {
    this.editor.measureFrom(this.row()!.centre, part.reference);
  }

  protected place(): void {
    void this.job.run(this.current() ? 'Updating the drawing...' : 'Placing the drawing...', async (job) => {
      const updated = await this.write(job, true);
      await this.check();
      const warnings = this.warnings();
      return {
        title: updated ? 'Drawing updated' : 'Drawing placed',
        detail: [...warnings, 'In KiCad it moves as one piece. Press Ctrl+Z there to undo.'].join('\n'),
        tone: warnings.length ? 'warn' : 'ok',
      };
    });
  }

  protected useTemplate(template: Template): void {
    const { origin, reference, back } = this.editor.design();
    const part = this.selectedPart();
    const row = this.row();
    const replaces = this.editor.isUntouched();
    this.leave(() => {
      if (part && row) this.editor.suggest(template.items, row.centre, part.reference, back);
      else if (replaces) this.editor.suggest(template.items, origin, reference, back);
      else {
        const [x, y] = this.viewCentre();
        this.editor.suggest(template.items, [Math.round(x), Math.round(y)], '', back);
      }
      this.templateName.set(template.name);
      if (row) this.look(part);
    }, replaces);
  }

  protected saveTemplate(event: Event): void {
    event.preventDefault();
    const name = this.templateName().trim();
    if (!name || !this.editor.items().length) return;
    const items = this.editor.items();
    const known = this.namesake();
    const template = { id: known?.id ?? newId(), name, items };
    if (this.scope() === 'all') {
      void this.saving(async () => this.sharedTemplates.set(await this.bridge.call<Template[]>(ID, 'share', { template })));
      return;
    }
    const templates = this.ownTemplates();
    void this.save(known ? templates.map((t) => (t === known ? template : t)) : [...templates, template]);
  }

  protected deleteTemplate({ id, shared }: Template & { shared: boolean }): void {
    this.deleting.set('');
    if (shared) {
      void this.saving(async () => this.sharedTemplates.set(await this.bridge.call<Template[]>(ID, 'unshare', { template: id })));
    } else {
      void this.save(this.ownTemplates().filter((t) => t.id !== id));
    }
  }

  protected setSpace(clearance: number): void {
    if (clearance >= 0.05 && clearance <= 5) this.editor.setCut({ clearance });
  }

  protected valueOf(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  protected blur(event: Event): void {
    (event.target as HTMLElement).blur();
  }

  private save(templates: Template[]): Promise<void> {
    return this.saving(async () => {
      await this.bridge.call(ID, 'save', { folder: this.folder(), templates });
      this.ownTemplates.set(templates);
    });
  }

  private async saving(work: () => Promise<void>): Promise<void> {
    try {
      await work();
      this.saveError.set('');
    } catch (error) {
      this.saveError.set(messageOf(error));
    }
  }

  private async check(): Promise<void> {
    const key = this.drawnKey();
    const args = { ...this.drawn(), own: this.current()?.id ?? '' };
    // It is only a warning: if KiCad does not answer, the next change asks again.
    const found = await this.bridge.call<Clash>(ID, 'check', args).catch(() => null);
    if (key === this.drawnKey()) this.clash.set(found && { key, found });
  }

  private keepDraft(): void {
    const path = this.path();
    const draft = this.draft();
    const content = JSON.stringify(draft);
    if (!path || content === this.kept) return;
    this.kept = content;
    this.bridge.call(ID, 'keep_draft', { path, draft }).catch(() => (this.kept = ''));
  }

  /** Switches to another design. The one left goes to the board first, unless `replaces` says it is not needed. */
  private leave(next: () => void, replaces = false): void {
    if (this.busy()) return;
    if (replaces || !this.editor.pending()) {
      this.job.dismiss();
      next();
      return;
    }
    void this.job.run('Saving the drawing...', async (job) => {
      const left = await this.keep(job);
      next();
      return left;
    });
  }

  private async keep(job: string): Promise<Outcome | null> {
    if (!this.editor.pending()) return null;
    const updated = await this.write(job, false);
    return {
      title: updated ? 'The drawing you left was updated' : 'The drawing you left was placed',
      detail: 'Press Ctrl+Z in KiCad to undo.',
    };
  }

  /** Returns whether the label was already on the board. */
  private async write(job: string, select: boolean): Promise<boolean> {
    const { editor } = this;
    // If the label moved in KiCad, it is updated where it is now.
    if (this.current()) await this.draw();
    await editor.letters.load(editor.texts());
    const { key } = editor.design();
    const settle = editor.settleLater();
    const args = { ...this.drawn(), items: editor.items(), replace: this.current()?.id ?? '', select };
    const { id, updated } = await this.bridge.call<{ id: string; updated: boolean }>(ID, 'place', args, job);
    settle();
    const board = await this.bridge.call<Drawing>(ID, 'drawing');
    const pose = board.parts.find((p) => p.id === id)?.label;
    if (pose) this.remember(key, { id, pose });
    this.show(board);
    return updated;
  }

  private async draw(): Promise<void> {
    this.show(await this.bridge.call<Drawing>(ID, 'drawing'));
  }

  private show(board: Drawing): void {
    this.board.set(board);
    this.zoom.show(this.frame());
    const { key, items, origin, back } = this.editor.design();
    const known = this.current();
    if (!known) return;
    const now = board.parts.find((p) => p.id === known.id)?.label;
    if (!now) {
      this.placed.update((placed) => new Map([...placed].filter(([k]) => k !== key)));
      return;
    }
    const { pose } = known;
    const stayed = now.x === pose.x && now.y === pose.y && now.angle === pose.angle && now.back === pose.back;
    if (stayed) return;
    const wasPending = this.editor.pending();
    if (back === pose.back) {
      const anchor: Point = [pose.x - origin[0], pose.y - origin[1]];
      const moved = follow(items, anchor, { ...now, angle: (now.angle - pose.angle + 360) % 360 });
      this.editor.change({ ...moved, back: now.back, reference: '' });
      if (!wasPending) this.editor.settle();
    }
    this.remember(key, { id: known.id, pose: now });
  }

  private remember(key: string, { id, pose: { x, y, angle, back } }: Placed): void {
    this.placed.update((placed) => new Map([...placed, [key, { id, pose: { x, y, angle, back } }]]));
  }

  /** On the board, seen from the side being edited. */
  private viewCentre(): Point {
    const { x, y, width, height } = this.zoom.view();
    return [x + width / 2, y + height / 2];
  }

  /** What the board covers, seen from the side being edited. */
  private frame(): Box {
    const { bounds, parts } = this.board();
    const pads = parts.flatMap((p) => p.pads.map((pad): Point => [pad.x, pad.y]));
    const corners: Point[] = bounds ? [[bounds[0], bounds[1]], [bounds[2], bounds[3]]] : [];
    const points = [...pads, ...corners];
    if (!points.length) return [0, 0, 100, 75];
    const [x0, y0, x1, y1] = boxOf(points);
    return this.editor.design().back ? [-x1, y0, -x0, y1] : [x0, y0, x1, y1];
  }

  /** Zooms the view to the label and its connector. */
  private look(part: Part | null = null): void {
    const { origin, back } = this.editor.design();
    const [a, b, c, d] = boundsOfAll(this.editor.items(), this.metricOf) ?? [0, 0, 0, 0];
    const points: Point[] = [[origin[0] + a, origin[1] + b], [origin[0] + c, origin[1] + d]];
    for (const pad of part?.pads ?? []) points.push([back ? -pad.x : pad.x, pad.y]);
    const [x0, y0, x1, y1] = boxOf(points);
    const margin = Math.max(x1 - x0, y1 - y0) * 0.3 + 1;
    // The other side is set up first, with its own effect, so it does not overwrite this view.
    setTimeout(() => this.zoom.go({ x: x0 - margin, y: y0 - margin, width: x1 - x0 + 2 * margin, height: y1 - y0 + 2 * margin }));
  }
}

function wordsOf(part: Part | null): string {
  return wordsIn(part?.label?.items ?? []);
}

function wordsIn(items: readonly Item[]): string {
  return items.map((item) => (item.kind === 'text' ? item.text.trim() : item.kind === 'art' ? item.name : '')).filter(Boolean).join(', ');
}

function textsOf(items: readonly Item[]): Text[] {
  return items.filter((item): item is Text => item.kind === 'text');
}
