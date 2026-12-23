import { Point } from '../../core/geometry';
import { BoardPair, linkAt, PairRules, linksOf, nameOf, orderOf } from './pairs';

const place = (label: string, x: number) => ({ label, keys: [`n${x}`, `p${x}`] as [string, string], points: [[x, 0], [x, 2]] as [Point, Point], layers: [3], parts: [x, x] as [number, number], heading: null });
const PAIR: BoardPair = { nets: ['/CAN/CAN_N', '/CAN/CAN_P'], places: [place('J5', 0), place('D7/D8', 10), place('U13', 20)], missing: [[0, 1], [2, 1]], alone: [], rules: {} as PairRules };

describe('pairs', () => {
  it('names a pair without its sheet and what tells its nets apart', () => {
    expect(nameOf(['/CAN/CAN_N', '/CAN/CAN_P'])).toBe('CAN');
    expect(nameOf(['/A/RS485_1_N', '/A/RS485_1_P'])).toBe('RS485_1');
    expect(nameOf(['/MCU/USB.DN', '/MCU/USB.DP'])).toBe('USB.D');
    expect(nameOf(['ETH-', 'ETH+'])).toBe('ETH');
  });

  it('finds what is under the pointer, the pads before the lines', () => {
    const links = linksOf(PAIR);
    expect(links.map(({ label }) => label)).toEqual(['J5 to D7/D8', 'U13 to D7/D8']);
    expect(linkAt(links, [5, 1.2], 0.5)).toBe(links[0]);
    expect(linkAt(links, [20, 2.1], 0.5)).toBe(links[1]);
    expect(linkAt(links, [5, 4], 0.5)).toBeNull();
  });

  it('puts a new point in its order along the route', () => {
    const path: Point[] = [[0, 0], [10, 0], [10, 10]];
    expect(orderOf(path, [[3, 0], [10, 5]], [7, 0])).toBe(1);
    expect(orderOf(path, [[3, 0], [10, 5]], [1, 0])).toBe(0);
    expect(orderOf(path, [[3, 0], [10, 5]], [10, 9])).toBe(2);
  });
});
