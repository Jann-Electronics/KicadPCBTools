import { Component, computed, DestroyRef, effect, ElementRef, inject, linkedSignal, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationStart, Router } from '@angular/router';
import { filter } from 'rxjs';

import { Board } from '../../core/board';
import { Bridge, messageOf } from '../../core/bridge';
import { valueOf } from '../../core/events';
import { Point } from '../../core/geometry';
import { Job } from '../../core/job';
import { boardLoader } from '../../core/loader';
import { pollWhileVisible } from '../../core/poll';
import { ZoomView } from '../../core/zoom-view';
import { Glyph } from '../../shared/glyph';
import { JobStatus } from '../../shared/job-status';
import { NumberField } from '../../shared/number-field';
import { Option, Segmented } from '../../shared/segmented';
import { Split } from '../../shared/split';
import { ToolPage } from '../../shared/tool-page';
import { stepsOf } from './artwork';
import { Clash, clashWarnings, fineWarning } from './checks';
import { labelFor, pinTextSize, rowOf, Side as RowSide, titleOf } from './connector';
import { Around, art, boundsOfAll, Box, boxOf, isCut, Item, newId, round, Text, text } from './design';
import { Part } from './drawing';
import { Editor } from './editor';
import { ItemProperties } from './item-properties';
import { Importing, LabelCanvas } from './label-canvas';
import { LabelToolbar } from './label-toolbar';
import { keyOf, nameOf, toStored } from './pieces';
import { SpotEdit } from './spot-edit';
import { readSvg, SvgFile } from './svg-file';
import { Draft, Sync } from './sync';
import { Thumbnail } from './thumbnail';

interface Template {
  id: string;
  name: string;
  items: readonly Item[];
  /** Those of version 1.1.0 do not have it. */
  cut?: Around;
}

type Listed = Template & { shared: boolean };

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

const ID = 'label-editor';
const CHECK_MS = 300;
const SAVE_MS = 400;
const KEEP_MS = 500;
/** Longest side of an imported drawing that does not say its real size, or that is larger than the board. */
const IMPORTED_MM = 10;

@Component({
  selector: 'app-label-editor',
  imports: [Glyph, ItemProperties, JobStatus, LabelCanvas, LabelToolbar, NumberField, Segmented, Split, Thumbnail, ToolPage],
  providers: [Editor, SpotEdit, Sync],
  templateUrl: './label-editor.html',
  styleUrl: './label-editor.css',
})
export class LabelEditor {
  protected readonly valueOf = valueOf;
  protected readonly hasCuts = isCut;
  private readonly bridge = inject(Bridge);
  private readonly kicad = inject(Board);
  private readonly element: HTMLElement = inject(ElementRef).nativeElement;
  protected readonly editor = inject(Editor);
  protected readonly sync = inject(Sync);
  protected readonly job = new Job(this.bridge);
  protected readonly busy = computed(() => this.job.state().kind === 'running');
  protected readonly zoom = new ZoomView();

  protected readonly board = this.sync.board;
  /** What is selected in KiCad. */
  protected readonly selectedIds = signal<string[]>([], { equal: (a, b) => a.join() === b.join() });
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
  protected readonly renaming = signal('');
  protected readonly pencil = 'M4 20l1-4L16 5l3 3L8 19ZM13.500 7.500l3 3';
  protected readonly bin = 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13';
  protected readonly saveError = signal('');
  protected readonly metricOf = this.editor.letters.metricOf;
  /** The one that would be replaced when saving. */
  protected readonly namesake = computed(() => {
    const templates = this.scope() === 'all' ? this.sharedTemplates() : this.ownTemplates();
    return templates.find((t) => t.name === this.templateName().trim());
  });

