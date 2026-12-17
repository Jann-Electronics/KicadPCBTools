import { Connector, PadDrawing } from './connector';
import { Item, Pose } from './design';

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
  label: (Pose & { items: Item[]; anchor: [number, number] }) | null;
}

/** The board being drawn on, in KiCad coordinates. */
export interface Drawing {
  parts: Part[];
  loose: Record<Side, Stroke[]>;
  outline: string;
  bounds: [number, number, number, number] | null;
}
