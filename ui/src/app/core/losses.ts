/** What KiCad loses when a component is written again. */
export type LossKind = 'group' | 'hatch' | 'dimension';

/** By component id. */
export type Losses = Record<string, { reference: string; kinds: LossKind[] }>;

const NAMES_SHOWN = 5;
const TEXTS: Record<LossKind, (names: string) => string> = {
  group: (names) => `The groups inside ${names} will be undone: KiCad does not keep them. Their items stay.`,
  hatch: (names) => `The hatched drawings of ${names} will lose their fill: KiCad does not keep it.`,
  dimension: (names) => `The dimensions inside ${names} will be deleted: KiCad does not keep them.`,
};

/** Up to five names, in order, and how many more there are. */
export function listNames(references: string[]): string {
  const names = references.map((name) => name || 'a component without reference').sort();
  const more = names.length - NAMES_SHOWN;
  return names.slice(0, NAMES_SHOWN).join(', ') + (more > 0 ? ` and ${more} more` : '');
}

/** One sentence for each kind of loss among the components that will change. */
export function lossWarnings(components: Iterable<string>, losses: Losses): string[] {
  const affected = [...new Set(components)].flatMap((id) => losses[id] ?? []);
  return (Object.keys(TEXTS) as LossKind[]).flatMap((kind) => {
    const names = affected.filter((loss) => loss.kinds.includes(kind)).map((loss) => loss.reference);
    return names.length ? TEXTS[kind](listNames(names)) : [];
  });
}
