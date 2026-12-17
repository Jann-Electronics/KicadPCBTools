import { placeCard } from './spot-card';

const card = { width: 244, height: 220 };

describe('placeCard', () => {
  it('goes beside the shape, next to the chosen corner', () => {
    const [left] = placeCard([500, 300], [300, 200, 500, 300], card, { width: 900, height: 600 });
    expect(left).toBeGreaterThanOrEqual(500);
  });

  it('goes below when the sides have no room', () => {
    const [left, top] = placeCard([330, 128], [105, 128, 330, 240], card, { width: 467, height: 600 });
    expect(top).toBeGreaterThanOrEqual(240);
    expect(left + card.width).toBeLessThanOrEqual(467);
  });

  it('comes closer instead of covering the shape', () => {
    const [, top] = placeCard([290, 330], [200, 280, 290, 330], { width: 244, height: 240 }, { width: 467, height: 600 });
    expect(top + 240 <= 280 || top >= 330).toBe(true);
  });

  it('never hides the chosen corner', () => {
    const [left, top] = placeCard([160, 266], [160, 266, 340, 340], { width: 244, height: 283 }, { width: 464, height: 603 });
    expect(top + 283 <= 266 || top >= 266 || left >= 160).toBe(true);
  });

  it('stays inside when the shape fills the view', () => {
    const [left, top] = placeCard([100, 50], [-50, -50, 900, 900], card, { width: 467, height: 400 });
    expect(left >= 8 && top >= 8 && left + card.width <= 459 && top + card.height <= 392).toBe(true);
  });
});
