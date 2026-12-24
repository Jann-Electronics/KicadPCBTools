import { Point } from '../../core/geometry';
import { BoardPair, Ends, PairRules } from './pairs';
import { BoardSection, Route, takenOf } from './sections';
import { layersOf, measuresOf, shapeOf, Trace } from './trace';

const RULES = { net_classes: ['Default'], width: 0.2, gap: 0.2, via: 0.6, drill: 0.3, via_gap: 0.25, clearance: 0.15, pair_clearance: 0.15, hole_to_hole: 0.25 } as PairRules;
const PAIR = { nets: ['N', 'P'], places: [], missing: [], alone: [], rules: RULES } as unknown as BoardPair;
const START: Ends = { points: [[0, -1], [0, 1]], heading: null };
const END: Ends = { points: [[30, 4], [30, 6]], heading: null };

/** What the plugin reads from the board once this is placed. */
function placed(trace: Trace, corners: Point[][], ends: [Point, Point][]): BoardSection {
  const shape = shapeOf(trace, START, END, measuresOf(RULES), RULES);
  const legs = shape.legs.map(({ layer, width, options }, i) => ({ layer, width, gap: 0.2, paths: options[0].paths, corners: corners[i], first: ends[i][0], last: ends[i][1] }));
  const route: Route = { legs, vias: shape.vias.map(({ points }) => points), via: 0.6, drill: 0.3, is_curved: false, is_uneven: false };
  return { id: 'r', nets: ['N', 'P'], label: '', tracks: [], vias: [], lengths: [0, 0], ends: ['n,p', 'm,q'], tip: '', route, reason: '', locked: false, grounds: 0 };
}

describe('takenOf', () => {
  it('draws again what was drawn here as it is', () => {
    const trace: Trace = { id: 1, nets: ['N', 'P'], start: 'n,p', layer: 3, stops: [{ at: [10, 0] }, { at: [15, 5] }], end: 'm,q' };
    const section = placed(trace, [[[10, 0], [15, 5]]], [[[2, 0], [28, 5]]]);
    const taken = takenOf(section, PAIR, START, END)!;
    expect(taken.losses).toEqual([]);
    const again = shapeOf(taken.trace, START, END, measuresOf(RULES, taken.trace.base), RULES).legs[0].options[0].paths;
    again.forEach((path, net) => path.forEach((at, i) => at.forEach((value, axis) => expect(value).toBeCloseTo(section.route!.legs[0].paths[net][i][axis], 2))));
  });

  it('keeps the vias and the layers', () => {
    const trace: Trace = { id: 1, nets: ['N', 'P'], start: 'n,p', layer: 3, stops: [{ at: [10, 0], layer: 34 }, { at: [20, 0], layer: 3 }, { at: [25, 5] }], end: 'm,q' };
    const taken = takenOf(placed(trace, [[], [], [[25, 5]]], [[[2, 0], [9, 0]], [[11, 0], [19, 0]], [[21, 1], [28, 5]]]), PAIR, START, END)!;
    expect(layersOf(taken.trace)).toEqual([3, 34]);
    const { vias } = shapeOf(taken.trace, START, END, measuresOf(RULES, taken.trace.base), RULES);
    vias.forEach(({ points }, i) => points.flat().forEach((value, n) => expect(value).toBeCloseTo(taken.shape.vias[i].points.flat()[n])));
    expect(taken.trace.stops.filter(({ layer }) => layer !== undefined).map(({ at, layer }) => ({ at, layer }))).toEqual([{ at: [10, 0], layer: 34 }, { at: [20, 0], layer: 3 }]);
    expect(taken.losses).toEqual([]);
  });

  it('leaves what is not touched exactly as it was', () => {
    const trace: Trace = { id: 1, nets: ['N', 'P'], start: 'n,p', layer: 3, stops: [{ at: [10, 0], layer: 34 }, { at: [25, 5] }], end: 'm,q' };
    const section = placed(trace, [[], [[25, 5]]], [[[2, 0], [9, 0]], [[11, 0], [28, 5]]]);
    const [front] = section.route!.legs;
    front.paths = front.paths.map((path) => [path[0], [3, 7], ...path.slice(1)]) as [Point[], Point[]];
    const { trace: taken } = takenOf(section, PAIR, START, END)!;
    const again = (one: Trace) => shapeOf(one, START, END, measuresOf(RULES, one.base), RULES).legs.map(({ options }) => options[0].paths);
    expect(again(taken)).toEqual(section.route!.legs.map(({ paths }) => paths));
    const moved = again({ ...taken, stops: taken.stops.map((stop, i) => (i === taken.stops.length - 1 ? { at: [20, 5] } : stop)) });
    expect(moved[0]).toEqual(front.paths);
    expect(moved[1]).not.toEqual(section.route!.legs[1].paths);
  });

  it('says what it would lose', () => {
    const trace: Trace = { id: 1, nets: ['N', 'P'], start: 'n,p', layer: 3, stops: [{ at: [10, 0] }, { at: [15, 5] }], end: 'm,q' };
    const section = placed(trace, [[[10, 0], [15, 5]]], [[[2, 0], [28, 5]]]);
    const [leg] = section.route!.legs;
    const detour = (path: Point[]): Point[] => [...path.slice(0, 2), [path[1][0], 9], path[1], ...path.slice(2)];
    const long = { ...section, route: { ...section.route!, is_curved: true, legs: [{ ...leg, paths: [detour(leg.paths[0]), detour(leg.paths[1])] as [Point[], Point[]] }] } };
    expect(takenOf(long, PAIR, START, END)!.losses[0]).toMatch(/lose its curves and 1[78]\.\d mm of its length/);
    const wide = { ...section, route: { ...section.route!, legs: [{ ...leg, gap: 1.136 }] } };
    const taken = takenOf(wide, PAIR, START, END)!;
    expect(taken.losses.at(-1)).toContain('1.14 mm apart');
    expect(taken.measures.gap(3)).toBe(1.136);
    expect(taken.trace.base!.layers[3]).toEqual({ width: 0.2 });
  });
});
