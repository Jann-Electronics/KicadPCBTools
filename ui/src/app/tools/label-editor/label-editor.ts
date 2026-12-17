import { Component, computed, DestroyRef, effect, inject, linkedSignal, signal, untracked } from '@angular/core';

import { Board } from '../../core/board';
import { Bridge, messageOf } from '../../core/bridge';
import { Point } from '../../core/geometry';
import { Job, Outcome } from '../../core/job';
import { boardLoader } from '../../core/loader';
import { pollWhileVisible } from '../../core/poll';
import { ZoomView } from '../../core/zoom-view';
import { JobStatus } from '../../shared/job-status';
import { Option, Segmented } from '../../shared/segmented';
import { Split } from '../../shared/split';
import { ToolPage } from '../../shared/tool-page';
import { stepsOf } from './artwork';
import { labelFor, pinTextSize, rowOf, Side as RowSide, titleOf } from './connector';
import { boundsOfAll, Box, boxOf, follow, Item, newId, Pose, resolve, Text, text } from './design';
import { Drawing, Part } from './drawing';
import { Editor } from './editor';
import { ItemProperties } from './item-properties';
import { LabelArt } from './label-art';
import { LabelCanvas } from './label-canvas';
import { LabelToolbar } from './label-toolbar';
import { SpotEdit } from './spot-edit';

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
  grid: { step: number; own: number[] };
}

/** The KiCad label that belongs to a design, and where it was the last time it was read. */
interface Placed {
  id: string;
  pose: Pose;
}

const ID = 'label-editor';

@Component({
  selector: 'app-label-editor',
  imports: [ItemProperties, JobStatus, LabelArt, LabelCanvas, LabelToolbar, Segmented, Split, ToolPage],
  providers: [Editor, SpotEdit],
  templateUrl: './label-editor.html',
  styleUrl: './label-editor.css',
})
export class LabelEditor {
  private readonly bridge = inject(Bridge);
  private readonly kicad = inject(Board);
  protected readonly editor = inject(Editor);
  protected readonly job = new Job(this.bridge);
  protected readonly busy = computed(() => this.job.state().kind === 'running');
  protected readonly zoom = new ZoomView();

  protected readonly board = signal<Drawing>({ parts: [], loose: { front: [], back: [] }, outline: '', bounds: null });
  private readonly selectedIds = signal<string[]>([], { equal: (a, b) => a.join() === b.join() });
  private readonly placed = signal<ReadonlyMap<string, Placed>>(new Map());
  protected readonly current = computed(() => this.placed().get(this.editor.design().key) ?? null);
  private boardKey = '';

  protected readonly folder = signal('');
  protected readonly templates = signal<Template[]>([]);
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
  protected readonly nameIsTaken = computed(() => this.templates().some((t) => t.name === this.templateName().trim()));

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
  protected readonly selectedLabelTexts = computed(() => wordsOf(this.selectedPart()));
  protected readonly labels = computed(() =>
    this.board()
      .parts.filter((part) => part.label)
      .map((part) => ({ part, texts: wordsOf(part) }))
      .sort((a, b) => a.texts.localeCompare(b.texts, undefined, { numeric: true })),
  );

