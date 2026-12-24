import { distance, distanceToPath, Point } from '../../core/geometry';
import { gripOf, moved } from './drag';
import { obstaclesOf } from './grip';
import { distanceBetween, sharpest } from './lines';
import { apartOf, besideOf, exitAt, exitMoved, exitsMoved, heldWith, isFacing, movedAlone, singleAt, togetherAt } from './separate';

const PITCH = 0.5;
type Paths = [Point[], Point[]];
/** From pads 1.75 mm apart to holes 5 mm apart, 4 mm below. */
const APART: Paths = [[[0, 0], [0.25, 0.25], [0.25, 4]], [[1.75, 0], [5.25, 3.5], [5.25, 4]]];
const BENT: Paths = [[[0, 0], [0, 1], [1, 2], [4, 2], [5, 3], [5, 6]], [[3.5, 0], [3.5, 0.5], [6.5, 3.5], [6.5, 6]]];

/** Every place of a drag, a hundredth of a mm from each other. */
function drag(paths: Paths, from: Point, to: Point) {
  const single = singleAt(paths, PITCH, from);
  const steps = Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / 0.01);
  return Array.from({ length: steps }, (_, i) => movedAlone(single, from, [from[0] + ((to[0] - from[0]) * (i + 1)) / steps, from[1] + ((to[1] - from[1]) * (i + 1)) / steps], 0)!);
}

function check(found: readonly Point[][], before: Paths) {
  found.forEach((path, net) => {
    expect([path[0], path.at(-1)]).toEqual([before[net][0], before[net].at(-1)]);
    path.slice(1).forEach(([x, y], i) => {
      const turn = (Math.atan2(y - path[i][1], x - path[i][0]) * 4) / Math.PI;
      expect(Math.abs(turn - Math.round(turn))).toBeLessThan(1e-3);
    });
  });
  expect(distanceBetween(found[0], found[1])).toBeGreaterThan(PITCH - 1e-3);
}

describe('separate', () => {
  it('moves only the track that is held, with the pointer', () => {
    for (const [from, to] of [[[2.5, 2], [2.5, 1.2]], [[2.5, 2], [2.5, 2.6]], [[0.5, 1.5], [0.8, 1.2]]] as [Point, Point][]) {
      const steps = drag(BENT, from, to);
      steps.forEach(({ paths, held }) => {
        check(paths, BENT);
        expect(paths[1]).toBe(BENT[1]);
        expect(held[1]).toEqual([]);
      });
      expect(distanceToPath(to, steps.at(-1)!.paths[0])).toBeLessThan(1e-6);
      // The pieces that are not beside the one that is held do not change either.
      expect(steps.at(-1)!.paths[0].at(-2)).toEqual([5, expect.closeTo(3, 0)]);
      steps.slice(1).forEach(({ far }, i) => expect(Math.abs(far - steps[i].far)).toBeLessThan(0.0101));
    }
  });

  it('stops beside the other track, without shaking', () => {
    const steps = drag(APART, [0.25, 2], [6, 2]);
    steps.forEach(({ paths }) => check(paths, APART));
    const [last, before] = [steps.at(-1)!, steps.at(-100)!];
    expect(last.far).toBeCloseTo(before.far, 1);
    expect(Math.abs(last.far)).toBeGreaterThan(0.5);
  });

  it('puts each track on its own, on the side where nothing is in the way', () => {
    const pair: Paths = [[[0, 0], [1.75, 1.75], [2.15, 1.75], [2.5, 2.1], [2.5, 3.5], [2, 4], [0.25, 4]], [[1.75, 0], [3, 1.25], [3, 3.5], [3.5, 4], [5.25, 4]]];
    const straight = apartOf(pair, PITCH, [])!.paths;
    check(straight, pair);
    straight.forEach((path) => expect(path.length).toBeLessThanOrEqual(3));
    const pad = { points: [[-0.3, 1.8], [0, 1.8], [0, 2.2], [-0.3, 2.2], [-0.3, 1.8]] as Point[], keep: 0.1 };
    const around = apartOf(pair, PITCH, obstaclesOf({ paths: pair }, [pad], 0.1))!.paths;
    expect(distanceBetween(around[0], pad.points)).toBeGreaterThan(0.2 - 1e-6);
    expect(apartOf([[[0, 0], [4, 4]], [[4, 0], [0, 4]]], PITCH, [])).toBeNull();
  });

  it('puts them together with the held piece where it is', () => {
    const down = togetherAt(singleAt(APART, PITCH, [0.25, 2]), [])!;
    check(down.paths, APART);
    expect(down.paths[0].filter(([x]) => Math.abs(x - 0.25) < 1e-6).length).toBeGreaterThan(1);
    expect(gripOf(down.paths, PITCH, [0.25, 2], false)).not.toBeNull();
  });
});

