import { Point } from '../../core/geometry';

/** A straight side of the edge, in mm. `out` is the direction it faces, in counterclockwise degrees. */
export interface Side {
  from: Point;
  to: Point;
  length: number;
  out: number;
}

export type Facing = 'top' | 'right' | 'bottom' | 'left';

const FACING: Record<Facing, number> = { right: 0, top: 90, left: 180, bottom: -90 };
// Less than this is not noticeable in KiCad; it is the same limit as in Python.
const SAME_ANGLE = 0.005;
const TIDY = 0.002;

/** The same angle in (-180, 180]. */
export function normalize(degrees: number): number {
  const turned = degrees % 360;
  if (turned > 180) return turned - 360;
  return turned <= -180 ? turned + 360 : turned + 0;
}

export function sameAngle(a: number, b: number): boolean {
  return Math.abs(normalize(a - b)) < SAME_ANGLE;
}

/** The edge roundings leave a 60 degree side at 60.0001. */
export function tidy(degrees: number): number {
  const round = Math.round(degrees * 10) / 10;
  return normalize(Math.abs(degrees - round) < TIDY ? round : Math.round(degrees * 1e4) / 1e4);
}

/** Board angle that leaves the side facing `facing`, if it is now at `angle`. */
export function angleFor(side: Side, facing: Facing, angle: number): number {
  return tidy(angle + FACING[facing] - side.out);
}

/** Up or down, whichever needs the smaller turn. */
export function nearestLevel(side: Side): Facing {
  const turnTo = (facing: Facing) => Math.abs(normalize(FACING[facing] - side.out));
  return turnTo('top') <= turnTo('bottom') + SAME_ANGLE ? 'top' : 'bottom';
}

/** How many things on the board the KiCad API does not turn, or does not turn well. */
export interface Contents {
  tuningPatterns: number;
  tables: number;
  barcodes: number;
  images: number;
  textBoxes: number;
  footprintExtras: number;
  /** Locked zones or zones with smoothed hatch. */
  zones: number;
}

export function notesFor(contents: Contents): string[] {
  const { tables, barcodes, images, textBoxes, footprintExtras, zones } = contents;
  const fixed = tables + barcodes;
  return [
    zones ? `${count(zones, 'zone')} will lose the lock or the hatch smoothing.` : '',
    footprintExtras
      ? `${count(footprintExtras, 'group or dimension', 'groups or dimensions')} inside components will be lost.`
      : '',
    textBoxes
      ? `${count(textBoxes, 'text box', 'text boxes')} will move but stay straight, unless the turn is 90° or 180°.`
      : '',
    images ? `${count(images, 'reference image')} will move but not turn.` : '',
    fixed ? `${count(fixed, 'table or barcode', 'tables or barcodes')} will stay in place.` : '',
  ].filter(Boolean);
}

function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
