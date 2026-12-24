import { distance, distanceToPath, Point } from '../../core/geometry';
import { Ends, PairRules } from './pairs';
import { cornersOf, couplesOf, layersOf, measuresOf, orderIn, roomFor, shapeOf, tipOf, Trace, withoutStop } from './trace';

const [F, B] = [3, 34];
const RULES: PairRules = {
  net_classes: ['Default'], width: 0.2, gap: 0.2, via: 0.6, drill: 0.3, via_gap: 0.25, clearance: 0.15, pair_clearance: 0.15, hole_to_hole: 0.25,
  least_width: 0.15, least_via: 0.5, least_drill: 0.3, least_ring: 0.1,
};
const J: Ends = { points: [[0, -1], [0, 1]], heading: null };
const U: Ends = { points: [[20, -1], [20, 1]], heading: null };
const trace = (stops: Trace['stops'], end: string | null = 'u'): Trace => ({ id: 1, nets: ['N', 'P'], start: 'j', layer: F, stops, end });

it('turns the vias to where they fit, and keeps each track away from the via of the other one', () => {
  const one = trace([{ at: [10, 0], layer: B }]);
  const free = couplesOf(one, measuresOf(RULES), RULES).map((turns) => turns.map(({ points: [[x]] }) => Math.abs(x - 10) > 0.1));
  const { legs, vias: [{ points, keep }] } = shapeOf(one, J, U, measuresOf(RULES), RULES, undefined, free);
  expect(Math.abs(points[0][0] - 10)).toBeGreaterThan(0.1);
  for (const { options } of legs) options[0].paths.forEach((path, net) => expect(distanceToPath(points[1 - net], path)).toBeGreaterThan(keep! - 1e-3));
});

const shape = (one: Trace, end: Ends | null = U) => shapeOf(one, J, end, measuresOf(RULES, undefined), RULES);

describe('trace', () => {
  it('goes through vias that are far enough and joins them', () => {
    const { legs, vias } = shape(trace([{ at: [10, 0], layer: B }]));
    expect(legs.map(({ layer }) => layer)).toEqual([F, B]);
    const [n, p] = vias[0].points;
    expect(distance(n, p)).toBeCloseTo(0.85);
    // Across the way, with N on its side.
    expect([n[0], n[1] < p[1]]).toEqual([10, true]);
    for (const net of [0, 1]) {
      expect(legs[0].options[0].paths[net].at(-1)).toEqual(vias[0].points[net]);
      expect(legs[1].options[0].paths[net][0]).toEqual(vias[0].points[net]);
    }
  });

  it('draws nothing after the vias until the pointer goes on', () => {
    const left = shape(trace([{ at: [10, 0], layer: B }], null), null);
    expect(left.legs[1].options).toEqual([]);
    const tip = tipOf(left, [left.legs[0].options[0].paths, null]);
    expect(tip).toEqual(left.vias[0]);
  });

  it('uses the width and the gap of each layer', () => {
    const sizes = { layers: { [B]: { width: 0.3 } } };
    const { legs } = shapeOf(trace([{ at: [10, 0], layer: B }]), J, U, measuresOf(RULES, sizes), RULES);
    expect(legs.map(({ width }) => width)).toEqual([0.2, 0.3]);
  });

  it('leaves room for the pair to open to the vias after what is placed', () => {
    const tip: Ends = { points: [[5, -0.2], [5, 0.2]], heading: [1, 0] };
    const room = (x: number, y = 0) => roomFor(tip, [x, y], [F, B], measuresOf(RULES), RULES);
    // They wait still while the pointer is too close, and then they are at it.
    const waits = [5.05, 5.2, 5.4].map((x) => room(x).at);
    expect(waits[0][0]).toBeGreaterThan(5.4);
    expect(waits[0][0]).toBeLessThan(6.2);
    expect(waits).toEqual([waits[0], waits[0], waits[0]]);
    expect(room(8).at).toEqual([8, 0]);
    // Across the pair, with N on its side, also when the pointer shakes.
    for (const [x, y] of [[5.1, 0.05], [5.5, -0.1], [6.5, 0.1], [8, 0.3]]) expect(room(x, y).across![0]).toBeCloseTo(0);
    expect(room(8).across![1]).toBeGreaterThan(0);
  });

  it('takes vias away with those they need', () => {
    const both = trace([{ at: [5, 0], layer: B }, { at: [8, 2] }, { at: [12, 0], layer: F }]);
    expect(layersOf(both)).toEqual([F, B]);
    expect(withoutStop(both, 0, [F])!.stops).toEqual([{ at: [8, 2] }]);
    expect(withoutStop(both, 2, [F])).toBeNull();
    expect(withoutStop(both, 2, [F, B])!.stops.length).toBe(2);
  });

  it('puts a new corner in its leg', () => {
    const one = trace([{ at: [2, 0] }, { at: [5, 0], layer: B }, { at: [8, 2] }]);
    expect([cornersOf(one, 0), cornersOf(one, 1)]).toEqual([[[2, 0]], [[8, 2]]] as Point[][]);
    expect([orderIn(one, 0, 1), orderIn(one, 1, 0), orderIn(one, 1, 1)]).toEqual([1, 2, 3]);
  });
});
