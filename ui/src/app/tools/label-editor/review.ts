import { Bridge } from '../../core/bridge';
import { Finding } from '../../core/warnings';
import { stepsOf } from './artwork';
import { follow, resolve, Text } from './design';
import { Part } from './drawing';
import { Letters } from './letters';

const ID = 'label-editor';

interface Placed {
  labels: { id: string; label: NonNullable<Part['label']> }[];
  /** The two ids, and a mark that changes with what they share. */
  overlaps: [string, string, string][];
}

/** The same warnings of the editor, without opening it. */
export async function review(bridge: Bridge): Promise<Finding[]> {
  const { labels, overlaps } = await bridge.call<Placed>(ID, 'placed');
  const letters = new Letters(bridge);
  const { metricOf } = letters;
  const cut = labels.filter(({ label }) => label.cut.pads || label.cut.silk || label.cut.loose || label.cut.edge);
  await letters.load(cut.flatMap(({ label }) => label.items.filter((item): item is Text => item.kind === 'text')));
  const drawings = cut.map(({ id, label }) => {
    const { items, origin } = follow(label.items, label.anchor, label);
    return { steps: stepsOf(resolve(items, metricOf), metricOf), origin, back: label.back, cut: label.cut, replace: id };
  });
  const old = drawings.length ? Object.entries(await bridge.call<Record<string, string>>(ID, 'placed_outdated', { drawings })) : [];
  const over = [...new Set(overlaps.flatMap(([a, b]) => [a, b]))];
  return [
    ...(old.length ? [{ key: `cut ${old.map((mark) => mark.join('=')).sort().join(' ')}`, text: old.length === 1 ? '1 drawing has an old cut: something moved since then.' : `${old.length} drawings have an old cut: something moved since then.` }] : []),
    ...(over.length ? [{ key: `overlap ${overlaps.map((pair) => pair.join('+')).join(' ')}`, text: `${over.length} drawings overlap.` }] : []),
  ];
}