describe('a way out beside a track in line with its pad', () => {
  /** N goes straight to its last pad, or almost, and P comes from a side. */
  const endingAt = (x: number): Paths => [
    [[-0.7, 0], [-0.45, 0], [-0.25, 0.2], ...(x > -0.25 ? [[-0.25, 2.3], [x, 2.55 + x]] as Point[] : []), [x, 3]],
    [[0.7, 0], [0.45, 0], [0.25, 0.2], [0.25, 2], [1.25, 3]],
  ];

  it('moves on its own, and the pair stays in its line', () => {
    const paths = endingAt(-0.25);
    const exit = exitAt(paths, PITCH, [0.7, 2.45], false)!;
    expect(isFacing(exit)).toBe(true);
    const found = exitsMoved(exit, [0.7, 2.45], [0.8, 2.35], 0)!;
    check(found.paths, paths);
    expect(found.paths[0]).toEqual(paths[0]);
    expect(found.paths[1].length).toBe(paths[1].length + 1);
  });

  it('leaves a tiny step where it is, unless it is the one that is held', () => {
    const paths = endingAt(-0.15);
    const held = (at: Point, to: Point) => exitsMoved(exitAt(paths, PITCH, at, false)!, at, to, 0)!;
    const found = held([0.7, 2.45], [0.8, 2.35]);
    check(found.paths, paths);
    expect(found.paths[0]).toEqual(paths[0]);
    expect(held([-0.2, 2.35], [-0.15, 2.3]).paths[0]).not.toEqual(paths[0]);
  });
});

