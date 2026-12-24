import { CENTER, frame, kindOf, locate, objectUnder, padUnder, pick, pickKind, Places, targetsOf, turnPoint } from './anchor';

const PLACES: Places = {
  middle: [10, 10],
  grid: [0, 0],
  drill: [0, 20],
  components: [{ id: 'u1', name: 'U1', x: 5, y: 5, width: 6, height: 2 }],
  pads: [
    { id: 'p1', number: '1', component: 'u1', x: 4, y: 5 },
    { id: 'p2', number: '', component: 'u1', x: 5, y: 5 },
  ],
  sides: [{ from: [0, 30], to: [20, 30], length: 20, out: -90 }],
};
const targets = targetsOf(PLACES);

describe('picking the turning point', () => {
  it('goes to the closest place', () => {
    const at = (x: number, y: number) => pick([x, y], targets, 1).name;
    expect([at(4.2, 5.1), at(9.8, 10), at(0.3, 29.8), at(10, 29.5), at(0.1, 0)]).toEqual([
      'U1 pad 1', 'Board center', 'Corner', 'Middle of a side', 'Grid origin',
    ]);
  });

  it('prefers the component when a pad is at its center', () => {
    expect(pick([5.01, 5], targets, 1).id).toBe('u1');
  });

  it('takes a large pad anywhere inside it, also turned', () => {
    const large = [{ id: 'p1', x: 4, y: 5, width: 1, height: 8, angle: 90 }];
    expect(padUnder([7.5, 5.2], large, targets)?.id).toBe('p1');
    expect(padUnder([4, 8], large, targets)).toBeUndefined();
    expect(pick([7.5, 5.2], targets, 1, large).id).toBe('p1');
  });

  it('chooses a pad, or the component between its pads', () => {
    const places = { components: PLACES.components, pads: [{ id: 'p1', x: 4, y: 5, width: 1, height: 1 }] };
    const kinds = ([[4.2, 5], [6, 5], [12, 5]] as const).map(([x, y]) => objectUnder([x, y], places, targets)).map((t) => t && kindOf(t));
    expect(kinds).toEqual(['pad', 'component', undefined]);
    expect(pickKind('component', [4.2, 5], places, targets, 1)?.id).toBe('u1');
    expect(pickKind('pad', [4.2, 5], places, targets, 1)?.id).toBe('p1');
    expect(pickKind('pad', [12, 5], places, targets, 1)).toBeNull();
  });

  it('is a free point far from everything', () => {
    expect(pick([14.8, 22.2], targets, 1)).toEqual({ id: '', name: 'Point', point: [15, 22] });
  });

  it('follows a component that was moved, and leaves one that was deleted', () => {
    const chosen = pick([5, 5], targets, 1);
    const moved = targetsOf({ ...PLACES, components: [{ ...PLACES.components[0], x: 8 }] });
    expect(locate(chosen, moved).point).toEqual([8, 5]);
    expect(locate(chosen, targetsOf({ ...PLACES, components: [] })).id).toBe(CENTER);
  });

  it('only calls a point a corner while there is one', () => {
    const corner = pick([0, 30], targets, 1);
    expect(locate(corner, targets).name).toBe('Corner');
    expect(locate(corner, targetsOf({ ...PLACES, sides: [] }))).toEqual({ id: '', name: 'Point', point: [0, 30] });
  });
});

it('turns counterclockwise on screen', () => {
  expect(turnPoint([10, 0], [0, 0], 90).map((v) => Math.round(v) + 0)).toEqual([0, -10]);
});

it('shows the board before and after the turn, and the point', () => {
  expect(frame([[0, 0], [10, 0]], 5, [0, 30])).toEqual([-5, -5, 15, 30]);
});
