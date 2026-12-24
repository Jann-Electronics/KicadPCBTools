import { Point } from '../../core/geometry';
import { Box, Corner, Item, rect, rotate, round, SQUARE, text } from './design';

export interface PadDrawing {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
  angle: number;
  front: boolean;
  back: boolean;
  number: string;
  net: string;
}

export interface Connector {
  reference: string;
  pads: PadDrawing[];
  silkBounds: Box | null;
}

/** A row of pins, in the direction the label is read. */
export interface Row {
  vertical: boolean;
  /** Middle point of the row: the 0 of the design. */
  centre: Point;
  pins: { offset: number; name: string }[];
  /** How far the connector reaches from the row to each side: down or right, and up or left. */
  after: number;
  before: number;
}

export type Side = 'after' | 'before';

const SAME_LINE_MM = 0.1;
const GAP = 0.5;
const SEPARATOR = 0.3;
const CUT: Corner = { shape: 'cut', size: 0.8, angle: 45 };

/** The row with the most pins, seen from the side being edited, or null if there is none. */
export function rowOf(connector: Connector, back: boolean, side: Side): Row | null {
  const pads = connector.pads
    .filter((pad) => pad.number && (back ? pad.back : pad.front))
    .map((pad) => ({ ...pad, x: back ? -pad.x : pad.x }));
  if (!pads.length) return null;

  const rows = [false, true].flatMap((vertical) => {
    const lines = new Map<number, PadDrawing[]>();
    for (const pad of pads) {
      const across = vertical ? pad.x : pad.y;
      const key = [...lines.keys()].find((k) => Math.abs(k - across) < SAME_LINE_MM) ?? across;
      // A pin can have several pads in the same place.
      const line = lines.get(key) ?? [];
      if (!line.some((p) => p.number === pad.number)) line.push(pad);
      lines.set(key, line);
    }
    return [...lines].map(([across, line]) => ({ vertical, across, line }));
  });
  const outward = side === 'after' ? 1 : -1;
  // With two equal rows, the one on the side of the label.
  rows.sort((a, b) => b.line.length - a.line.length || Number(a.vertical) - Number(b.vertical) || (b.across - a.across) * outward);
  const { vertical, across, line } = rows[0];

  // Vertical rows are read from bottom to top.
  const along = (pad: PadDrawing) => (vertical ? -pad.y : pad.x);
  line.sort((a, b) => along(a) - along(b));
  const middle = (along(line[0]) + along(line.at(-1)!)) / 2;
  const names = pinNames(line);
  const edges = pads.flatMap((pad) => {
    const reach = padReach(pad, vertical);
    const at = vertical ? pad.x : pad.y;
    return [at - reach, at + reach];
  });
  if (connector.silkBounds) {
    const [x0, y0, x1, y1] = connector.silkBounds;
    edges.push(...(vertical ? (back ? [-x1, -x0] : [x0, x1]) : [y0, y1]));
  }
  return {
    vertical,
    centre: vertical ? [round(across), round(-middle)] : [round(middle), round(across)],
    pins: line.map((pad, i) => ({ offset: round(along(pad) - middle), name: names[i] })),
    after: round(Math.max(...edges) - across),
    before: round(across - Math.min(...edges)),
  };
}

function padReach(pad: PadDrawing, horizontally: boolean): number {
  const angle = (pad.angle * Math.PI) / 180;
  const [a, b] = horizontally ? [Math.cos(angle), Math.sin(angle)] : [Math.sin(angle), Math.cos(angle)];
  return (Math.abs(pad.width * a) + Math.abs(pad.height * b)) / 2;
}

/** Short net name of each pin, without what all of them repeat; without a net, the pin number. */
export function pinNames(pads: readonly { number: string; net: string }[]): string[] {
  const names = pads.map(({ number, net }) => {
    if (!net || /^(unconnected-|Net-)\(/.test(net)) return number;
    return shortName(net);
  });
  const prefix = commonPrefix(names);
  return names.map((name) => name.slice(prefix.length));
}

/** The start all names share, up to an underscore: 'CAN_' in CAN_H and CAN_L. */
export function commonPrefix(names: readonly string[]): string {
  if (names.length < 2) return '';
  const start = names[0].slice(0, names[0].lastIndexOf('_') + 1);
  return start && names.every((name) => name.startsWith(start) && name.length > start.length) ? start : '';
}

export function titleOf(connector: Connector, row: Row): string {
  const nets = connector.pads
    .filter((pad) => row.pins.length > 1 && pad.net)
    .map((pad) => shortName(pad.net));
  return commonPrefix(nets).replace(/_$/, '') || connector.reference;
}

/** Size of the pin texts so they fit between one pin and the next. */
export function pinTextSize(row: Row): number {
  return Math.max(0.8, Math.min(1.8, round(Math.floor(pitchOf(row) * 6) / 10)));
}

function pitchOf(row: Row): number {
  const gaps = row.pins.slice(1).map((pin, i) => pin.offset - row.pins[i].offset);
  return gaps.length ? Math.min(...gaps) : 5;
}

interface Lettering {
  font: string;
  title: string;
  /** Width of the longest name and height of the capitals, for the pins and the title. */
  widest: number;
  cap: number;
  titleCap: number;
}

/** Starting label of a connector. The 0 is the center of the pin row. */
export function labelFor(row: Row, side: Side, { font, title, widest, cap, titleCap }: Lettering): Item[] {
  const outward = side === 'after' ? 1 : -1;
  const pitch = pitchOf(row);
  const upright = widest > pitch - 0.8;
  // A vertical row is turned by 90 at the end: from the other way, its names end up level.
  const angle = !upright ? 0 : row.vertical ? 270 : 90;
  const height = Math.ceil(((upright ? widest : cap) + (upright ? 1.2 : 1.8)) * 2) / 2;
  const first = row.pins[0].offset;
  const last = row.pins.at(-1)!.offset;
  const start = row[side] + GAP;
  const middle = round(outward * (start + height / 2));
  const near = outward > 0 ? [CUT, CUT, SQUARE, SQUARE] : [SQUARE, SQUARE, CUT, CUT];

  // With the pins very close, there is no room for a separator between one name and the next.
  const separated = (upright ? cap : widest) + SEPARATOR + 0.2 <= pitch;
  const items: Item[] = [
    rect({ x: round((first + last) / 2), y: middle, width: round(last - first + pitch), height, corners: near }),
    ...(separated ? row.pins.slice(1) : []).map((pin, i) =>
      rect({ x: round((pin.offset + row.pins[i].offset) / 2), y: middle, width: SEPARATOR, height: height - 0.7, fill: 'cut' }),
    ),
    ...row.pins.map((pin) =>
      text({ x: pin.offset, y: middle, text: pin.name, font, size: pinTextSize(row), angle, look: 'cut' }),
    ),
  ];
  if (title) {
    const away = start + height + GAP + titleCap / 2 + 0.25;
    items.push(text({ x: round((first + last) / 2), y: round(outward * away), text: title, font }));
  }
  return row.vertical ? items.map((item) => rotate(item, 90)) : items;
}

/** '/Connectors/I2C.SDA' is SDA. KiCad writes {slash} when the slash is part of the name. */
function shortName(net: string): string {
  return net.split('/').at(-1)!.split('.').at(-1)!.replaceAll('{slash}', '/');
}