  private readonly clash = signal<{ key: string; found: Clash } | null>(null);
  /** What is selected, as it would be printed. */
  private readonly drawn = computed(() =>
    this.editor.selectedPieces().map((piece) => {
      const { items, origin, back, cut } = toStored(piece, this.metricOf);
      return { steps: stepsOf(items, this.metricOf).map(({ item, ...step }) => step), origin, back, cut };
    }),
  );
  private readonly drawnKey = computed(() => JSON.stringify(this.drawn()));
  /** Hidden while the drawing changes: it would stay behind. */
  protected readonly clashMark = computed(() => {
    const clash = this.clash();
    return clash?.key === this.drawnKey() ? clash.found.mark : '';
  });
  protected readonly warnings = computed(() => {
    const clash = this.clash();
    return [
      ...this.sync.refusals().map(({ piece, reason }) => `${nameOf(piece.items)} is not on the board. ${reason}`),
      this.editor.crowded().size ? 'Some texts do not fit: they are marked in orange.' : '',
      ...(clash ? clashWarnings(clash.found) : []),
      fineWarning(this.editor.selected()),
    ].filter(Boolean);
  });
  /** What the DRC of KiCad warns about, unless it is grouped. */
  private readonly overlaps = computed(() => {
    const clash = this.clash();
    const over = clash?.key === this.drawnKey() ? this.sync.keysOf(clash.found.label) : [];
    // The check does not say which of the selected ones it is.
    const [first, ...others] = over.length ? this.editor.selectedKeys() : [];
    const mine = others.length ? [] : over.map((key) => [first, key] as const);
    return this.sync.overlapping(mine);
  });
  protected readonly overlapped = computed(() => new Set(this.overlaps().flatMap((set) => [...set])));
  /** With something selected, only those it is part of. */
  protected readonly toGroup = computed(() => {
    const selected = this.editor.selectedKeys();
    return selected.size ? this.overlaps().filter((set) => [...set].some((key) => selected.has(key))) : this.overlaps();
  });
  protected readonly overlapText = computed(() => {
    const count = this.toGroup().reduce((sum, set) => sum + set.size, 0);
    return count ? `${count} drawings overlap, and the DRC of KiCad warns about it. As a group it does not.` : '';
  });
  protected readonly outdatedText = computed(() => {
    const { size } = this.sync.outdated();
    return size ? `${size === 1 ? '1 drawing is' : `${size} drawings are`} not cut as the board is now: something moved since then.` : '';
  });
  protected readonly state = computed(() => {
    if (this.sync.saving()) return 'Saving...';
    if (this.sync.pending().length > this.sync.refusals().length || this.sync.removed().length) {
      return 'Not on the board yet. It is saved when you click outside it or go back to KiCad.';
    }
    if (this.sync.refusals().length) return '';
    if (this.editor.selected().length) return 'On the board.';
    return this.editor.pieces().length ? 'Everything is on the board.' : 'Draw something, import an SVG file, or start from a connector or a template.';
  });

  /** With the last check: the letters may need another place. */
  protected readonly isCut = computed(() => !!this.clash()?.found.cut);

  private readonly path = signal('');
  /** What did not reach the board the last time it was open. */
  protected readonly offer = signal<Draft | null>(null);
  protected readonly offerTexts = computed(() => (this.offer()?.drawings ?? []).map(({ items }) => nameOf(items)).join(', '));
  private kept = '';

