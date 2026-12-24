import { signal } from '@angular/core';

import { Bridge } from '../../core/bridge';
import { Field } from './bom-columns';

export type File = 'bom' | 'pnp';

interface Table {
  headers: string[];
  rows: string[][];
}

export interface Bom extends Table {
  fields: Field[];
  /** The first option is no grouping. */
  groupings: string[];
  grouping: number;
  notes: string[];
}

export interface PnpOptions {
  include_top_components: boolean;
  include_bottom_components: boolean;
  smd_only: boolean;
  exclude_dnp: boolean;
  coordinate_units: number;
  rotation_format: number;
  selected_origin: number;
  invert_x: boolean;
  invert_y: boolean;
}

export interface Pnp extends Table {
  options: PnpOptions;
  origins: string[];
  total: number;
}

export const ID = 'project-exporter';

/** The content of the BOM and the Pick and Place. Python calculates it on every change. */
export class Tables {
  readonly bom = signal<Bom>({ headers: [], rows: [], fields: [], groupings: [], grouping: 0, notes: [] });
  readonly pnp = signal<Pnp>({
    headers: [],
    rows: [],
    origins: [],
    total: 0,
    options: {
      include_top_components: true,
      include_bottom_components: true,
      smd_only: false,
      exclude_dnp: true,
      coordinate_units: 0,
      rotation_format: 0,
      selected_origin: 0,
      invert_x: false,
      invert_y: false,
    },
  });
  /** Changes are sent one at a time: each answer brings the whole table. */
  private changes: Promise<void> = Promise.resolve();

  constructor(
    private readonly bridge: Bridge,
    private readonly fail: (error: unknown) => void,
    private readonly changed: () => void,
  ) {}

  adopt(state: { bom: Bom; pnp: Pnp }): void {
    this.bom.set(state.bom);
    this.pnp.set(state.pnp);
  }

  private adoptOne(state: Bom | Pnp): void {
    if ('fields' in state) this.bom.set(state);
    else this.pnp.set(state);
  }

  change(command: string, args: object, done?: () => void): void {
    this.changed();
    this.changes = this.changes.then(async () => {
      try {
        this.adoptOne(await this.bridge.call<Bom | Pnp>(ID, command, args));
        done?.();
      } catch (error) {
        this.fail(error);
      }
    });
  }

  /** Waits for the changes that have not reached Python yet. */
  settled(): Promise<void> {
    return this.changes;
  }
}
