/** Dimensions in mm and angle in degrees. */
export interface Pad {
  id: string;
  /** Id of its component. */
  component: string;
  /** '' if it cannot be rounded. */
  kind: 'smd' | 'through' | '';
  corners: 'square' | 'round' | '';
  /** Why it cannot be rounded. */
  obstacle: '' | 'round' | 'shape' | 'layers' | 'hole';
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
  angle: number;
  front: boolean;
  back: boolean;
}

/** The same options that tools/pad_rounding/manager.py receives. */
export interface Options {
  ratio: number;
  max_radius: number | null;
  smd: boolean;
  through: boolean;
  rounded: boolean;
}

/** Same as SAME_RATIO in manager.py. */
const SAME_RATIO = 1e-4;

export const OBSTACLES: Record<Exclude<Pad['obstacle'], ''>, string> = {
  round: 'Circles and ovals: they have no corners.',
  shape: 'Trapezoids, chamfered and custom shapes: KiCad gives them no corner size, or a different one per corner.',
  layers: 'A different shape on each layer: each layer would need its own corners.',
  hole: 'Holes without plating.',
};

export function isIncluded(pad: Pad, options: Options): boolean {
  if (!pad.kind || !options[pad.kind]) return false;
  return options.rounded || pad.corners === 'square';
}

/** Radius the pad will have, or null if it does not change. */
export function newRadius(pad: Pad, { ratio, max_radius }: Options): number | null {
  const shortest = Math.min(pad.width, pad.height);
  const wanted = max_radius === null || shortest <= 0 ? ratio : Math.min(ratio, max_radius / shortest);
  if (wanted < SAME_RATIO) return pad.corners === 'round' ? 0 : null;
  if (pad.corners === 'round' && Math.abs(pad.radius / shortest - wanted) < SAME_RATIO) return null;
  return wanted * shortest;
}

/** A smaller radius cuts less copper. */
export function gainsCopper(pad: Pad, radius: number): boolean {
  return radius < pad.radius;
}
