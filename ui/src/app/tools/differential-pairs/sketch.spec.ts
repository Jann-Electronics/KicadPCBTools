import { Point } from '../../core/geometry';
import { Measured } from './frame';
import { BoardPair, PairRules } from './pairs';
import { BoardSection } from './sections';
import { Sketch } from './sketch';

const [F, B] = [3, 34];
const RULES = { net_classes: ['Default'], width: 0.2, gap: 0.2, via: 0.6, drill: 0.3, via_gap: 0.25, clearance: 0.15, pair_clearance: 0.15, hole_to_hole: 0.25 } as PairRules;
const place = (label: string, x: number, layers: number[]) => ({
  label, keys: [`n${x}`, `p${x}`] as [string, string], points: [[x, -1], [x, 1]] as [Point, Point], layers, parts: [x, x] as [number, number], heading: null,
});
const PAIR: BoardPair = { nets: ['N', 'P'], places: [place('J', 0, [F]), place('D', 10, [F]), place('U', 20, [B])], missing: [[0, 1], [1, 2]], alone: [], rules: RULES };

function open() {
  const sketch = new Sketch();
  sketch.pairs.set([PAIR]);
  sketch.layers.set([F, B]);
  /** As the plugin does, with nothing in the way. */
  const measure = () => {
    const asked = sketch.toMeasure();
    sketch.setMeasured(asked, asked.map(({ asked: { legs } }) => ({ picks: legs.map(() => 0), ways: legs.map(() => null), clashes: [], grounds: [], without_ground: 0 })));
    if (!sketch.drawing()) sketch.hold();
  };
  const click = (at: Point) => {
    sketch.move(at, 0.3);
    measure();
    sketch.click(0.15);
    measure();
  };
  const begin = (x: number) => sketch.begin(sketch.targets().find(({ points }) => points[0][0] === x)!);
  const states = () => sketch.links()[0].links.map(({ status }) => status);
  return { sketch, click, measure, begin, states };
}

