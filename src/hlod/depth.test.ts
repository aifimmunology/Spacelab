import { describe, expect, it } from 'vitest';
import { cellBox, cellsInBox } from './cells';
import { chooseDepth } from './depth';
import { fakeGene } from './testing';
import type { Box } from './types';

describe('chooseDepth', () => {
  const { index, extent, coords } = fakeGene(200_000, 2_000);

  it('is non-increasing as the view grows, within Pmax, never below 0', () => {
    const Pmax = 20_000;
    for (const [cx, cy] of [
      [320, 620], // hotspot
      [800, 200],
      [500, 500],
    ]) {
      let prev = Infinity;
      for (let half = 2; half <= 1200; half *= 1.5) {
        const box: Box = [cx - half, cy - half, cx + half, cy + half];
        const { D, counts } = chooseDepth(box, index, extent, Pmax);
        expect(D).toBeGreaterThanOrEqual(0);
        expect(D).toBeLessThanOrEqual(prev);
        if (D > 0)
          expect(counts.slice(0, D + 1).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(Pmax);
        prev = D;
      }
    }
  });

  it('counts the rows of each cell in proportion to its overlap with the view', () => {
    const box: Box = [100, 100, 300, 250];
    const { counts } = chooseDepth(box, index, extent, Infinity);
    expect(counts).toHaveLength(index.Dmax + 1);
    counts.forEach((n, d) => {
      const depth = d + index.g;
      let want = 0;
      for (const c of cellsInBox(box, depth, extent)) {
        const b = cellBox(c, depth, extent);
        const w = Math.min(b[2], box[2]) - Math.max(b[0], box[0]);
        const h = Math.min(b[3], box[3]) - Math.max(b[1], box[1]);
        want += (index.cellCount(d, c) * Math.max(0, w) * Math.max(0, h)) / (b[2] - b[0]) ** 2;
      }
      expect(n).toBe(Math.round(want));
    });
  });

  it('estimates the points actually in view, uniform data within a cell', () => {
    // A view a quarter of a level-0 cell sees about a quarter of its rows.
    const box: Box = [500, 0, 750, 250]; // inside one depth-1 cell [500, 1000) x [0, 500)
    const { counts } = chooseDepth(box, index, extent, Infinity);
    const inView = (d: number) => {
      let n = 0;
      for (let r = index.levelStart(d); r < index.levelEnd(d); r++) {
        const x = coords[2 * r];
        const y = coords[2 * r + 1];
        if (x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3]) n++;
      }
      return n;
    };
    expect(counts[0]).toBeGreaterThan(inView(0) * 0.7);
    expect(counts[0]).toBeLessThan(inView(0) * 1.3);
  });

  it('deepens as the view zooms in, even inside one coarse cell', () => {
    const Pmax = 4_000; // level 0 alone is 2,000 rows over the whole extent
    const depths = [500, 200, 50, 10].map(
      (half) =>
        chooseDepth([800 - half, 200 - half, 800 + half, 200 + half], index, extent, Pmax).D,
    );
    for (let i = 1; i < depths.length; i++) expect(depths[i]).toBeGreaterThanOrEqual(depths[i - 1]);
    expect(depths[depths.length - 1]).toBe(index.Dmax);
  });

  it('goes to Dmax when the whole gene fits', () => {
    expect(chooseDepth([0, 0, 1000, 1000], index, extent, 1e9).D).toBe(index.Dmax);
    expect(chooseDepth([0, 0, 1000, 1000], index, extent, 1).D).toBe(0);
  });
});
