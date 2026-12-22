import { NgTemplateOutlet } from '@angular/common';
import { afterNextRender, Component, computed, DestroyRef, ElementRef, inject, Injector, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { Bridge, messageOf } from '../../core/bridge';
import { Job, Outcome } from '../../core/job';
import { boardLoader } from '../../core/loader';
import { elementWidth } from '../../shared/element-size';
import { Glyph } from '../../shared/glyph';
import { JobStatus } from '../../shared/job-status';
import { Option, Segmented } from '../../shared/segmented';
import { Resizer } from '../../shared/resizer';
import { ToolPage } from '../../shared/tool-page';
import { Menu } from './menu';
import { OutputOptions } from './output-options';
import {
  addOutput, canAdd, Config, GROUPS, isTable, Kind, KINDS, Layer, nameOutputs, Output, readsBoard, readsSchematic, targetOf, withoutBase,
} from './outputs';
import { TableOutput } from './table-output';
import { Bom, ID, Pnp, Tables } from './tables';

interface BoardState {
  layers: Layer[];
  variables: Record<string, string>;
  hasSchematic: boolean;
  unsaved: boolean;
  schematicOpen: boolean;
  bom: Bom;
  pnp: Pnp;
}

interface Opened extends BoardState {
  folder: string;
  config: Config;
  kinds: Record<Kind, Output>;
  warnings: string[];
}

interface Result {
  id: string;
  files: string[];
  notes: string[];
  error: string;
}

interface Exported {
  results: Result[];
  state: BoardState;
  warning?: string;
}

const LIST = { min: 220, start: 280, max: 460 };
/** With less width the list or the detail is shown, not both. */
const NARROW = 840;
const MIN_DETAIL = 560;

@Component({
  selector: 'app-project-exporter',
  imports: [Glyph, JobStatus, Menu, NgTemplateOutlet, OutputOptions, Resizer, RouterLink, Segmented, TableOutput, ToolPage],
  templateUrl: './project-exporter.html',
  styleUrl: './project-exporter.css',
})
export class ProjectExporter {
  protected readonly formats: Option<string>[] = [
    { value: 'csv', label: 'CSV' },
    { value: 'xlsx', label: 'XLSX' },
    { value: 'txt', label: 'TXT' },
  ];
  protected readonly kinds = KINDS;
  protected readonly backGlyph = 'M15 6l-6 6 6 6';

  private readonly bridge = inject(Bridge);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  protected readonly job = new Job(this.bridge);
  protected readonly busy = computed(() => this.job.state().kind === 'running');
  protected readonly canCancel = computed(() => {
    const state = this.job.state();
    return state.kind === 'running' && state.canCancel;
  });
  protected readonly tables = new Tables(this.bridge, (error) => this.fail(error));

  protected readonly config = signal<Config>({ base: '', outputs: [] });
  protected readonly state = signal<Omit<BoardState, 'bom' | 'pnp'>>({
    layers: [], variables: {}, hasSchematic: true, unsaved: false, schematicOpen: false,
  });
  protected readonly folder = signal('');
  private readonly fresh = signal<Partial<Record<Kind, Output>>>({});
  private readonly results = signal<Record<string, Result>>({});
  /** Degrees the board is turned with Board Rotate. */
  protected readonly turned = signal(0);
  protected readonly exported = signal(false);

  protected readonly selectedId = signal('');
  protected readonly selected = computed(() => this.config().outputs.find((output) => output.id === this.selectedId()));
  /** In a list so that switching output draws the detail again, from the top. */
  protected readonly shown = computed(() => (this.selected() ? [this.selected()!] : []));
  protected readonly removing = signal(false);
  /** In a narrow window, whether the detail is shown instead of the list. */
  protected readonly inDetail = signal(false);

  private readonly room = elementWidth();
  protected readonly narrow = computed(() => this.room() > 0 && this.room() < NARROW);
  private readonly chosenWidth = signal(LIST.start);
  protected readonly minList = LIST.min;
  protected readonly maxList = computed(() => Math.max(LIST.min, Math.min(LIST.max, this.room() - 56 - MIN_DETAIL)));
  protected readonly listWidth = computed(() => Math.min(this.chosenWidth(), this.maxList()));

  protected readonly names = computed(() => nameOutputs(this.config().outputs));
  protected readonly groups = computed(() =>
    GROUPS.map((group) => ({
      name: group.name,
      outputs: this.config()
        .outputs.filter((output) => group.kinds.includes(output.kind))
        .sort((a, b) => group.kinds.indexOf(a.kind) - group.kinds.indexOf(b.kind))
        .map((output) => {
          const path = targetOf(output, this.config().base, this.state().variables);
          return {
            ...output,
            name: this.names()[output.id],
            path,
            short: withoutBase(path, this.config().base, this.state().variables),
            failed: !!this.results()[output.id]?.error,
          };
        }),
    })).filter((group) => group.outputs.length),
  );
  protected readonly additions = computed(() =>
    GROUPS.map((group) => ({
      name: group.name,
      kinds: group.kinds.map((kind) => ({ kind, name: KINDS[kind].name, free: canAdd(kind, this.config().outputs) })),
    })),
  );
  protected readonly path = computed(() => {
    const output = this.selected();
    return output ? targetOf(output, this.config().base, this.state().variables) : '';
  });
  protected readonly result = computed(() => this.results()[this.selectedId()] as Result | undefined);
  /** The ones of the BOM are already next to its grouping. */
  protected readonly notes = computed(() =>
    (this.result()?.notes ?? []).filter((note) => !this.tables.bom().notes.includes(note)),
  );
  protected readonly missingSchematic = computed(() => {
    const output = this.selected();
    return !!output && readsSchematic(output) && !this.state().hasSchematic;
  });
  protected readonly isTurned = computed(() => !!this.turned() && !!this.selected() && !!KINDS[this.selected()!.kind].turns);

  protected readonly enabled = computed(() => this.config().outputs.filter((output) => output.enabled));
  protected readonly mustSave = computed(() => this.state().unsaved && this.enabled().some(readsBoard));
  protected readonly oneMustSave = computed(() => this.state().unsaved && !!this.selected() && readsBoard(this.selected()!));
  protected readonly remindSchematic = computed(
    () => this.state().schematicOpen && this.enabled().some(readsSchematic),
  );

  protected readonly loader = boardLoader(() => this.open());

  constructor() {
    const refresh = () => void this.refresh();
    window.addEventListener('focus', refresh);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('focus', refresh));
  }

  protected select(id: string): void {
    this.selectedId.set(id);
    this.removing.set(false);
    this.inDetail.set(true);
  }

  protected setBase(base: string): void {
    this.config.update((config) => ({ ...config, base }));
    this.touched();
  }

  protected update(id: string, change: Partial<Output>): void {
    this.config.update((config) => ({
      ...config,
      outputs: config.outputs.map((output) => (output.id === id ? { ...output, ...change } : output)),
    }));
    this.touched(id);
  }

  protected change(change: Partial<Output>): void {
    this.update(this.selectedId(), change);
  }

  protected add(kind: Kind): void {
    this.config.update((config) => ({ ...config, outputs: addOutput(config.outputs, this.fresh()[kind]!) }));
    const { id } = this.config().outputs.at(-1)!;
    this.select(id);
    afterNextRender(() => this.element.querySelector(`[data-id="${id}"]`)?.scrollIntoView({ block: 'nearest' }), {
      injector: this.injector,
    });
  }

  protected remove(): void {
    const id = this.selectedId();
    this.config.update((config) => ({ ...config, outputs: config.outputs.filter((output) => output.id !== id) }));
    this.removing.set(false);
    this.inDetail.set(false);
    this.selectedId.set(this.groups()[0]?.outputs[0].id ?? '');
  }

  protected setListWidth(width: number): void {
    this.chosenWidth.set(width);
  }

  protected resetListWidth(): void {
    this.chosenWidth.set(LIST.start);
  }

  protected async pickBase(): Promise<void> {
    const base = await this.ask<string>('pick_folder', { base: '', current: this.config().base, is_base: true });
    if (base !== null) this.setBase(base);
  }

  protected async pickFolder(): Promise<void> {
    const { id, folder: current } = this.selected()!;
    const folder = await this.ask<string>('pick_folder', { base: this.config().base, current });
    if (folder !== null) this.update(id, { folder });
  }

  protected async pickFile(name: string, kind: string): Promise<void> {
    const { id } = this.selected()!;
    const path = await this.ask<string>('pick_file', { kind });
    const output = this.config().outputs.find((other) => other.id === id);
    if (path && output) this.update(id, { options: { ...output.options, [name]: path } });
  }

  protected exportAll(): void {
    this.export(this.enabled().map((output) => output.id), this.mustSave());
  }

  protected exportOne(): void {
    this.export([this.selectedId()], this.oneMustSave());
  }

  protected openFolder(): void {
    void this.ask('open_folder', { base: this.config().base });
  }

  protected saveConfig(): void {
    void this.job.run('Saving the configuration...', async () => {
      await this.tables.settled();
      const path = await this.bridge.call<string>(ID, 'save', { config: this.config() });
      return { title: 'Configuration saved in the project', detail: `${path}\nIt loads by itself next time.` };
    });
  }

  protected copyConfig(): void {
    void this.job.run('Choose the folder of the other project...', async () => {
      const copied = await this.bridge.call<{ config: Config; bom: Bom; pnp: Pnp } | null>(ID, 'copy_config');
      if (!copied) return null;
      this.setConfig(copied.config);
      this.tables.adopt(copied);
      return { title: 'Configuration copied', detail: 'It is saved in this project when you export.' };
    });
  }

  protected importTable(): void {
    const { id, kind, options } = this.selected()!;
    void this.job.run('Importing the configuration...', async () => {
      const state = await this.bridge.call<((Bom | Pnp) & { format: string }) | null>(ID, 'import_table_config', { file: kind });
      if (!state) return null;
      this.tables.adoptOne(state);
      this.update(id, { options: { ...options, format: state.format } });
      return { title: `${KINDS[kind].name} configuration imported` };
    });
  }

  protected exportTable(): void {
    const { kind } = this.selected()!;
    void this.job.run('Exporting the configuration...', async () => {
      await this.tables.settled();
      const path = await this.bridge.call<string>(ID, 'export_table_config', { file: kind, config: this.config() });
      return path ? { title: `${KINDS[kind].name} configuration exported`, detail: path } : null;
    });
  }

  protected reload(): void {
    void this.job.run('Reading the board...', async () => {
      await this.read();
      return { title: 'Board read again', detail: 'Your configuration was kept.' };
    });
  }

  protected isTable(kind: Kind): kind is 'bom' | 'pnp' {
    return isTable(kind);
  }

  private export(ids: string[], save: boolean): void {
    void this.job.run('Reading the board...', async (job) => {
      await this.tables.settled();
      const answer = await this.bridge.call<Exported>(
        ID, 'export', { config: this.config(), ids, names: this.names(), save }, job,
      );
      this.adopt(answer.state);
      if (!answer.results.length)
        return {
          title: 'The board has unsaved changes, so nothing was exported',
          detail: 'These files come from the saved board. Save it here or in KiCad.',
          tone: 'warn',
        };
      this.results.update((results) => ({ ...results, ...Object.fromEntries(answer.results.map((r) => [r.id, r])) }));
      const outcome = summarize(answer, this.names());
      this.exported.set(answer.results.some((result) => result.files.length));
      return outcome;
    });
  }

  private async open(): Promise<void> {
    const opened = await this.bridge.call<Opened>(ID, 'open');
    this.folder.set(opened.folder);
    this.fresh.set(opened.kinds);
    this.adopt(opened);
    this.setConfig(opened.config);
    this.job.dismiss();
    this.turned.set(await this.readTurn());
    if (opened.warnings.length)
      this.job.show({
        title: 'A saved configuration could not be loaded, so the defaults are used',
        detail: opened.warnings.join('\n'),
        tone: 'warn',
      });
  }

  /** What changed in KiCad while the window was in the background. If KiCad does not answer, the previous state stays. */
  private async refresh(): Promise<void> {
    if (!this.loader.ready() || this.busy()) return;
    await this.read().catch(() => undefined);
  }

  private async read(): Promise<void> {
    await this.tables.settled();
    this.adopt(await this.bridge.call<BoardState>(ID, 'reload'));
    this.turned.set(await this.readTurn());
  }

  /** It is only a warning: if it cannot be known, the export goes ahead. */
  private readTurn(): Promise<number> {
    return this.bridge.call<number>('board-rotate', 'angle').catch(() => 0);
  }

  private adopt({ bom, pnp, ...state }: BoardState): void {
    const { layers, variables, hasSchematic, unsaved, schematicOpen } = state;
    this.state.set({ layers, variables, hasSchematic, unsaved, schematicOpen });
    this.tables.adopt({ bom, pnp });
  }

  private setConfig(config: Config): void {
    this.config.set(config);
    this.results.set({});
    this.exported.set(false);
    this.inDetail.set(false);
    this.removing.set(false);
    this.selectedId.set(this.groups()[0]?.outputs[0].id ?? '');
  }

  /** The previous result no longer matches what is shown. */
  private touched(id?: string): void {
    this.job.dismiss();
    if (id)
      this.results.update((results) => Object.fromEntries(Object.entries(results).filter(([other]) => other !== id)));
  }

  private async ask<T>(command: string, args: object): Promise<T | null> {
    try {
      return await this.bridge.call<T | null>(ID, command, args);
    } catch (error) {
      this.fail(error);
      return null;
    }
  }

  private fail(error: unknown): void {
    this.job.show({ title: messageOf(error), tone: 'error' });
  }
}

function summarize({ results, warning }: Exported, names: Record<string, string>): Outcome {
  const failed = results.filter((result) => result.error);
  const done = results.length - failed.length;
  const single = results.length === 1 ? results[0] : null;
  const lines = [
    ...[...failed, ...results.filter((result) => result.notes.length)].map(
      ({ id, error, notes }) => `${single ? '' : `${names[id]}: `}${error || notes.join(' ')}`,
    ),
    ...(warning ? [`The configuration was not saved: ${warning}`] : []),
  ];
  const title = single
    ? `${names[single.id]} ${single.error ? 'was not exported' : 'exported'}`
    : failed.length
      ? `${done} of ${results.length} outputs exported`
      : `${done} outputs exported`;
  const detail = lines.join('\n') || (single ? single.files.join('\n') : '');
  return { title, detail, tone: failed.length ? (done ? 'warn' : 'error') : lines.length ? 'warn' : 'ok' };
}
