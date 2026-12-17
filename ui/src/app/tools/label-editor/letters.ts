import { signal } from '@angular/core';

import { Bridge } from '../../core/bridge';
import { Metric, MetricOf, scaleMetric, Text, Wording } from './design';

const ID = 'label-editor';

/** Letter outlines. KiCad provides them, so they are requested and remembered. */
export class Letters {
  private readonly known = signal<ReadonlyMap<string, Metric>>(new Map());
  /** Last one of each text: it is shown while the new one arrives. */
  private readonly latest = new Map<string, { wording: Wording; metric: Metric }>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly bridge: Bridge) {}

  readonly metricOf: MetricOf = (item) => {
    const metric = this.known().get(keyOf(item));
    if (metric) {
      this.latest.set(item.id, { wording: item, metric });
      return metric;
    }
    const latest = this.latest.get(item.id);
    if (!latest) return estimate(item);
    // Dragging a corner only changes the height: the letters follow the pointer while the KiCad ones arrive.
    return latest.wording.size === item.size ? latest.metric : scaleMetric(latest.metric, item.size / latest.wording.size);
  };

  load(texts: readonly Text[]): Promise<void> {
    const loading = this.queue.catch(() => undefined).then(() => this.fetch(texts));
    this.queue = loading;
    return loading;
  }

  private async fetch(texts: readonly Text[]): Promise<void> {
    const missing = new Map(texts.filter((t) => !this.known().has(keyOf(t))).map((t) => [keyOf(t), t]));
    if (!missing.size) return;
    const specs = [...missing.values()].map(({ text, font, size, bold }) => ({ text, font, size, bold }));
    const metrics = await this.bridge.call<Metric[]>(ID, 'measure', { texts: specs });
    this.known.update((known) => new Map([...known, ...[...missing.keys()].map((key, i) => [key, metrics[i]] as const)]));
  }
}

function keyOf({ text, font, size, bold }: Wording): string {
  return JSON.stringify([text, font, size, bold]);
}

function estimate({ text, size }: Wording): Metric {
  const width = text.length * size * 0.7;
  return { path: '', bounds: [-width / 2, -size / 2, width / 2, size / 2], cap: size };
}