describe('Sketch', () => {
  it('draws one after another, and each step can be undone', () => {
    const { sketch, click, begin, states } = open();
    begin(0);
    click([5, 3]);
    expect(states()).toEqual(['half', '']);
    click([10, 0]);
    expect(states()).toEqual(['done', '']);
    begin(10);
    // The other end is behind the board.
    expect([sketch.targets().length, sketch.elsewhere().map(({ label }) => label)]).toEqual([0, ['U']]);
    sketch.toggleVia();
    expect(sketch.viaTo()).toBe(B);
    click([15, 0]);
    click([20, 0]);
    expect(states()).toEqual(['done', 'done']);
    expect(sketch.ready().length).toBe(2);
    sketch.undo();
    expect([sketch.drawing()?.trace.id, sketch.ready().length]).toEqual([2, 2]);
    sketch.undo();
    sketch.undo();
    expect([sketch.drawing(), sketch.ready().length]).toEqual([null, 1]);
    sketch.redo();
    expect(sketch.drawing()?.trace.id).toBe(2);
  });

  it('joins two halves, also after one of them moves', () => {
    const { sketch, click, measure, begin, states } = open();
    begin(0);
    click([4, 0]);
    sketch.finish();
    expect(states()).toEqual(['half', '']);
    begin(10);
    click([4.1, 0]);
    expect(states()).toEqual(['done', '']);
    const tip = () => sketch.drawn()[1].paths[0]![0].at(-1)!;
    expect(tip()[0]).toBeCloseTo(4);
    sketch.moveStop(1, 0, [5, 0]);
    measure();
    // The other one follows it once it is there.
    measure();
    expect(tip()[0]).toBeCloseTo(5);
    sketch.remove(1);
    expect(sketch.drawn()[0].trace.end).toBeNull();
    expect(states()).toEqual(['half', 'half']);
  });

  it('cancels only what is being drawn', () => {
    const { sketch, click, begin } = open();
    begin(0);
    click([10, 0]);
    begin(10);
    click([15, 0]);
    sketch.toggleVia();
    sketch.cancel();
    expect([sketch.viaTo(), sketch.drawn().length]).toEqual([null, 2]);
    sketch.cancel();
    expect(sketch.drawn().map(({ trace }) => trace.id)).toEqual([1]);
  });

  it('leaves nothing joined to what was cancelled', () => {
    const { sketch, click, measure, begin } = open();
    const other = [0, 10].map((x) => ({ ...place(`Q${x}`, x, [F]), keys: [`a${x}`, `b${x}`] as [string, string], points: [[x, 19], [x, 21]] as [Point, Point] }));
    sketch.pairs.set([PAIR, { ...PAIR, nets: ['XN', 'XP'], places: other, missing: [[0, 1]] }]);
    begin(0);
    click([3, 0]);
    sketch.finish();
    begin(10);
    click([7, 0]);
    sketch.finish();
    sketch.resume(1);
    click([7, 0]);
    expect(sketch.state().traces[0].end).toBe('~2');
    sketch.resume(2);
    sketch.cancel();
    expect(sketch.state().traces.map(({ end, stops }) => [end, stops.at(-1)!.at])).toEqual([[null, [7, 0]]]);
    sketch.begin(sketch.targets().find(({ label }) => label === 'Q0')!);
    click([5, 20]);
    sketch.finish();
    measure();
    expect(sketch.drawn()[0].paths[0]![0].at(-1)![1]).toBeCloseTo(-0.2);
  });

  it('does not give the number of a trace that something still ends at', () => {
    const { sketch, click, measure } = open();
    // As a file of the project could have it.
    sketch.reset({ traces: [{ id: 1, nets: ['N', 'P'], start: 'n0,p0', layer: F, stops: [{ at: [3, 0] }], end: '~2' }] });
    sketch.begin(sketch.targets().find(({ label }) => label === 'D')!);
    click([7, 0]);
    sketch.finish();
    measure();
    expect(sketch.drawn().map(({ trace }) => [trace.id, trace.end])).toEqual([[1, null], [3, null]]);
  });

  it('keeps what lost its pads or was routed in KiCad out of the way', () => {
    const { sketch, click, begin } = open();
    begin(0);
    click([10, 0]);
    const joined = { ...PAIR, places: PAIR.places.map((one) => ({ ...one, parts: [1, 1] as [number, number] })) };
    sketch.pairs.set([joined]);
    expect([sketch.ready().length, sketch.hidden()]).toEqual([0, 1]);
    sketch.pairs.set([PAIR]);
    expect([sketch.ready().length, sketch.hidden()]).toEqual([1, 0]);
  });

  it('uses the option that was measured', () => {
    const { sketch, begin } = open();
    begin(0);
    sketch.move([10, 0], 0.3);
    const { asked: shape } = sketch.drawn()[0];
    expect(shape.legs[0].options.length).toBeGreaterThan(1);
    sketch.setMeasured([sketch.toMeasure()[0]], [{ picks: [1], ways: [], clashes: [], grounds: [], without_ground: 0 } as Measured]);
    expect(sketch.drawn()[0].paths[0]).toBe(shape.legs[0].options[1].paths);
  });

  it('keeps its form and what it is too close to while it moves', () => {
    const { sketch, click, begin } = open();
    begin(0);
    click([10, 0]);
    sketch.addStop(1, 0, 0, [5, 2]);
    const { asked: shape } = sketch.drawn()[0];
    const at = 1; // As good as the first one.
    const { form } = shape.legs[0].options[at];
    const clashes = [{ what: 'a pad', parts: [], spots: [] }];
    sketch.setMeasured([sketch.toMeasure()[0]], [{ picks: [at], ways: [], clashes, grounds: [], without_ground: 0 }]);
    sketch.moveStop(1, 0, [5, 2.02]);
    const [moved] = sketch.drawn();
    expect([moved.measured, moved.seen?.clashes]).toEqual([null, clashes]);
    expect([at > 0, moved.paths[0], moved.asked.legs[0].options[0].form]).toEqual([true, shape.legs[0].options[at].paths, form]);
  });

  it('puts a suggested route in place of what was drawn there', () => {
    const { sketch, click, begin, states } = open();
    begin(0);
    click([10, 0]);
    sketch.addRoute('n0,p0', 'n10,p10', F, 0.2, [[[0, -1], [10, -1]], [[0, 1], [10, 1]]]);
    expect(sketch.drawn().map(({ trace }) => !!trace.fixed)).toEqual([true]);
    expect(states()).toEqual(['done', '']);
  });

  it('does not move what is placed when the pointer carries vias beside it', () => {
    const { sketch, click, measure, begin } = open();
    begin(0);
    click([5, 0]);
    const [before] = sketch.drawn()[0].paths;
    sketch.toggleVia();
    for (const x of [5.05, 5.3, 5.6, 6, 7]) {
      sketch.move([x, 0], 0.01);
      measure();
      const [{ paths: [path], shape: { vias } }] = sketch.drawn();
      expect(vias.length).toBe(1);
      path!.forEach((track, net) => expect(track.slice(0, before![net].length - 1)).toEqual(before![net].slice(0, -1)));
      expect(vias[0].points[0][0]).toBeCloseTo(vias[0].points[1][0]);
    }
  });

  it('changes the vias that were just placed with another V, and never adds others over them', () => {
    const { sketch, click, measure, begin } = open();
    const layers = () => sketch.state().traces[0].stops.flatMap(({ layer }) => layer ?? []);
    const couples = () => sketch.drawn()[0].shape.vias.length;
    sketch.layers.set([F, 4, B]);
    begin(0);
    click([5, 0]);
    sketch.toggleVia();
    click([8, 0]);
    expect([layers(), sketch.viaTo()]).toEqual([[B], null]);
    sketch.toggleVia();
    expect([layers(), sketch.viaTo(), couples()]).toEqual([[], 4, 1]);
    measure();
    // Back in its own layer, they go away at once.
    sketch.toggleVia();
    expect([layers(), sketch.viaTo(), couples()]).toEqual([[], null, 0]);
    // Far from the last ones, they are new.
    sketch.toggleVia();
    click([8, 0]);
    sketch.move([12, 0], 0.01);
    sketch.toggleVia();
    expect([layers().length, sketch.viaTo() !== null, couples()]).toEqual([1, true, 2]);
  });

  it('moves a piece between vias, and the rest stays as it was', () => {
    const { sketch, click, measure, begin } = open();
    sketch.pairs.set([{ ...PAIR, missing: [[0, 2]] }]);
    begin(0);
    click([5, 0]);
    sketch.toggleVia();
    click([10, 0]);
    click([14, 3]);
    click([20, 0]);
    measure();
    const [before] = sketch.drawn();
    expect(before.trace.end).toBe('n20,p20');
    let held = sketch.grab(before, 0, [5, 0.2])!;
    for (const y of [0.5, 1, 1.5]) ({ held } = sketch.drag(held, [5, 0.2], [5, 0.2 + y], 0)!);
    // It is there at once, before it is measured.
    const [after] = sketch.drawn();
    expect(Math.max(...after.paths[0]![0].map(([, y]) => y), ...after.paths[0]![1].map(([, y]) => y))).toBeCloseTo(1.7);
    expect([after.paths[1], after.shape.vias]).toEqual([before.paths[1], before.shape.vias]);
    measure();
    expect(sketch.drawn()[0].paths[0]).toEqual(after.paths[0]);
    held = sketch.grab(sketch.drawn()[0], 1, [18, 0.2])!;
    expect(sketch.drag(held, [18, 0.2], [18, 1], 0)).toBeTruthy();
    expect(sketch.drawn()[0].paths[0]).toEqual(after.paths[0]);
    sketch.undo();
    sketch.undo();
    expect(sketch.drawn()[0].paths).toEqual(before.paths);
  });

  it('separates N and P only when it is asked, and brings them together again', () => {
    const { sketch, click, measure, begin } = open();
    begin(0);
    click([4, 2]);
    click([10, 0]);
    const one = () => sketch.drawn()[0];
    let held = sketch.grab(one(), 0, [2, 0.2])!;
    for (const y of [0.3, 0.6, 0.9]) ({ held } = sketch.drag(held, [2, 0.2], [2, y], 0)!);
    measure();
    expect([one().trace.isApart, one().trace.stops.length > 0]).toEqual([false, true]);
    const before = one().paths;
    const parting = sketch.partingAt(one(), 0, [5, 0]);
    expect([parting.isApart, parting.why]).toEqual([false, '']);
    parting.change!();
    measure();
    expect([one().trace.isApart, one().paths[0]]).toEqual([true, [[[0, -1], [10, -1]], [[0, 1], [10, 1]]]]);
    // Now only the one that is held moves.
    ({ held } = sketch.drag(sketch.grab(one(), 0, [5, 1])!, [5, 1], [5, 2], 0)!);
    measure();
    expect(one().paths[0]![0]).toEqual([[0, -1], [10, -1]]);
    expect(Math.max(...one().paths[0]![1].map(([, y]) => y))).toBeCloseTo(2);
    const together = sketch.partingAt(one(), 0, [5, -1]);
    expect(together.isApart).toBe(true);
    together.change!();
    measure();
    expect([one().trace.isApart, sketch.partingAt(one(), 0, [5, -1]).isApart]).toEqual([false, false]);
    for (let i = 0; i < 3; i++) sketch.undo();
    expect(one().paths).toEqual(before);
  });

  it('moves both ways out of the pads from one of them, and only that one if it is asked', () => {
    const { sketch, click, measure, begin } = open();
    begin(0);
    click([4, 2]);
    click([10, 0]);
    measure();
    const one = () => sketch.drawn()[0];
    const before = one().paths;
    const [a, b] = before[0]![0];
    const at: Point = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    for (const isSingle of [false, true]) {
      expect(sketch.pieceAt(one(), 0, at, isSingle)!.map((line) => line.length)).toEqual(isSingle ? [2, 0] : [2, 2]);
      sketch.drag(sketch.grab(one(), 0, at, isSingle)!, at, [at[0] + 0.2, at[1]], 0);
      measure();
      expect(one().paths[0]!.map((path, net) => JSON.stringify(path) !== JSON.stringify(before[0]![net]))).toEqual([true, !isSingle]);
      expect(one().trace.isApart).toBe(false);
      sketch.undo();
      expect(one().paths).toEqual(before);
    }
  });

  it('keeps a way out that was arranged when the piece after it moves, also in another drag', () => {
    const { sketch, click, measure, begin } = open();
    begin(0);
    click([4, 2]);
    click([10, 0]);
    measure();
    const one = () => sketch.drawn()[0];
    const [[a, b]] = one().paths[0]!;
    const at: Point = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    sketch.drag(sketch.grab(one(), 0, at)!, at, [at[0] + 0.3, at[1]], 0);
    measure();
    expect(one().trace.arranged).toEqual([a]);
    const formOf = () => one().paths[0]!.map((path) => path.slice(1, 3).map(([x, y], i) => Math.round((Math.atan2(y - path[i][1], x - path[i][0]) * 4) / Math.PI)));
    const form = formOf();
    for (const y of [0.05, -0.05, 0.04]) {
      const [from, to] = one().paths[0]![0].slice(2, 4);
      const middle: Point = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
      const { held } = sketch.drag(sketch.grab(one(), 0, middle)!, middle, [middle[0], middle[1] + y], 0)!;
      expect(held.grip!.arranged).toEqual([true, false]);
      measure();
      expect(formOf()).toEqual(form);
    }
    expect(one().trace.arranged).toEqual([a]);
    for (let i = 0; i < 4; i++) sketch.undo();
    expect(one().trace.arranged).toBeUndefined();
  });

  it('remembers the way out on screen during a drag', () => {
    const { sketch, click, begin } = open();
    begin(0);
    click([4, 2]);
    click([10, 0]);
    const held = sketch.grab(sketch.drawn()[0], 0, [1.5, 0.2])!;
    expect(sketch.drag(held, [1.5, 0.2], [1.5, 0.4], 0)!.held.ways).toHaveLength(2);
  });

  /** Left half way: from J to (5, 0). */
  const half = (id = 'r'): BoardSection => ({
    id, nets: ['N', 'P'], label: 'J, half way', tracks: [], vias: [], lengths: [5, 5], ends: ['n0,p0', ''], tip: 'n5,p5', reason: '', locked: false, grounds: 0,
    route: {
      legs: [{ layer: F, width: 0.3, gap: 0.25, corners: [], first: [1, 0], last: [5, 0], paths: [[[0, -1], [0.7, -0.275], [5, -0.275]], [[0, 1], [0.7, 0.275], [5, 0.275]]] }],
      vias: [], via: 0, drill: 0, is_curved: false, is_uneven: false,
    },
  });

  it('goes on from a routed pair left half way, in one step', () => {
    const { sketch, click, states } = open();
    sketch.sections.set([half()]);
    sketch.select(null, 'r');
    expect(sketch.selected()?.trace.stops.at(-1)?.at).toEqual([5, 0]);
    sketch.resume(sketch.selected()!.trace.id);
    expect(sketch.removed()).toEqual(['r']);
    click([10, 0]);
    expect(states()).toEqual(['done', '']);
    // It keeps the width it had.
    expect(sketch.drawn()[0].shape.legs[0].width).toBe(0.3);
    sketch.undo();
    sketch.undo();
    expect([sketch.removed(), sketch.drawn().length]).toEqual([[], 0]);
  });

  it('takes along what was drawn from its loose end', () => {
    const { sketch, click } = open();
    sketch.pairs.set([{ ...PAIR, places: [...PAIR.places, place('loose tracks', 5, [F])], missing: [[1, 3], [1, 2]] }]);
    sketch.sections.set([half()]);
    sketch.begin(sketch.targets().find(({ label }) => label === 'loose tracks')!);
    click([10, 0]);
    sketch.select(null, 'r');
    sketch.moveStop(0, sketch.selected()!.trace.stops.length - 1, [5, 1]);
    expect(sketch.drawn().map(({ trace }) => [trace.start, trace.end, trace.replaces])).toEqual([['n0,p0', 'n10,p10', 'r']]);
  });

  for (const isJoined of [false, true]) {
    it(`keeps what was drawn from its loose end while the piece moves, ${isJoined ? 'up to the pads' : 'half way'}`, () => {
      const { sketch, click, measure } = open();
      sketch.pairs.set([{ ...PAIR, places: [...PAIR.places, place('loose tracks', 5, [F])], missing: [[1, 3], [1, 2]] }]);
      sketch.sections.set([half()]);
      sketch.begin(sketch.targets().find(({ label }) => label === 'loose tracks')!);
      click([7, 3]);
      if (isJoined) click([10, 0]);
      else sketch.finish();
      sketch.select(null, 'r');
      let held = sketch.grab(sketch.selected()!, 0, [3, 0.275])!;
      for (const y of [0.8, 0.9, 1.1]) {
        held = sketch.drag(held, [3, 0.275], [3, y], 0)!.held;
        measure();
        const [{ trace, paths }] = sketch.drawn();
        expect(trace.stops.slice(-2).map(({ at }) => at)).toEqual([[5, expect.closeTo(y - 0.275)], [7, 3]]);
        // It gets to the corner, and to the end.
        expect(Math.max(...paths[0]![0].map((at) => at[1]))).toBeGreaterThan(1.9);
        const [n, p] = paths[0]!.map((path) => path.at(-1)!);
        expect([(n[0] + p[0]) / 2, (n[1] + p[1]) / 2]).toEqual((isJoined ? [10, 0] : [7, 3]).map((value) => expect.closeTo(value)));
      }
      sketch.undo();
      expect([sketch.removed(), sketch.drawn().length]).toEqual([[], 1]);
    });
  }

  it('moves a piece that ends in vias without a kink beside them', () => {
    const { sketch, measure } = open();
    const one = half();
    const [leg] = one.route!.legs;
    leg.paths = [[[0, -1], [0.7, -0.275], [4.775, -0.275], [5, -0.5]], [[0, 1], [0.7, 0.275], [4.775, 0.275], [5, 0.5]]];
    one.route = { ...one.route!, vias: [[[5, -0.5], [5, 0.5]]], via: 0.6, drill: 0.3 };
    sketch.sections.set([one]);
    sketch.select(null, 'r');
    let held = sketch.grab(sketch.selected()!, 0, [3, 0.275])!;
    for (const y of [0.8, 0.9, 1.1]) {
      held = sketch.drag(held, [3, 0.275], [3, y], 0)!.held;
      measure();
      const [{ paths, trace }] = sketch.drawn();
      expect(trace.stops.at(-1)!.at).toEqual([5, 0]);
      expect(paths[0]!.map((path) => path.at(-1))).toEqual([[5, -0.5], [5, 0.5]]);
      // Neither goes back.
      for (const path of paths[0]!) path.slice(1).forEach(([x], i) => expect(x).toBeGreaterThan(path[i][0] - 1e-6));
    }
  });

  it('takes one track beside the other far from the pads, and it slides and opens again in another drag', () => {
    const { sketch, measure } = open();
    const pads = [{ ...place('J', 0, [F]), points: [[1.7, -4], [2.1, -4]] as [Point, Point] }, { ...place('D', 10, [F]), points: [[0, 0], [2.6, 0]] as [Point, Point] }];
    sketch.pairs.set([{ ...PAIR, places: pads, missing: [] }]);
    sketch.copperOf = () => [0, 2.6].map((x) => ({ points: [[x - 0.6, -0.4], [x + 0.6, -0.4], [x + 0.6, 0.4], [x - 0.6, 0.4], [x - 0.6, -0.4]] as Point[], keep: 0 }));
    const paths: [Point[], Point[]] = [[[1.7, -4], [1.7, -0.8], [0.9, 0], [0, 0]], [[2.1, -4], [2.1, -0.5], [2.6, 0]]];
    sketch.sections.set([{ ...half(), tip: '', ends: ['n0,p0', 'n10,p10'], route: { ...half().route!, legs: [{ layer: F, width: 0.2, gap: 0.2, corners: [], first: [1.9, -4], last: [1.9, -0.8], paths }] } }]);
    sketch.select(null, 'r');
    const dragged = (from: Point, up: number) => {
      let held = sketch.grab(sketch.selected()!, 0, from)!;
      for (let i = 1; i <= 10; i++) {
        held = sketch.drag(held, from, [from[0], from[1] - (up * i) / 10], 0)!.held;
        measure();
      }
      return sketch.drawn()[0].paths[0]!;
    };
    const isBeside = ([n]: [Point[], Point[]]) => n.some(([x]) => Math.abs(x - 2.2) < 1e-6);
    const first = dragged([2.35, -0.25], 1.8);
    expect(isBeside(first)).toBe(true);
    expect(first[1]).toEqual([[2.1, -4], [2.1, -2.3], [2.6, -1.8], [2.6, 0]].map((at) => at.map((value) => expect.closeTo(value))));
    expect(isBeside(dragged([2.35, -2.05], 0.3))).toBe(true);
    expect(isBeside(dragged([2.35, -2.35], -1.6))).toBe(false);
    sketch.undo();
    expect(isBeside(sketch.drawn()[0].paths[0]!)).toBe(true);
    for (let i = 0; i < 2; i++) sketch.undo();
    expect(sketch.drawn()).toEqual([]);
  });

  it('moves a loose end with its piece, and it can go on from there', () => {
    const { sketch, click, measure } = open();
    sketch.sections.set([half()]);
    sketch.select(null, 'r');
    const held = sketch.grab(sketch.selected()!, 0, [3, 0.275])!;
    sketch.drag(held, [3, 0.275], [3, 1.275], 0);
    measure();
    const [one] = sketch.drawn();
    expect(one.trace.stops.at(-1)!.at).toEqual([5, 1]);
    expect(one.paths[0]!.map((path) => path.at(-1))).toEqual([[5, 0.725], [5, 1.275]]);
    sketch.resume(one.trace.id);
    click([10, 0]);
    expect(sketch.drawn()[0].trace.end).toBe('n10,p10');
  });

  it('forgets what changed in KiCad', () => {
    const { sketch } = open();
    sketch.sections.set([half()]);
    sketch.setGone('r', true);
    expect(sketch.gone()).toEqual(['r']);
    sketch.sections.set([half('other')]);
    expect([sketch.gone(), sketch.removed()]).toEqual([[], []]);
  });

  it('discards a change when its tracks are deleted in KiCad, instead of drawing it as new', () => {
    const { sketch } = open();
    sketch.sections.set([half()]);
    sketch.select(null, 'r');
    sketch.moveStop(0, 0, [5, 1]);
    expect([sketch.drawn().length, sketch.forget()]).toEqual([1, 0]);
    sketch.sections.set([]);
    expect([sketch.drawn().length, sketch.forget(), sketch.state().traces.length]).toEqual([0, 1, 0]);
    sketch.undo();
    expect(sketch.drawn().length).toBe(0);
  });

  it('discards what was routed in KiCad meanwhile, and it does not come back', () => {
    const { sketch, click, begin } = open();
    begin(0);
    click([10, 0]);
    sketch.pairs.set([{ ...PAIR, places: PAIR.places.map((one) => ({ ...one, parts: [1, 1] as [number, number] })) }]);
    expect(sketch.forget()).toBe(1);
    sketch.pairs.set([PAIR]);
    expect(sketch.drawn().length).toBe(0);
  });

  it('deletes with a change what it takes the place of, or gives it back', () => {
    const { sketch } = open();
    sketch.sections.set([half()]);
    sketch.select(null, 'r');
    sketch.moveStop(0, 0, [5, 1]);
    const { id } = sketch.drawn()[0].trace;
    sketch.remove(id);
    expect([sketch.gone(), sketch.drawn().length]).toEqual([['r'], 0]);
    sketch.undo();
    sketch.giveBack(id);
    expect([sketch.removed(), sketch.section()?.id]).toEqual([[], 'r']);
  });
});
