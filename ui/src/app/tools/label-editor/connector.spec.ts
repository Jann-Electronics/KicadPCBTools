import { commonPrefix, Connector, labelFor, PadDrawing, pinNames, rowOf, titleOf } from './connector';
import { boundsOfAll, text, Text } from './design';

const pad = (number: string, x: number, y: number, net = ''): PadDrawing => ({
  x, y, width: 1, height: 2, radius: 0, angle: 0, front: true, back: true, number, net,
});
const CAN: Connector = {
  reference: 'J3',
  pads: [pad('1', 10, 5, '/CAN_H'), pad('2', 15, 5, '/CAN_L'), pad('', 0, 0)],
  silkBounds: [7, 1, 18, 9],
};

describe('rowOf', () => {
  it('reads pins from left to right and measures to the edge of the silkscreen', () => {
    expect(rowOf(CAN, false, 'after')).toEqual({
      vertical: false, centre: [12.5, 5], after: 4, before: 4,
      pins: [{ offset: -2.5, name: 'H' }, { offset: 2.5, name: 'L' }],
    });
  });

  it('reads the other way from the back', () => {
    const row = rowOf(CAN, true, 'after')!;
    expect(row.centre).toEqual([-12.5, 5]);
    expect(row.pins.map((p) => p.name)).toEqual(['L', 'H']);
  });

  it('reads a vertical row from the bottom up', () => {
    const row = rowOf({ ...CAN, pads: [pad('1', 3, 0), pad('2', 3, 5), pad('3', 3, 10)], silkBounds: null }, false, 'after')!;
    expect(row).toMatchObject({ vertical: true, centre: [3, 5], after: 0.5 });
    expect(row.pins).toEqual([{ offset: -5, name: '3' }, { offset: 0, name: '2' }, { offset: 5, name: '1' }]);
  });

  it('takes the row on the side of the label when there are two', () => {
    const pads = [pad('1', 0, 0), pad('2', 2, 0), pad('3', 0, 4), pad('4', 2, 4)];
    expect(rowOf({ ...CAN, pads }, false, 'after')!.centre).toEqual([1, 4]);
    expect(rowOf({ ...CAN, pads }, false, 'before')!.centre).toEqual([1, 0]);
  });

  it('has nothing to start from without numbered pads on that side', () => {
    expect(rowOf({ ...CAN, pads: [pad('', 0, 0)] }, false, 'after')).toBeNull();
    expect(rowOf({ ...CAN, pads: [{ ...pad('1', 0, 0), front: false }] }, false, 'after')).toBeNull();
  });
});

describe('names', () => {
  it('uses the end of the net, or the number without a net', () => {
    const pads = [['1', '/power/VIN'], ['2', 'unconnected-(J1-Pad2)'], ['3', 'Net-(R1-Pad1)'], ['4', '']];
    expect(pinNames(pads.map(([number, net]) => ({ number, net })))).toEqual(['VIN', '2', '3', '4']);
  });

  it('drops only what every name repeats', () => {
    expect(commonPrefix(['RS485_A', 'RS485_B'])).toBe('RS485_');
    expect(commonPrefix(['CAN_H', 'GND'])).toBe('');
    expect(commonPrefix(['CAN_H'])).toBe('');
    expect(titleOf(CAN, rowOf(CAN, false, 'after')!)).toBe('CAN');
  });
});

describe('labelFor', () => {
  const lettering = { font: 'F', title: 'CAN', widest: 1.2, cap: 1.2, titleCap: 1.2 };
  const metricOf = () => ({ path: '', bounds: [-1, -0.6, 1, 0.6] as const, cap: 1.2 });
  const texts = (items: readonly { kind: string }[]) => items.filter((i): i is Text => i.kind === 'text');

  it('puts one cell per pin outside the connector', () => {
    const items = labelFor(rowOf(CAN, false, 'after')!, 'after', lettering);
    expect(items[0]).toMatchObject({ kind: 'rect', x: 0, width: 10 });
    expect(texts(items).map((t) => [t.text, t.x])).toEqual([['H', -2.5], ['L', 2.5], ['CAN', 0]]);
    expect(boundsOfAll(items, metricOf)![1]).toBeCloseTo(4.5);
  });

  it('mirrors the order of its parts above the connector', () => {
    const items = labelFor(rowOf(CAN, false, 'before')!, 'before', lettering);
    expect(boundsOfAll(items, metricOf)![3]).toBeCloseTo(-4.5);
  });

  it('turns names that do not fit between pins', () => {
    const items = labelFor(rowOf(CAN, false, 'after')!, 'after', { ...lettering, widest: 6 });
    expect(texts(items).map((t) => t.angle)).toEqual([90, 90, 0]);
  });

  it('keeps level the names that do not fit between the pins of a vertical row', () => {
    const vertical = { ...CAN, pads: [pad('1', 0, 0), pad('2', 0, 5)], silkBounds: null };
    for (const back of [false, true]) {
      for (const side of ['after', 'before'] as const) {
        const items = labelFor(rowOf(vertical, back, side)!, side, { ...lettering, widest: 6 });
        expect(texts(items).map((t) => t.angle)).toEqual([0, 0, 90]);
      }
    }
  });

  it('leaves out the separators when the pins are too close', () => {
    const pads = [pad('1', 0, 0), pad('2', 1, 0)];
    const items = labelFor(rowOf({ ...CAN, pads, silkBounds: null }, false, 'after')!, 'after', { ...lettering, cap: 0.6 });
    expect(items.filter((i) => i.kind === 'rect' && i.fill === 'cut')).toEqual([]);
  });

  it('follows a vertical row', () => {
    const row = rowOf({ ...CAN, pads: [pad('1', 0, 0), pad('2', 0, 5)], silkBounds: null }, false, 'after')!;
    const items = labelFor(row, 'after', lettering);
    expect(boundsOfAll(items.slice(0, 1), metricOf)![0]).toBeCloseTo(1);
    expect(texts(items).slice(0, 2).map((t) => [t.text, t.y])).toEqual([['2', 2.5], ['1', -2.5]]);
    expect(text({}).angle).toBe(0);
  });
});