  protected readonly loader = boardLoader(async () => {
    const { folder, fonts, templates, grid } = await this.bridge.call<Opened>(ID, 'open');
    await this.draw();
    this.folder.set(folder);
    this.editor.fonts.set(fonts);
    this.editor.step.set(grid.step);
    this.editor.ownSteps.set(grid.own);
    this.templates.set(templates);
    this.saveError.set('');
    const key = this.kicad.key();
    if (key === this.boardKey) return;
    this.boardKey = key;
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

  protected edit(part: Part, zoom = true): void {
    this.leave(() => {
      const label = (this.board().parts.find((p) => p.id === part.id) ?? part).label!;
      const { items, origin } = follow(label.items, label.anchor, label);
      this.editor.load(items, origin, '', label.back);
      this.editor.settle();
      this.editor.selectAll();
      this.remember(this.editor.design().key, { id: part.id, pose: label });
      if (zoom) this.look();
    });
  }

  protected remove(id: string): void {
    void this.job.run('Deleting the label...', async (job) => {
      await this.bridge.call(ID, 'remove', { label: id }, job);
      const gone = [...this.placed()].filter(([, label]) => label.id === id).map(([key]) => key);
      this.editor.forget(gone);
      this.placed.update((placed) => new Map([...placed].filter(([key]) => !gone.includes(key))));
      await this.draw();
      return { title: 'Label deleted', detail: 'Press Ctrl+Z in KiCad to undo.' };
    });
  }

  /** Pastes what was copied as another label. Without a place, it goes to the center of the view. */
  protected paste(at: Point | null): void {
    const { editor } = this;
    const { items } = editor.clip()!;
    const { x, y, width, height } = this.zoom.view();
    const { back } = editor.design();
    this.leave(() => {
      editor.load(items, editor.wayTo(items, at ?? [x + width / 2, y + height / 2]), '', back);
      editor.selectAll();
    });
  }

  protected startOver(): void {
    this.leave(() => this.editor.clear());
  }

  protected measureFrom(part: Part): void {
    this.editor.measureFrom(this.row()!.centre, part.reference);
  }

  protected place(): void {
    void this.job.run(this.current() ? 'Updating the label...' : 'Placing the label...', async (job) => {
      const updated = await this.write(job, true);
      const crowded = this.editor.crowded().size;
      return {
        title: updated ? 'Label updated' : 'Label placed',
        detail: [
          crowded ? 'Some texts do not fit: they are marked in orange.' : '',
          'In KiCad it moves as one piece. Press Ctrl+Z there to undo.',
        ].filter(Boolean).join('\n'),
        tone: crowded ? 'warn' : 'ok',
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
        const { x, y, width, height } = this.zoom.view();
        this.editor.suggest(template.items, [Math.round(x + width / 2), Math.round(y + height / 2)], '', back);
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
    const known = this.templates().find((t) => t.name === name);
    void this.save(
      known
        ? this.templates().map((t) => (t === known ? { ...t, items } : t))
        : [...this.templates(), { id: newId(), name, items }],
    );
  }

  protected deleteTemplate(template: Template): void {
    this.deleting.set('');
    void this.save(this.templates().filter((t) => t !== template));
  }

  protected valueOf(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  protected blur(event: Event): void {
    (event.target as HTMLElement).blur();
  }

  private async save(templates: Template[]): Promise<void> {
    try {
      await this.bridge.call(ID, 'save', { folder: this.folder(), templates });
      this.templates.set(templates);
      this.saveError.set('');
    } catch (error) {
      this.saveError.set(messageOf(error));
    }
  }

  /** Switches to another design. The one left goes to the board first, unless `replaces` says it is not needed. */
  private leave(next: () => void, replaces = false): void {
    if (this.busy()) return;
    if (replaces || !this.editor.pending()) {
      this.job.dismiss();
      next();
      return;
    }
    void this.job.run('Saving the label...', async (job) => {
      const left = await this.keep(job);
      next();
      return left;
    });
  }

  private async keep(job: string): Promise<Outcome | null> {
    if (!this.editor.pending()) return null;
    const updated = await this.write(job, false);
    return {
      title: updated ? 'The label you left was updated' : 'The label you left was placed',
      detail: 'Press Ctrl+Z in KiCad to undo.',
    };
  }

  /** Returns whether the label was already on the board. */
  private async write(job: string, select: boolean): Promise<boolean> {
    const { editor } = this;
    // If the label moved in KiCad, it is updated where it is now.
    if (this.current()) await this.draw();
    await editor.letters.load(editor.texts());
    const { key, origin, back } = editor.design();
    const settle = editor.settleLater();
    const steps = editor.steps().map(({ item, ...step }) => step);
    const args = { steps, items: editor.items(), origin, back, replace: this.current()?.id ?? '', select };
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
  return textsOf(part?.label?.items ?? []).map((t) => t.text.trim()).filter(Boolean).join(', ');
}

function textsOf(items: readonly Item[]): Text[] {
  return items.filter((item): item is Text => item.kind === 'text');
}
