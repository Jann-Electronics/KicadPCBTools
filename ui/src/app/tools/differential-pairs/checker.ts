import { signal } from '@angular/core';

import { Bridge, messageOf } from '../../core/bridge';
import { Drawn, Measured } from './frame';
import { Sketch } from './sketch';
import { Shape } from './trace';

/** What the checks need to know of the screen. */
export interface Screen {
  ground: () => string;
  isRead: () => boolean;
  /** Whether the sizes that were typed can be used. */
  isValid: () => boolean;
  /** Whether a click waits for what it places. */
  isWaiting: () => boolean;
  settle: () => void;
}

/** Measures what is drawn against the board, one request at a time. */
export class Checker {
  /** Why what is drawn could not be checked. What is on screen may be from before. */
  readonly failure = signal('');
  isBusy = false;
  private hasToCheck = false;
  /** Those of the last check, and the routed pairs that it did not count. */
  private last: Shape[] = [];
  private lastWithout = '';
  private readonly warmed = new Set<string>();
  /** How many times the board was read. */
  private reads = 0;

  constructor(private readonly bridge: Bridge, private readonly id: string, private readonly sketch: Sketch, private readonly screen: Screen) {}

  /** What was measured is of the board from before. */
  forget(): void {
    this.reads++;
    this.warmed.clear();
    this.last = [];
  }

  toSend({ trace, pair, shape: shown, asked, measures, paths, carried }: Drawn & { carried?: unknown }, isFinal: boolean): object {
    const shape = isFinal ? shown : asked;
    const ground = (trace.base ?? this.sketch.state().sizes[pair.nets.join()])?.ground ? this.screen.ground() : '';
    return {
      nets: trace.nets,
      legs: shape.legs.map(({ layer, width, options, around, isHeld }, i) => ({
        layer, width, options: isFinal ? (paths[i] ? [paths[i]] : []) : options.map((option) => option.paths), around: isFinal || isHeld || !around ? null : { ...around, is_short: !!carried, before: carried && !around.head ? paths[i] : null }, redo: !isFinal && isHeld ? (around ?? null) : null,
      })),
      vias: shape.vias.map(({ points }) => points), diameter: measures.via, drill: measures.drill, ground,
      is_joined: this.sketch.places().has(trace.end ?? ''),
    };
  }

  /** Measures everything drawn against the board. While it does, the next one waits. */
  async check(): Promise<void> {
    this.hasToCheck = true;
    while (this.isBusy) await new Promise((resolve) => setTimeout(resolve, 10));
    if (!this.hasToCheck) return;
    this.isBusy = true;
    try {
      while (this.hasToCheck) {
        this.hasToCheck = false;
        await this.look();
        const drawn = this.sketch.toMeasure();
        const shapes = drawn.map(({ asked }) => asked);
        const removed = this.sketch.removed();
        const isSame = removed.join() === this.lastWithout && shapes.length === this.last.length && shapes.every((shape, i) => shape === this.last[i]);
        if (!this.screen.isRead() || !this.screen.isValid()) continue;
        if (isSame || !drawn.length) this.failure.set('');
        if (isSame) continue;
        if (!drawn.length) {
          this.last = [];
          this.lastWithout = '';
          continue;
        }
        const traces = drawn.map((one) => this.toSend(one, false));
        const { reads } = this;
        const found = await this.bridge.call<Measured[]>(this.id, 'check', { traces, removed }).catch((error) => {
          this.failure.set(messageOf(error));
          return null;
        });
        if (!found) continue;
        this.failure.set('');
        // If the board was read meanwhile, this is of the one from before, and it is checked again.
        this.last = reads === this.reads ? shapes : [];
        this.lastWithout = removed.join();
        this.sketch.setMeasured(drawn, found);
        this.screen.settle();
      }
      // Where the pointer can go next, so that it is known when it gets there.
      await this.look(true);
      await this.warm();
    } finally {
      this.isBusy = false;
    }
  }

  /** Measures where the pair will probably go, for that to be fast. */
  private async warm(): Promise<void> {
    for (const { key, one } of this.sketch.ahead()) {
      if (this.hasToCheck || this.screen.isWaiting() || !this.screen.isValid()) return;
      const known = `${this.reads} ${key}`;
      if (this.warmed.has(known)) continue;
      const others = this.sketch.toMeasure().filter(({ trace }) => trace.id !== one.trace.id);
      const traces = [...others.map((other) => this.toSend(other, true)), this.toSend(one, false)];
      await this.bridge.call(this.id, 'check', { traces, removed: this.sketch.removed() }).catch(() => null);
      this.warmed.add(known);
    }
  }

  /** Finds out which ways out of the pads and which turns of the vias are free, for the drawing to use those. */
  private async look(ahead = false): Promise<void> {
    if (!this.screen.isRead() || !this.screen.isValid()) return;
    // The routed pair that is selected will not be there once it is dragged.
    const taken = ahead ? this.sketch.taken()?.trace.replaces : undefined;
    const removed = [...this.sketch.removed(), ...(taken ? [taken] : [])].sort();
    const version = `${this.reads} ${removed.join()}`;
    for (const ask of this.sketch.asks(version, ahead)) {
      if (ahead && this.hasToCheck) return;
      const answers = await this.bridge.call<(boolean[] | boolean[][])[]>(this.id, 'openings', { asks: [ask], removed }).catch(() => null);
      if (answers) this.sketch.answer(version, [ask], answers);
    }
  }
}
