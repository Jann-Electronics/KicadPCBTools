import { distance, distanceToPath, Point } from '../../core/geometry';
import { gripOf, moved } from './drag';
import { cutAt, cutsOn, heldBy, obstaclesOf, Moved } from './grip';
import { distanceBetween, lengthOf, parallel } from './lines';

const GAP = 0.4;
const T = (GAP / 2) * Math.tan(Math.PI / 8);
/** Right, up at 45 degrees and right again, opening to pads at both ends. */
const STEP: [Point[], Point[]] = [
  [[0, -1], [0.8, -0.2], [5 + T, -0.2], [8 + T, 2.8], [13.2, 2.8], [14, 2]],
  [[0, 1], [0.8, 0.2], [5 - T, 0.2], [8 - T, 3.2], [13.2, 3.2], [14, 4]],
];
// The same pair after four more drags: the diagonal piece at the start is short.
const short: [Point[], Point[]] = [
  [[168.94, 122], [169.4575, 122], [169.8575, 121.6], [169.8575, 121.437272], [170.160013, 121.134759], [170.160013, 119.882249], [169.813882, 119.536118], [169.236118, 119.536118], [168.7, 119]],
  [[172.75, 122], [170.6425, 122], [170.2425, 121.6], [170.2425, 121.596744], [170.545013, 121.294231], [170.545013, 119.722777], [170.086118, 119.263882], [170.086118, 119.036118], [170.05, 119]],
];
const move = (paths: [Point[], Point[]], from: Point, to: Point, isLoose = false, reach = 0) => moved(gripOf(paths, GAP, from, isLoose)!, from, to, reach)!;

function check(paths: [Point[], Point[]], before = STEP, gap = GAP) {
  paths.forEach((path, net) => {
    expect([path[0], path.at(-1)]).toEqual([before[net][0], before[net].at(-1)]);
    path.slice(1).forEach((point, i) => {
      const angle = (Math.atan2(point[1] - path[i][1], point[0] - path[i][0]) * 4) / Math.PI;
      expect(Math.abs(angle - Math.round(angle))).toBeLessThan(1e-3);
    });
  });
  // Never closer than the pair.
  const [n, p] = paths;
  const samples = n.slice(1).flatMap((b, i) => Array.from({ length: 21 }, (_, k): Point => [n[i][0] + ((b[0] - n[i][0]) * k) / 20, n[i][1] + ((b[1] - n[i][1]) * k) / 20]));
  expect(Math.min(...samples.map((at) => distanceToPath(at, p)))).toBeGreaterThan(gap - 1e-4);
}

