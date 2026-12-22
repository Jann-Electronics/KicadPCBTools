import { signal } from '@angular/core';

import { Section } from './profile';

export interface Field {
  xs: Float64Array;
  ys: Float64Array;
  phi: Float32Array;
  odd: boolean;
}

/** Ohm, and seconds, henries and farads per meter. */
export interface Solution {
  Z: number;
  Zcomm?: number;
  eeff: number;
  Tp: number;
  L: number;
  C: number;
  W1: number;
  converged?: boolean;
  field: Field;
}

export type Result = { solution: Solution } | { error: string };

interface Waiter {
  resolve: (solution: Solution) => void;
  reject: (error: Error) => void;
}

const DEBOUNCE_MS = 150;
const MAX_RESULTS = 120;
/** Below this no normal manufacturer etches a track, and the solver takes long to search. */
const MIN_WIDTH = 0.05;
export const GAPS = { min: 0.05, max: 2 };

/** Runs the solver in a worker, one case at a time, and keeps what it already calculated. */
export class FieldSolver {
  readonly results = signal<ReadonlyMap<string, Result>>(new Map());

  private worker: Worker | null = null;
  private readonly waiters = new Map<number, Waiter>();
  private nextId = 0;
  private wanted: Section[] = [];
  private running = '';
  private fitting = 0;
  private timer = 0;

  /** Cases on screen, most urgent first. Replaces the previous list. */
  want(sections: Section[]): void {
    this.wanted = sections;
    // A case no longer on screen can take seconds: it is not worth waiting for it.
    if (this.running && !this.fitting && !sections.some((s) => keyOf(s) === this.running)) this.restart();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.pump(), DEBOUNCE_MS);
  }

  /** Without the field, for when nothing is drawn. */
  async impedance(section: Section): Promise<number> {
    return (await this.ask({ op: 'compute', g: section, opts: { precision: 'normal' } })).Z;
  }

  /** Width that gives the target impedance, or the highest one reached and at what width. */
  async fitWidth(section: Section, target: number): Promise<{ width: number } | { highest: number; narrowest: number }> {
    return this.whileFitting(async () => {
      const narrowest = { ...section, W1: MIN_WIDTH };
      if (section.etch > 0) narrowest.W1 = Math.max(MIN_WIDTH, ((2 * section.T) / section.etch) * 1.05);
      const { Z } = await this.ask({ op: 'compute', g: narrowest, opts: { precision: 'fast', oddOnly: true } });
      const limit = { highest: Z, narrowest: narrowest.W1 };
      if (Z < target) return limit;
      const { W1, converged } = await this.ask({ op: 'solveWidth', g: section, target, opts: { precision: 'normal' } });
      return converged ? { width: W1 } : limit;
    });
  }

  /** Width that gives the target impedance with the gap it leaves free, so two routed tracks do not move. */
  async fitBetween(section: Section, centres: number, target: number): Promise<{ width: number } | { lowest: number; highest: number }> {
    return this.whileFitting(() =>
      findBetween(centres, target, async (W1, gap) => {
        const solution = await this.ask({ op: 'compute', g: { ...section, W1, gap }, opts: { precision: 'normal', oddOnly: true } });
        return solution.Z;
      }),
    );
  }

  /** Gap that gives the target impedance, or what is reached with the ones in GAPS. */
  async fitGap(section: Section, target: number): Promise<{ gap: number } | { lowest: number; highest: number }> {
    return this.whileFitting(() =>
      findGap(target, async (gap) => {
        const solution = await this.ask({ op: 'compute', g: { ...section, gap }, opts: { precision: 'normal', oddOnly: true } });
        return solution.Z;
      }),
    );
  }

  private async whileFitting<T>(work: () => Promise<T>): Promise<T> {
    this.fitting++;
    try {
      return await work();
    } finally {
      this.fitting--;
    }
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    const section = this.wanted.find((s) => !this.results().has(keyOf(s)));
    if (!section) return;
    const key = (this.running = keyOf(section));
    let result: Result;
    try {
      result = { solution: await this.ask({ op: 'compute', g: section, opts: { precision: 'normal', field: true } }) };
    } catch (error) {
      result = { error: (error as Error).message };
    }
    if (this.running !== key) return;
    this.running = '';
    const entries = [...this.results(), [key, result] as const];
    this.results.set(new Map(entries.slice(-MAX_RESULTS)));
    void this.pump();
  }

  private ask(message: object): Promise<Solution> {
    const worker = (this.worker ??= this.start());
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.waiters.set(id, { resolve, reject });
      worker.postMessage({ id, ...message });
    });
  }

  private start(): Worker {
    const worker = new Worker(new URL('./solver.worker', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => {
      const waiter = this.waiters.get(data.id);
      this.waiters.delete(data.id);
      if (data.ok) waiter?.resolve(data.result);
      else waiter?.reject(new Error(data.error));
    };
    worker.onerror = (event) => {
      const waiting = [...this.waiters.values()];
      this.worker = null;
      this.waiters.clear();
      for (const { reject } of waiting) reject(new Error(`The solver stopped: ${event.message || 'it could not start'}`));
    };
    return worker;
  }

  private restart(): void {
    this.worker?.terminate();
    this.worker = null;
    this.waiters.clear();
    this.running = '';
  }
}

/** With the centers fixed, a narrower track is also farther from the other one: the impedance rises with the gap. */
export async function findBetween(
  centres: number,
  target: number,
  impedanceAt: (width: number, gap: number) => Promise<number>,
): Promise<{ width: number } | { lowest: number; highest: number }> {
  const gaps = { min: GAPS.min, max: centres - MIN_WIDTH };
  if (gaps.max <= gaps.min) throw new Error('The tracks are too close to fit a width between them.');
  const found = await findGap(target, (gap) => impedanceAt(centres - gap, gap), gaps);
  return 'gap' in found ? { width: centres - found.gap } : found;
}

/** The differential impedance always rises with the gap: closing the interval is enough (Illinois method). */
export async function findGap(
  target: number,
  impedanceAt: (gap: number) => Promise<number>,
  gaps = GAPS,
): Promise<{ gap: number } | { lowest: number; highest: number }> {
  let [low, high] = [Math.log(gaps.min), Math.log(gaps.max)];
  const lowest = await impedanceAt(gaps.min);
  const highest = await impedanceAt(gaps.max);
  if (target < lowest || target > highest) return { lowest, highest };
  let [under, over] = [lowest - target, highest - target];
  let side = 0;
  let at = low;
  for (let n = 0; n < 30; n++) {
    at = over === under ? low : (low * over - high * under) / (over - under);
    const error = (await impedanceAt(Math.exp(at))) - target;
    if (Math.abs(error) < 2e-4 * target) break;
    if (error < 0) {
      [low, under] = [at, error];
      if (side < 0) over /= 2;
      side = -1;
    } else {
      [high, over] = [at, error];
      if (side > 0) under /= 2;
      side = 1;
    }
  }
  return { gap: Math.exp(at) };
}

export function keyOf(section: Section): string {
  return JSON.stringify(section);
}