  /** The component selected in KiCad. The drawings made here do not count. */
  private readonly selectedParts = computed(() => this.board().parts.filter((p) => !p.label && this.selectedIds().includes(p.id)));
  protected readonly selectedPart = computed(() => (this.selectedParts().length === 1 ? this.selectedParts()[0] : null));
  protected readonly selectedCount = computed(() => this.selectedParts().length);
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
    return part ? rowOf(part, this.editor.design().back, this.side()) : null;
  });
  protected readonly sides = computed((): Option<RowSide>[] => {
    const vertical = this.row()?.vertical;
    return [
      { value: 'before', label: vertical ? 'Left' : 'Above' },
      { value: 'after', label: vertical ? 'Right' : 'Below' },
    ];
  });
  protected readonly rows = computed(() => {
    const pieces = this.editor.pieces().map(({ key, back, items }) => ({
      key, back, items, name: nameOf(items), marks: [this.overlapped().has(key) ? 'Overlaps' : '', this.sync.outdated().has(key) ? 'Old cut' : ''].filter(Boolean),
    }));
    return pieces.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  });
  /** The texts of what is selected. */
  protected readonly texts = computed(() => {
    const keys = this.editor.selectedKeys();
    return this.editor.texts().filter((item) => keys.has(keyOf(item)));
  });
  protected readonly cut = computed(() => this.editor.selectedPieces()[0]?.cut ?? null);

  protected readonly loader = boardLoader(async () => {
    const { folder, fonts, templates, shared, grid, cut, path, draft } = await this.bridge.call<Opened>(ID, 'open');
    this.folder.set(folder);
    this.editor.fonts.set(fonts);
    this.editor.step.set(grid.step);
    this.editor.ownSteps.set(grid.own);
    this.editor.newCut.set(cut);
    this.ownTemplates.set(templates);
    this.sharedTemplates.set(shared);
    this.saveError.set('');
    const key = this.kicad.key();
    if (key === this.boardKey) {
      await this.sync.read();
      return;
    }
    this.keepDraft();
    this.boardKey = key;
    this.kept = JSON.stringify(draft);
    this.path.set(path);
    this.offer.set(draft);
    this.sync.reset(path);
    this.editor.restart([0, 0]);
    await this.sync.read();
    const [x0, y0, x1, y1] = this.frame();
    this.editor.measureFrom([Math.round((x0 + x1) / 2), Math.round((y0 + y1) / 2)], '');
    this.editor.forgetSteps();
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
      const keys = this.editor.selectedKeys();
      if (keys.size !== 1) return;
      const [key] = keys;
      setTimeout(() => this.element.querySelector(`[data-row="${key}"]`)?.scrollIntoView({ block: 'nearest' }));
    });
    effect(() => {
      this.board();
      untracked(() => this.zoom.show(this.frame()));
    });
    effect((onCleanup) => {
      if (!this.sync.isDue() || !this.loader.ready()) return;
      const timer = setTimeout(() => void this.sync.save(), SAVE_MS);
      onCleanup(() => clearTimeout(timer));
    });
    effect((onCleanup) => {
      this.drawnKey();
      this.board();
      if (this.busy() || !this.loader.ready()) return;
      if (!this.editor.selected().length) {
        this.clash.set(null);
        return;
      }
      const timer = setTimeout(() => void this.check(), CHECK_MS);
      onCleanup(() => clearTimeout(timer));
    });
    effect((onCleanup) => {
      this.board();
      if (this.busy() || !this.loader.ready()) return;
      // It is only a warning: if KiCad does not answer, the next reading asks again.
      const timer = setTimeout(() => void this.sync.review().catch(() => undefined), CHECK_MS);
      onCleanup(() => clearTimeout(timer));
    });
    effect((onCleanup) => {
      this.sync.pending();
      this.sync.removed();
      this.offer();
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
      const isNew = ids.join() !== this.selectedIds().join();
      if (ids.some((id) => !this.board().parts.some((p) => p.id === id))) await this.sync.read();
      this.selectedIds.set(ids);
      // While this window is in use, what is selected here is what counts.
      const keys = isNew && !document.hasFocus() ? this.sync.keysOf(ids) : [];
      if (keys.length) this.editor.selectPieces(keys);
    });
    // The board changes in KiCad: when coming back to this window it must be read again, and saved before leaving it.
    const refresh = () => this.loader.ready() && void this.sync.read().catch(() => undefined);
    const leave = () => this.loader.ready() && void this.sync.save(true);
    window.addEventListener('focus', refresh);
    window.addEventListener('blur', leave);
    inject(Router).events.pipe(filter((event) => event instanceof NavigationStart), takeUntilDestroyed()).subscribe(leave);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('blur', leave));
    inject(DestroyRef).onDestroy(() => window.removeEventListener('focus', refresh));
  }

  protected reload(): void {
    void this.job.run('Reading the board...', async () => {
      await this.sync.read();
      await this.sync.save(true);
      return null;
    });
  }

  protected start(part: Part): void {
    const { editor } = this;
    const side = this.side();
    const row = this.row()!;
    const replaces = this.isReplaceable();
    void this.job.run('Reading the pins...', async () => {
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
      editor.suggest(items, row.centre, part.reference, replaces);
      this.look(part);
      return null;
    });
  }

  /** From the list: it is shown in KiCad too, and brought into view. */
  protected choose(key: string): void {
    this.editor.selectPieces([key]);
    const label = this.sync.labelOf(key);
    if (label) this.bridge.call(ID, 'select', { labels: [label] }).then(() => this.selectedIds.set([label])).catch(() => undefined);
    const { x, y, width, height } = this.zoom.view();
    const [x0, y0, x1, y1] = this.boundsOnBoard();
    if (x0 < x || y0 < y || x1 > x + width || y1 > y + height) this.look();
  }

  protected restore(): void {
    this.sync.restore(this.offer()!);
    this.offer.set(null);
    this.look();
  }

  /** Adds an SVG as another drawing. Without a place, it goes to the center of the view. */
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
      this.editor.addImported(art({ name: file.name, rings: traced.rings, width, height }), at ?? this.viewCentre());
      if (traced.heavy) notes.push('It has a lot of detail, so the editor may be slow.');
      return notes.length ? { title: 'Drawing imported', detail: notes.join('\n'), tone: 'warn' } : null;
    });
  }

  protected cutAgain(): void {
    void this.job.run('Cutting the drawings...', async () => {
      const reasons = await this.sync.cutAgain();
      return reasons.length ? { title: 'Some drawings were left as they were', detail: reasons.join('\n'), tone: 'warn' } : null;
    });
  }

  protected merge(): void {
    void this.job.run('Merging the shapes...', async () =>
      (await this.editor.merge()) ? { title: 'Shapes merged', detail: 'The shape has a lot of detail, so the editor may be slow.', tone: 'warn' } : null,
    );
  }

  protected measureFrom(part: Part): void {
    this.editor.measureFrom(this.row()!.centre, part.reference);
  }

  protected useTemplate(template: Template): void {
    const { editor } = this;
    const { origin, reference } = editor.design();
    const [part, row] = [this.selectedPart(), this.row()];
    const replaces = this.isReplaceable();
    if (part && row) editor.suggest(template.items, row.centre, part.reference, replaces, template.cut);
    else {
      const [x, y] = replaces && reference ? [0, 0] : editor.wayTo(template.items, this.viewCentre());
      editor.suggest(template.items, [origin[0] + x, origin[1] + y], '', replaces, template.cut);
    }
    this.templateName.set(template.name);
    if (row) this.look(part);
  }

  protected saveTemplate(event: Event): void {
    event.preventDefault();
    const name = this.templateName().trim();
    const [piece, ...others] = this.editor.selectedPieces();
    if (!name || !piece) return;
    // Several drawings are kept as the groups of one.
    const all = [piece, ...others].flatMap(({ items, key }) => items.map((item) => (others.length ? { ...item, inner: items.length > 1 ? key : undefined } : item)));
    const { items, cut } = toStored({ ...piece, items: all }, this.metricOf);
    void this.changeTemplates('keep_template', this.scope() === 'all', { id: this.namesake()?.id ?? newId(), name, items, cut });
  }

  protected deleteTemplate({ id, shared }: Listed): void {
    this.deleting.set('');
    void this.changeTemplates('delete_template', shared, id);
  }

  protected beginRename({ id }: Listed): void {
    this.deleting.set('');
    this.renaming.set(id);
    setTimeout(() => this.element.querySelector<HTMLInputElement>('.rename input')?.select());
  }

  protected rename(event: Event, { id, name: before, shared }: Listed, value: string): void {
    event.preventDefault();
    const name = value.trim();
    if (!name) return;
    this.renaming.set('');
    if (name !== before) void this.changeTemplates('rename_template', shared, id, { name });
  }

  protected setSpace(clearance: number): void {
    if (clearance >= 0.05 && clearance <= 5) this.editor.setCut({ clearance });
  }

  protected blur(event: Event): void {
    (event.target as HTMLElement).blur();
  }

  /** The answer has those that another window saved too. */
  private async changeTemplates(command: string, shared: boolean, template: Template | string, more = {}): Promise<void> {
    try {
      const templates = await this.bridge.call<Template[]>(ID, command, { folder: shared ? '' : this.folder(), template, ...more });
      (shared ? this.sharedTemplates : this.ownTemplates).set(templates);
      this.saveError.set('');
    } catch (error) {
      this.saveError.set(messageOf(error));
    }
  }

  private async check(): Promise<void> {
    const key = this.drawnKey();
    const labels = [...this.editor.selectedKeys()].map((piece) => this.sync.labelOf(piece)).filter(Boolean);
    const args = { drawings: this.drawn(), own: [...labels, ...this.sync.removed()] };
    // It is only a warning: if KiCad does not answer, the next change asks again.
    const found = await this.bridge.call<Clash>(ID, 'check', args).catch(() => null);
    if (key === this.drawnKey()) this.clash.set(found && { key, found });
  }

  private keepDraft(): void {
    const path = this.path();
    // An offer that was not answered is still kept while there is nothing newer.
    const draft = this.sync.draft() ?? this.offer();
    const content = JSON.stringify(draft);
    if (!path || content === this.kept) return;
    this.kept = content;
    this.bridge.call(ID, 'keep_draft', { path, draft }).catch(() => (this.kept = ''));
  }

  /** The last ready made drawing, if it was not touched and is not on the board: another one takes its place. */
  private isReplaceable(): boolean {
    const key = this.editor.untouched();
    return !!key && !this.sync.labelOf(key);
  }

  /** From the origin of the design. */
  private viewCentre(): Point {
    const { x, y, width, height } = this.zoom.view();
    const [ox, oy] = this.editor.design().origin;
    return [x + width / 2 - ox, y + height / 2 - oy];
  }

  /** What is selected, on the board. */
  private boundsOnBoard(): Box {
    const { origin: [x, y] } = this.editor.design();
    const [x0, y0, x1, y1] = boundsOfAll(this.editor.selected(), this.metricOf) ?? [0, 0, 0, 0];
    return [x + x0, y + y0, x + x1, y + y1];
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

  /** Zooms the view to what is selected and its connector. */
  protected look(part: Part | null = null): void {
    const { back } = this.editor.design();
    const [a, b, c, d] = this.boundsOnBoard();
    const points: Point[] = [[a, b], [c, d]];
    for (const pad of part?.pads ?? []) points.push([back ? -pad.x : pad.x, pad.y]);
    const [x0, y0, x1, y1] = boxOf(points);
    const margin = Math.max(x1 - x0, y1 - y0) * 0.3 + 1;
    // The other side is set up first, with its own effect, so it does not overwrite this view.
    setTimeout(() => this.zoom.go({ x: x0 - margin, y: y0 - margin, width: x1 - x0 + 2 * margin, height: y1 - y0 + 2 * margin }));
  }
}

function textsOf(items: readonly Item[]): Text[] {
  return items.filter((item): item is Text => item.kind === 'text');
}