describe('drag', () => {
  it('moves both tracks from any of them, and the pieces beside follow', () => {
    for (const from of [[6.5, 1.3], [6.5 - 2 * T, 1.7]] as Point[]) {
      const { paths, corners } = move(STEP, from, [from[0] + 1, from[1]]);
      check(paths);
      expect(corners).toEqual([[6, 0], [9, 3]]);
    }
  });

  it('keeps the angle and the gap wherever it goes', () => {
    for (const from of [[3, 0.2], [6.5, 1.3], [11, 2.8]] as Point[]) {
      const grip = gripOf(STEP, GAP, from, false)!;
      for (let x = -4; x <= 4; x++) for (let y = -4; y <= 4; y += 0.5) {
        const found = moved(grip, from, [from[0] + x, from[1] + y], 0);
        if (found) check(found.paths);
      }
    }
  });

  it('joins what goes out of the pads at 45 degrees', () => {
    const { paths, corners } = move(STEP, [3, 0.2], [3, -1.3]);
    check(paths);
    expect(corners.length).toBe(4);
    expect(corners[1][1]).toBeCloseTo(-1.5);
  });

  it('turns right out of the pads, or after the ones beside them', () => {
    const straight: [Point[], Point[]] = [[[0, -0.2], [10, -0.2]], [[0, 0.2], [10, 0.2]]];
    const { paths, corners } = move(straight, [5, 0.2], [5, 2.2]);
    check(paths, straight);
    expect(corners[0][0]).toBeLessThan(2.2);
    const grip = gripOf(straight, GAP, [5, 0.2], false)!;
    const area: Point[] = [[-0.5, 0.6], [0.5, 0.6], [0.5, 1], [-0.5, 1], [-0.5, 0.6]];
    const around = moved({ ...grip, obstacles: obstaclesOf(grip, [{ points: area, keep: 0 }], 0.25) }, [5, 0.2], [5, 2.2], 0)!;
    check(around.paths, straight);
    expect(distanceBetween(around.paths[1], area)).toBeGreaterThan(0.25 - 1e-6);
  });

  it('goes past the piece beside it, and takes away the corner in line', () => {
    check(move(STEP, [11, 2.8], [11, -1.2]).paths);
    expect(move(STEP, [11, 2.8], [11, -1.2]).corners[1][1]).toBeCloseTo(-1);
    const loose = STEP.map((path) => path.slice(0, 5)) as [Point[], Point[]];
    expect(move(loose, [11, 2.8], [11, -0.1], true, 0.2).corners).toEqual([[13.2, 0]]);
  });

  it('joins the small steps that were left before', () => {
    // Down at 45 degrees with three small steps, as several drags would leave it.
    const middle: Point[] = [[0, 0], [3, 0], [4, 1], [4.1, 1], [5, 1.9], [5.1, 1.9], [6, 2.8], [6.1, 2.8], [6.7, 3.4], [12, 3.4]];
    const stairs = [1, -1].map((net) => parallel(middle, net * 0.2)) as [Point[], Point[]];
    const { paths, corners } = move(stairs, [10, 3.4], [10, 3.7]);
    check(paths, stairs.map((path) => path.map(([x, y]): Point => [Math.round(x * 1e6) / 1e6, Math.round(y * 1e6) / 1e6])) as [Point[], Point[]]);
    expect(corners.length).toBeLessThan(7);
    // A long way around is there on purpose.
    const around: Point[] = [[0, 0], [2, 0], [4, 2], [6, 2], [8, 0], [12, 0], [14, 2], [18, 2]];
    const kept = move([1, -1].map((net) => parallel(around, net * 0.2)) as [Point[], Point[]], [10, 0.2], [10, -0.4]);
    expect(kept.corners.slice(0, 2)).toEqual([[2, 0], [4, 2]]);
  });

  it('leaves one piece after going back in line, however many times it is moved', () => {
    let paths = STEP;
    for (const [from, to] of [[[3, 0.2], [3, 0.6]], [[6, 0.8], [6.3, 0.8]], [[11, 2.8], [11, 3.1]], [[6.5, 1.3], [6.1, 1.3]], [[3, 0.6], [3, 0.3]], [[11, 3.1], [11, 2.7]]] as [Point, Point][]) ({ paths } = moved(gripOf(paths, GAP, from, false)!, from, to, 0.1)!);
    check(paths);
    expect(paths[0].length).toBeLessThanOrEqual(STEP[0].length + 4);
  });

  // As it was drawn on a board: after a corner, N and P went farther apart in the flat pieces.
  const G = 0.385;
  const drawn: [Point[], Point[]] = [
    [[1.27, 0], [1.54, 0.27], [1.54, 1.13], [2.14, 1.73], [2.93, 1.73], [3.33, 2.13], [3.33, 2.6], [2.93, 3], [1.52, 3]],
    [[2.62, 0], [2.2, 0], [1.925, 0.275], [1.925, 1.13 - (G * Math.SQRT2 - G)], [2.14, 1.73 - G * Math.SQRT2], [2.93, 1.73 - G * Math.SQRT2], [3.715, 2.13 + G - G * Math.SQRT2], [3.715, 2.6], [4.115, 3], [5.3, 3]],
  ];

  it('holds what is under the pointer, also where the tracks were not even', () => {
    for (const at of [[1.925, 0.7], [2.5, 1.73], [2.5, 1.19], [3.3, 1.55], [3.715, 2.3], [3.1, 1.9]] as Point[]) {
      const grip = gripOf(drawn, G, at, false)!;
      expect(grip.middle.length).toBeGreaterThan(4);
      expect(Math.min(...[0, 1].map((net) => distanceToPath(at, heldBy(grip)[net])))).toBeLessThan(0.12);
    }
  });

  it('holds as one a pair with the tiny pieces of the search', () => {
    const real: [Point[], Point[]] = [
      [[168.94, 122], [169.4575, 122], [169.8575, 121.6], [169.8575, 120.970264], [170.363882, 120.463882], [170.363882, 120.443618], [170.4075, 120.4], [170.4075, 120.129736], [169.813882, 119.536118], [169.236118, 119.536118], [168.7, 119]],
      [[172.75, 122], [170.6425, 122], [170.2425, 121.6], [170.2425, 121.129736], [170.7925, 120.579736], [170.7925, 119.970264], [170.086118, 119.263882], [170.086118, 119.036118], [170.05, 119]],
    ];
    const corners = gripOf(real, G, [170.5, 120.8], false)!.middle;
    expect(corners.length).toBeLessThanOrEqual(6);
    let paths = real;
    for (const [from, by] of [[[170.5, 119.6], [0.15, -0.15]], [[170.4, 121], [-0.1, -0.1]], [[170.24, 121.3], [0.2, 0]], [[170.4, 121], [0.15, 0.15]], [[170.79, 120.2], [-0.2, 0]], [[170.4, 119.6], [-0.1, 0.1]]] as [Point, Point][]) {
      ({ paths } = moved(gripOf(paths, G, from, false)!, from, [from[0] + by[0], from[1] + by[1]], 0.07)!);
      check(paths, real, G);
      expect(Math.max(...paths.map((path) => path.length))).toBeLessThanOrEqual(12);
    }
  });

  it('leaves no step behind when a piece is moved and taken back', () => {
    let paths = drawn;
    for (const [from, by] of [[[1.925, 0.7], [0.21, 0]], [[3.3, 1.55], [-0.1, 0.1]], [[3.715, 2.3], [0.2, 0]], [[3.4, 1.65], [0.1, -0.1]], [[3.3, 1.6], [-0.15, 0.15]], [[2.1, 0.8], [-0.2, 0]]] as [Point, Point][]) {
      const found = moved(gripOf(paths, G, from, false)!, from, [from[0] + by[0], from[1] + by[1]], 0.07);
      if (found) ({ paths } = found);
    }
    check(paths, drawn, G);
    expect(paths[0].length).toBeLessThanOrEqual(drawn[0].length + 2);
  });

  it('takes a loose end along', () => {
    const half = STEP.map((path) => path.slice(0, 3)) as [Point[], Point[]];
    const { paths, corners } = move(half, [3, 0.2], [3, 1.2], true);
    expect(corners.at(-1)![1]).toBeCloseTo(1);
    expect(distance(paths[0].at(-1)!, paths[1].at(-1)!)).toBeCloseTo(GAP);
  });

  it('holds nothing where the tracks go on their own', () => {
    expect(gripOf([[[0, 0], [5, 0]], [[0, 3], [5, 3]]], GAP, [1, 0], false)).toBeNull();
  });

  it('does not go past the piece and back next to a pad', () => {
    const { paths } = moved(gripOf(short, 0.385, [170.545, 120.5], false)!, [170.545, 120.5], [170.345, 120.5], 0)!;
    check(paths, short, 0.385);
    paths.forEach((path, net) => expect(path.length).toBeLessThanOrEqual(short[net].length));
    expect(paths[0].some(([x]) => Math.abs(x - 169.960013) < 1e-5)).toBe(true);
  });

  it('takes the way out of the pads along, without a step', () => {
    for (const y of [0.24, 0.5, 0.8, -0.1, -0.5]) {
      const { paths } = move(STEP, [3, 0.2], [3, y]);
      check(paths);
      paths.forEach((path) => expect(path.length).toBeLessThanOrEqual(7));
    }
  });

  // Down from two pads in a row to two far ones, with a jog in the middle.
  const middle: Point[] = [[0.4625, 0.3], [0.4625, 1], [0.8625, 1.4], [1.4, 1.4], [2.15, 2.15], [2.15, 2.6]];
  const [left, right] = [-1, 1].map((side) => parallel(middle, (side * G) / 2)).sort(([a], [b]) => a[0] - b[0]);
  const row: [Point[], Point[]] = [
    [[0, 0], [0.27, 0.27], ...left.slice(1, -1), [1.9575, 2.6], [1.5575, 3], [0.24, 3]],
    [[1.35, 0], [0.95, 0], [0.655, 0.295], ...right.slice(1, -1), [2.3425, 2.6], [2.7425, 3], [4.05, 3]],
  ];

  it('goes together to a line that is far, and both tracks stay even', () => {
    const pads: [Point[], Point[]] = [[[0, 0], [0, 0.8], [0.2, 1], [10, 1]], [[0, 2], [0, 1.6], [0.2, 1.4], [10, 1.4]]];
    for (const y of [1.5, -2.5, 4]) {
      const { paths } = moved(gripOf(pads, GAP, [5, 1.4], false)!, [5, 1.4], [5, 1.4 + y], 0.08)!;
      check(paths, pads);
      expect(Math.abs(lengthOf(paths[0]) - lengthOf(paths[1]))).toBeLessThan(1);
    }
  });

  // Between two pads above and two far ones below, open in a wide triangle or closing at once.
  const wide: [Point[], Point[]] = [[[0.95, 0], [0.1925, 0.7575], [0.1925, 1.2925], [1.9, 3]], [[-0.95, 0], [-0.1925, 0.7575], [-0.1925, 1.2925], [-1.9, 3]]];
  const closed: [Point[], Point[]] = [[[0.95, 0], [0.1925, 0.7575], [0.1925, 2.65], [0.5425, 3], [1.9, 3]], [[-0.95, 0], [-0.1925, 0.7575], [-0.1925, 2.65], [-0.5425, 3], [-1.9, 3]]];

  it('moves the pair from a way out of the pads, which is never held on its own', () => {
    for (const at of [[1, 2.1], [-1, 2.1], [0.6, 0.35]] as Point[]) {
      const grip = gripOf(wide, G, at, false)!;
      expect(heldBy(grip).map((line) => line.map(([x]) => Math.abs(x)))).toEqual([[0.1925, 0.1925], [0.1925, 0.1925]]);
      const { paths } = moved(grip, at, [at[0] + 0.3, at[1]], 0)!;
      check(paths, wide, G);
      expect(paths[0].some(([x]) => Math.abs(x - 0.4925) < 1e-6) && paths[1].some(([x]) => Math.abs(x - 0.1075) < 1e-6)).toBe(true);
    }
  });

  it('keeps closing at the same place when the pair moves to a side', () => {
    for (const x of [-0.4, -0.2, 0.2, 0.4]) {
      const { paths } = moved(gripOf(closed, G, [0.1925, 1.8], false)!, [0.1925, 1.8], [0.1925 + x, 1.8], 0)!;
      check(paths, closed, G);
      paths.forEach((path) => expect(path.at(-3)![1]).toBeCloseTo(2.65));
    }
  });

  it('does not go back and forth between two ways out while the pointer hardly moves', () => {
    const video: [Point[], Point[]] = [[[-0.4, 0], [-0.08, 0], [0, -0.08], [0, -2.02]], [[0.97, 0], [0.665, 0], [0.385, -0.28], [0.385, -1.15], [1.255, -2.02]]];
    const formOf = (paths: readonly Point[][]) => JSON.stringify(paths.map((path) => path.slice(1).map(([x, y], i) => Math.round((Math.atan2(y - path[i][1], x - path[i][0]) * 4) / Math.PI))));
    const grip = gripOf(video, 0.385, [0, -1], false)!;
    for (let x = 0.05; x < 0.4; x += 0.02) {
      const forms = new Set<string>();
      let ways: Moved['ways'];
      for (let i = 0; i < 8; i++) {
        const found = moved(grip, [0, -1], [x + (i % 2) * 0.02, -1], 0, ways)!;
        ({ ways } = found);
        // The first one may still be another.
        if (i) forms.add(formOf(found.paths));
      }
      expect(forms.size, `at ${x}`).toBe(1);
    }
  });

  it('keeps a way out that the user arranged while it fits', () => {
    const own: [Point[], Point[]] = [[[0, 0], [0.45, 0], [0.6, -0.15], [0.6, -2.5]], [[1.35, 0], [1.185, 0], [0.985, -0.2], [0.985, -2.5]]];
    const grip = { ...gripOf(own, G, [0.985, -1], false)!, arranged: [true, false] as const };
    for (const x of [-0.3, -0.1, -0.02, 0.02, 0.1, 0.15]) {
      const { paths } = moved(grip, [0.985, -1], [0.985 + x, -1], 0)!;
      check(paths, own, G);
      expect(paths.map((path) => path[1][1]), `at ${x}`).toEqual([0, 0]);
      expect(paths.map((path) => path[2][1])).toEqual([expect.closeTo(-0.15), expect.closeTo(-0.2)]);
    }
    // Something in its way takes it from there.
    const area: Point[] = [[0.3, -0.1], [0.4, -0.1], [0.4, 0.1], [0.3, 0.1], [0.3, -0.1]];
    const around = moved({ ...grip, obstacles: [{ points: area, keep: 0.02, net: 1 }] }, [0.985, -1], [1.085, -1], 0)!;
    expect(around.paths[0][1]).not.toEqual([0.55, 0]);
  });

  it('closes the same way out a bit farther when it does not fit beside a pad', () => {
    // N goes in past the pad of P.
    const pair: [Point[], Point[]] = [[[1.52, -3.5], [1.52, -0.69], [0.83, 0], [0, 0]], [[1.905, -3.5], [1.905, -0.365], [2.27, 0]]];
    const boxAt = (x: number): Point[] => [[x - 0.71, -0.49], [x + 0.71, -0.49], [x + 0.71, 0.49], [x - 0.71, 0.49], [x - 0.71, -0.49]];
    const grip = gripOf(pair, G, [1.52, -2], false)!;
    const obstacles = obstaclesOf(grip, [0, 2.27].map((x) => ({ points: boxAt(x), keep: 0 })), 0.217);
    for (const x of [0.05, 0.1, 0.2, 0.3]) {
      const { paths } = moved({ ...grip, obstacles }, [1.52, -2], [1.52 + x, -2], 0)!;
      check(paths, pair, G);
      // Straight, at 45 degrees and straight into the pad, and P only at 45 degrees.
      expect(paths[0].slice(-2).map(([, y]) => y)).toEqual([0, 0]);
      expect(paths[0].at(-3)![1]).toBeGreaterThan(-1.2);
      expect(paths[1].at(-2)![1]).toBeGreaterThan(-0.4);
      expect(distanceBetween(paths[0], boxAt(2.27))).toBeGreaterThan(0.217 - 1e-6);
    }
  });

  it('follows the pointer until it is close to being in line, and keeps the small step', () => {
    const jog = [1, -1].map((net) => parallel([[0, 0], [2, 0], [2.5, 0.5], [5, 0.5], [6, 1.5], [8, 1.5]], (net * GAP) / 2)) as [Point[], Point[]];
    const at: Point = [1, -0.2];
    const grip = gripOf(jog, GAP, at, false)!;
    for (const y of [0.2, 0.3, 0.4]) expect(moved(grip, at, [1, y - 0.2], 0)!.far).toBeCloseTo(-y);
    expect(moved(grip, at, [1, 0.45 - 0.2], 0)!.far).toBeCloseTo(-0.5);
    const { paths } = moved(grip, at, [1, 0.4 - 0.2], 0)!;
    const next = moved(gripOf(paths, GAP, [7, 1.3], false)!, [7, 1.3], [7, 1.6], 0)!;
    expect(next.paths[0].some(([, y]) => Math.abs(y - paths[0][2][1]) < 1e-6)).toBe(true);
  });

  it('holds the piece that is pointed at, and marks the tracks as they are', () => {
    for (const at of [[0.655, 0.6], [0.27, 0.6], [1.1, 1.2], [1.9, 1.7], [2.3425, 2.4], [1.9575, 2.4]] as Point[]) {
      const held = heldBy(gripOf(row, G, at, false)!);
      expect(Math.min(...held.map((line) => distanceToPath(at, line)))).toBeLessThan(0.07);
      held.forEach((line, net) => line.forEach((point) => expect(distanceToPath(point, row[net])).toBeLessThan(1e-6)));
    }
  });

  it('moves one half of a piece that is cut, and the other stays', () => {
    const line: [Point[], Point[]] = [[[0, -0.2], [10, -0.2]], [[0, 0.2], [10, 0.2]]];
    const grip = gripOf(line, GAP, [7, 0.2], false, [[5, 0]])!;
    expect(heldBy(grip)).toEqual([[[5, -0.2], [10, -0.2]], [[5, 0.2], [10, 0.2]]]);
    const { paths, corners } = moved(grip, [7, 0.2], [7, -0.8], 0)!;
    check(paths, line);
    expect(corners.slice(0, 2)).toEqual([[5, 0], [6, -1]]);
    expect(cutsOn(paths, GAP, [[5, 0]])).toEqual([]);
    // Back in line it is as it was, with its cut.
    const back = moved(grip, [7, 0.2], [7, 0.3], 0)!;
    expect(back.paths).toEqual(line);
    expect(cutsOn(back.paths, GAP, [[5, 0]]).length).toBe(1);
  });

  it('moves a half as far as asked, in any piece and with a corner beside it', () => {
    const cases: [Point, Point][] = [[[3, 0], [4, 0.2]], [[3, 0], [2, 0.2]], [[4.4, 0], [4.8, 0]], [[6.5, 1.5], [7.4, 2.4]], [[6.5, 1.5], [5.6, 0.6]], [[10.5, 3], [12, 3]]];
    for (const [cut, from] of cases) {
      for (const far of [-2, -1.5, -1, -0.5, 0.5, 1, 1.5, 2]) {
        const grip = gripOf(STEP, GAP, from, false, [cut])!;
        const isDiagonal = cut[0] === 6.5;
        const found = moved(grip, from, isDiagonal ? [from[0] + far, from[1] - far] : [from[0], from[1] + far], 0)!;
        check(found.paths);
        expect(Math.abs(found.far)).toBeGreaterThan(0.45);
        if (far === -1.5) expect(Math.abs(found.far)).toBeCloseTo(isDiagonal ? 1.5 * Math.SQRT2 : 1.5, 1);
      }
    }
  });

  it('leaves no tiny piece in the step of a short half', () => {
    const line: [Point[], Point[]] = [[[0, -0.2], [3, -0.2]], [[0, 0.2], [3, 0.2]]];
    const { paths, corners } = moved(gripOf(line, GAP, [2.2, 0.2], false, [[1.5, 0]])!, [2.2, 0.2], [2.2, 0.8], 0)!;
    check(paths, line);
    corners.slice(1).forEach((corner, i) => expect(distance(corners[i], corner)).toBeGreaterThan(0.09));
    expect(corners.length).toBe(4);
    // Neither when the step has to start before the cut.
    const near: [Point[], Point[]] = [[[158.5, 122], [157.1925, 122], [156.7925, 121.6], [156.7925, 119.9575], [157.7, 119.05]], [[154.69, 122], [156.0075, 122], [156.4075, 121.6], [156.4075, 119.6575], [155.8, 119.05]]];
    for (const far of [0.3, 0.6, 0.7, -0.4, -0.5]) {
      const found = moved(gripOf(near, 0.385, [156.4075, 120.143], false, [[156.6, 120.62875]])!, [156.4, 120.143], [156.4 + far, 120.143], 0)!;
      check(found.paths, near, 0.385);
      expect(found.corners.length).toBe(3);
    }
  });

  it('says where a piece can be cut, or why not', () => {
    expect(cutAt(STEP, GAP, [3, 0.2], false, [])).toEqual([3, 0]);
    // Beside a corner, as close to it as it can.
    expect(cutAt(STEP, GAP, [4.95, 0], false, [])).toEqual([4.6, 0]);
    expect(cutAt(STEP, GAP, [0.3, -0.7], false, [])).toBe('Way out of the pads');
    expect(cutAt(STEP, GAP, [3.3, 0], false, [[3, 0], [3.6, 0]])).toBe('Too short');
    expect(cutAt([[[0, 0], [9, 0]], [[0, 5], [9, 5]]], GAP, [3, 0], false, [])).toBe('Not side by side');
  });

  it('adds no corners however its pieces are moved', () => {
    for (const from of [[0.655, 0.6], [1.1, 1.2], [1.9, 1.7], [2.3425, 2.4]] as Point[]) {
      for (let x = -0.6; x <= 0.6; x += 0.1) for (let y = -0.6; y <= 0.6; y += 0.2) {
        const found = moved(gripOf(row, G, from, false)!, from, [from[0] + x, from[1] + y], 0.08);
        if (!found) continue;
        check(found.paths, row, G);
        found.paths.forEach((path, net) => expect(path.length).toBeLessThanOrEqual(row[net].length + 1));
      }
    }
  });
});
