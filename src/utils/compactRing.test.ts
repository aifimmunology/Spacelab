import { describe, expect, it } from 'vitest';

import { compactRing } from './compactRing';

// A hand-drawn-like circle: `n` points with float noise in the coordinates.
const circle = (n: number, r = 1000, cx = 5000, cy = 3000) => {
  const ring: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    ring.push(cx + r * Math.cos(a) + 1e-7 * i, cy + r * Math.sin(a) - 1e-7 * i);
  }
  return ring;
};

const maxDeviation = (orig: number[], compact: number[]) => {
  // Distance from each original point to the nearest compact vertex is an upper
  // bound on how far the outline moved (vertices are a subset of the original).
  let worst = 0;
  for (let i = 0; i < orig.length; i += 2) {
    let best = Infinity;
    for (let j = 0; j + 3 < compact.length + 2; j += 2) {
      const ax = compact[j];
      const ay = compact[j + 1];
      const bx = compact[(j + 2) % compact.length];
      const by = compact[(j + 3) % compact.length];
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = dx * dx + dy * dy;
      const t = len2
        ? Math.max(0, Math.min(1, ((orig[i] - ax) * dx + (orig[i + 1] - ay) * dy) / len2))
        : 0;
      best = Math.min(best, Math.hypot(ax + t * dx - orig[i], ay + t * dy - orig[i + 1]));
    }
    worst = Math.max(worst, best);
  }
  return worst;
};

describe('compactRing', () => {
  it('rounds coordinates to two decimals', () => {
    const out = compactRing([0.123456, 1.987654, 10.5551, 0.0001, 5.333333, 9.999999]);
    expect(out).toEqual([0.12, 1.99, 10.56, 0, 5.33, 10]);
  });

  it('drops points along straight runs', () => {
    const ring: number[] = [];
    for (let i = 0; i <= 100; i++) ring.push(i, 0); // bottom edge, 101 points
    ring.push(100, 100, 0, 100);
    expect(compactRing(ring)).toEqual([0, 0, 100, 0, 100, 100, 0, 100]);
  });

  it('keeps a smooth outline within a tiny fraction of its size', () => {
    const ring = circle(3000);
    const out = compactRing(ring);
    expect(out.length / 2).toBeLessThan(3000);
    // 1e-4 of the diagonal (~2828) plus rounding: well under a micron-scale cell.
    expect(maxDeviation(ring, out)).toBeLessThan(0.3);
  });

  it('caps very long rings at maxPoints', () => {
    const out = compactRing(circle(20000), 500);
    expect(out.length / 2).toBeLessThanOrEqual(500);
    expect(out.length / 2).toBeGreaterThanOrEqual(3);
  });

  it('serializes much smaller than the raw ring', () => {
    const ring = circle(3000);
    expect(JSON.stringify(compactRing(ring)).length).toBeLessThan(JSON.stringify(ring).length / 3);
  });

  it('always returns a valid ring', () => {
    expect(compactRing([1, 1, 1, 1, 1, 1, 1, 1]).length).toBe(6);
    expect(compactRing([0, 0, 1, 0, 2, 0, 3, 0, 4, 0]).length).toBeGreaterThanOrEqual(6);
  });
});
