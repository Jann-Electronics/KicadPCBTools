import { Point } from '../../core/geometry';
import { Component } from './anchor';
import { Contents, Side } from './turn';

export interface View {
  name: string;
  angle: number;
}

export interface Pad {
  id: string;
  number: string;
  /** Id of its component. */
  component: string;
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
  angle: number;
  front: boolean;
}

export interface Track {
  side: 'front' | 'back' | 'inner';
  width: number;
  d: string;
}

export interface State {
  folder: string;
  /** Counterclockwise degrees from home. */
  angle: number;
  /** More than half of the components agree on the angle. */
  isClear: boolean;
  hasComponents: boolean;
  /** Turning around this point, the board goes back exactly to home. null if the board is empty. */
  homePivot: Point | null;
  middle: Point | null;
  grid: Point;
  drill: Point;
  components: Component[];
  views: View[];
  contents: Contents;
  sides: Side[];
  outline: string;
  /** Circle that holds the board at any turn. */
  center: Point;
  radius: number;
  tracks: Track[];
  pads: Pad[];
}

export const EMPTY: State = {
  folder: '',
  angle: 0,
  isClear: true,
  hasComponents: false,
  homePivot: null,
  middle: null,
  grid: [0, 0],
  drill: [0, 0],
  components: [],
  views: [],
  contents: {
    tuningPatterns: 0,
    tiltedTextBoxes: 0,
    tables: 0,
    barcodes: 0,
    points: 0,
    images: 0,
    textBoxes: 0,
    hatches: 0,
    footprintExtras: 0,
    zones: 0,
    exclusions: 0,
  },
  sides: [],
  outline: '',
  center: [0, 0],
  radius: 10,
  tracks: [],
  pads: [],
};
