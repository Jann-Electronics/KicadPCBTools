import { Point } from '../../core/geometry';
import { BoardPair, PairRules } from './pairs';
import { BoardSection } from './sections';
import { Measured, Sketch } from './sketch';

const [F, B] = [3, 34];
const RULES = { net_classes: ['Default'], width: 0.2, gap: 0.2, via: 0.6, drill: 0.3, via_gap: 0.25, clearance: 0.15, hole_to_hole: 0.25 } as PairRules;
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
