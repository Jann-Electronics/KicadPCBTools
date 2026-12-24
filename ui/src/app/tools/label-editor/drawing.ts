import { Connector, PadDrawing } from './connector';
import { Around, Box, Item, Pose } from './design';

export type Side = 'front' | 'back';

export interface Stroke {
  d: string;
  width: number;
  filled: boolean;
}

export interface Part extends Connector {
  id: string;
  value: string;
  back: boolean;
  pads: PadDrawing[];
  silk: Record<Side, Stroke[]>;
  /** The design, if it is a label made with this tool. */
  label: (Pose & { items: Item[]; anchor: [number, number]; cut: Around }) | null;
}

/** Something a label can be cut around, already seen from its side. */
export interface Opening {
  d: string;
  box: Box;
}

/** The board being drawn on, in KiCad coordinates. */
export interface Drawing {
  parts: Part[];
  loose: Record<Side, Stroke[]>;
  exposed: Record<Side, Opening[]>;
  /** That of the components, with its letters. */
  componentSilk: Record<Side, Opening[]>;
  looseSilk: Record<Side, Opening[]>;
  /** That of the drawings made with this tool, without the holes of their letters. */
  labelSilk: Record<Side, (Opening & { id: string })[]>;
  /** The ids of each two drawings that print one over the other. */
  overlaps: [string, string][];
  outline: string;
  /** Inside the edges, or '' if they do not close. */
  area: string;
  bounds: [number, number, number, number] | null;
}