/** The pair of a transceiver that jumped while it was dragged: it separated and came back, and lost its corners. */
describe('a pair that is dragged', () => {
  const pitch = 0.385;
  const pair: Paths = [
    [[0.24, 3.05], [1.7575, 3.05], [1.9575, 2.85], [1.9575, 2.33], [0, 0.3725], [0, 0]],
    [[4.05, 3.05], [2.5425, 3.05], [2.3425, 2.85], [2.3425, 2.170528], [0.935972, 0.764], [0.935972, 0.414028], [1.35, 0]],
  ];
  /** The farthest that a track is from where it was. */
  const jumpOf = (one: Point[], other: Point[]) => {
    const samples = (path: Point[]) => path.slice(1).flatMap((b, i) => Array.from({ length: 12 }, (_, k): Point => [path[i][0] + ((b[0] - path[i][0]) * k) / 11, path[i][1] + ((b[1] - path[i][1]) * k) / 11]));
    return Math.max(...samples(one).map((at) => distanceToPath(at, other)), ...samples(other).map((at) => distanceToPath(at, one)));
  };

  for (const [name, from] of [['the diagonal', [1.45, 1.6]], ['the short piece', [1.9575, 2.6]], ['the end', [0.936, 0.6]]] as [string, Point][]) {
    it(`moves ${name} with the pointer, always together`, () => {
      const grip = gripOf(pair, pitch, from, false)!;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7, -0.7], [-0.7, 0.7]]) {
        let last: Paths = pair;
        const jumps = Array.from({ length: 80 }, (_, i) => {
          const found = moved(grip, from, [from[0] + (dx * (i + 1)) / 100, from[1] + (dy * (i + 1)) / 100], 0);
          if (!found) return 0;
          expect(gripOf(found.paths, pitch, from, false)).not.toBeNull();
          const jump = Math.max(...found.paths.map((path, net) => jumpOf(path, last[net])));
          last = found.paths;
          return jump;
        });
        // Only where the way out of the pads has to be another one.
        expect(jumps.filter((jump) => jump > 0.03).length).toBeLessThanOrEqual(5);
      }
    });
  }

  /** How much of both tracks is not at the gap, in the half of the upper pads. */
  const apartOfTop = (paths: Paths) => paths.reduce((sum, path, net) => sum + path.slice(1).reduce((all, b, i) => {
    const [a, count] = [path[i], 200];
    const points = Array.from({ length: count }, (_, k): Point => [a[0] + ((b[0] - a[0]) * (k + 0.5)) / count, a[1] + ((b[1] - a[1]) * (k + 0.5)) / count]);
    return all + (points.filter((at) => at[1] < 1.5 && distanceToPath(at, paths[1 - net]) > pitch * 1.12).length * distance(a, b)) / count;
  }, 0), 0);

  it('goes apart only next to the pads, also after several drags', () => {
    // What was already open can stay, but it does not grow.
    const most = apartOfTop(pair) + 0.02;
    for (const from of [[0.936, 0.6], [1.45, 1.6], [2.3425, 2.5]] as Point[]) {
      for (const [dx, dy] of [[0.2, 0], [0.4, 0], [0.55, 0], [0.8, 0], [-0.3, 0], [0, 0.3]]) {
        expect(apartOfTop(moved(gripOf(pair, pitch, from, false)!, from, [from[0] + dx, from[1] + dy], 0.05)!.paths)).toBeLessThan(most);
      }
    }
    // Always from the track of P, as in the recording: to the right, to the left and back.
    let paths = pair;
    for (const [dx, dy] of [[0.4, 0], [-0.15, 0], [0.3, 0], [0.2, -0.2], [-0.3, 0.1]]) {
      const [a, b] = paths[1].slice(-3);
      const from: Point = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      ({ paths } = moved(gripOf(paths, pitch, from, false)!, from, [from[0] + dx, from[1] + dy], 0.05)!);
      expect(apartOfTop(paths)).toBeLessThan(most);
    }
  });

  /** As in the recording: both ways out come from their side, and before, N went almost straight and only P had a vertical piece. */
  const facing: Paths = [
    [[0.24, 3.05], [1.7575, 3.05], [1.9575, 2.85], [1.9575, 2.4425], [0.4825, 0.9675], [0.4825, 0.4825], [0, 0]],
    [[4.05, 3.05], [2.5425, 3.05], [2.3425, 2.85], [2.3425, 2.283028], [0.8675, 0.808028], [0.8675, 0.4825], [1.35, 0]],
  ];
  const oneSide: Paths = [
    [[0.24, 3.05], [1.7575, 3.05], [1.9575, 2.85], [1.9575, 2.33], [0, 0.3725], [0, 0]],
    [[4.05, 3.05], [2.5425, 3.05], [2.3425, 2.85], [2.3425, 2.170528], [1.085972, 0.914], [1.085972, 0.264028], [1.35, 0]],
  ];
  const isSame = (one: Point[], other: Point[]) => JSON.stringify(one) === JSON.stringify(other);

  it('slides both ways out of the pads at once, from any of them', () => {
    for (const from of [[0.25, 0.25], [1.1, 0.25], [3.2, 3.05], [2.44, 2.95], [0.9, 3.05]] as Point[]) {
      const exit = exitAt(facing, pitch, from, false)!;
      expect(isFacing(exit)).toBe(true);
      expect(heldWith(exit).every((line) => line.length === 2)).toBe(true);
      for (const dy of [1, -1]) {
        let last = facing;
        for (let i = 1; i <= 40; i++) {
          const { paths, far } = exitsMoved(exit, from, [from[0], from[1] + (dy * i) / 100], 0)!;
          if (Math.abs(far) > 0.005 && Math.abs(far) < 0.09) expect(paths.map((path, net) => isSame(path, facing[net]))).toEqual([false, false]);
          expect(distanceBetween(...paths)).toBeGreaterThan(pitch - 1e-4);
          paths.forEach((path, net) => expect(jumpOf(path, last[net])).toBeLessThan(0.05));
          last = paths;
        }
      }
    }
    // It stops before a thing in its way.
    const exit = exitAt(facing, pitch, [0.25, 0.25], false)!;
    const block = { points: [[0.1, 0.9], [0.2, 0.9]] as Point[], keep: 0.2 };
    const { paths, far } = exitsMoved(exit, [0.25, 0.25], [0.25, 0.65], 0, [block])!;
    expect(far).toBeLessThan(0.39);
    expect(distanceBetween(paths[0], block.points)).toBeGreaterThan(0.2 - 1e-6);
  });

  it('takes the other track along when only one has that piece', () => {
    for (const from of [[1.086, 0.6], [1.2, 0.15]] as Point[]) {
      const exit = exitAt(oneSide, pitch, from, false)!;
      expect([exit.net, isFacing(exit)]).toEqual([1, false]);
      const grip = besideOf(exit);
      for (let i = -40; i <= 40; i += 5) {
        const { paths, far } = moved(grip, from, [from[0] + i / 100, from[1]], 0)!;
        const x = 1.085972 + i / 100;
        expect(Math.abs(far)).toBeCloseTo(Math.abs(i) / 100, 4);
        // A vertical piece in each track, at the gap.
        [x - pitch, x].forEach((lane, net) => expect(paths[net].filter((at) => Math.abs(at[0] - lane) < 1e-4).length).toBe(2));
        expect(distanceBetween(...paths)).toBeGreaterThan(pitch - 1e-4);
      }
    }
    // Where the other one does not fit beside it, the closest piece of the pair moves.
    const grip = besideOf(exitAt(oneSide, pitch, [0, 0.2], false)!);
    const { paths } = moved(grip, [0, 0.2], [0.2, 0.2], 0)!;
    expect(paths.map((path, net) => isSame(path, oneSide[net]))).toEqual([false, false]);
  });

  it('moves only one way out of the pads when it is asked, and the rest stays at the gap', () => {
    for (const [from, net] of [[[0.25, 0.25], 0], [[1.1, 0.25], 1], [[3.2, 3.05], 1], [[2.44, 2.95], 1], [[0.9, 3.05], 0]] as [Point, number][]) {
      const exit = exitAt(facing, pitch, from, false)!;
      expect(exit.net).toBe(net);
      let farthest = 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        let last = facing[net];
        for (let i = 1; i <= 50; i++) {
          const { paths, far } = exitMoved(exit, from, [from[0] + (dx * i) / 100, from[1] + (dy * i) / 100], 0)!;
          farthest = Math.max(farthest, Math.abs(far));
          expect(paths[1 - net]).toEqual(facing[1 - net]);
          expect([paths[net][0], paths[net].at(-1)]).toEqual([facing[net][0], facing[net].at(-1)]);
          expect(distanceBetween(...paths)).toBeGreaterThan(pitch - 1e-4);
          // The long diagonal in the middle is still of both.
          for (const corner of net ? [facing[1][3], facing[1][4]] : [facing[0][3], facing[0][4]]) expect(distanceToPath(corner, paths[net])).toBeLessThan(1e-4);
          expect(sharpest(paths[net])).toBeGreaterThan(0.7);
          expect(jumpOf(paths[net], last)).toBeLessThan(0.2);
          last = paths[net];
        }
      }
      expect(farthest).toBeGreaterThan(0.15);
    }
    // Where the pair is closer, it is held whole.
    expect(exitAt(facing, pitch, [1.4, 1.6], false)).toBeNull();
  });
});
