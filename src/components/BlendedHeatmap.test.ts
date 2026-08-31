import { describe, it, expect } from 'vitest';
import { normalizeCountsToBins, generateBlendedHeatmapColors } from './BlendedHeatmap';

describe('normalizeCountsToBins', () => {
  it('returns an empty array for empty input', () => {
    expect(normalizeCountsToBins(new Uint32Array(0))).toHaveLength(0);
  });

  it('maps min→0 and max→targetMax', () => {
    const bins = normalizeCountsToBins(new Uint32Array([0, 5, 100]), 25);
    expect(bins[0]).toBe(0);
    expect(bins[2]).toBe(25);
    expect(bins[1]).toBeGreaterThan(0);
    expect(bins[1]).toBeLessThan(25);
  });

  it('fills zeros when all counts are equal', () => {
    const bins = normalizeCountsToBins(new Uint32Array([7, 7, 7]));
    expect(Array.from(bins)).toEqual([0, 0, 0]);
  });

  it('caps outliers before binning when capMax is given', () => {
    // Without a cap the huge outlier compresses everything else toward 0;
    // with capMax=10 the values 10 and 1e6 land in the same top bin.
    const counts = new Uint32Array([0, 10, 1_000_000]);
    const capped = normalizeCountsToBins(counts, 25, 10);
    expect(capped[1]).toBe(25);
    expect(capped[2]).toBe(25);

    const uncapped = normalizeCountsToBins(counts, 25);
    expect(uncapped[1]).toBeLessThan(25);
  });

  it('log scaling compresses large values relative to linear scaling', () => {
    const counts = new Uint32Array([0, 10, 100]);
    const log = normalizeCountsToBins(counts, 100, undefined, true);
    const linear = normalizeCountsToBins(counts, 100, undefined, false);
    // linear: 10 of 100 → bin 10; log1p: log(11)/log(101) → bin ~52
    expect(linear[1]).toBe(10);
    expect(log[1]).toBeGreaterThan(linear[1]);
    // endpoints identical under both scalings
    expect(log[0]).toBe(0);
    expect(log[2]).toBe(100);
    expect(linear[2]).toBe(100);
  });

  it('bins are integers within [0, targetMax]', () => {
    const counts = new Uint32Array([3, 1, 4, 1, 5, 9, 2, 6, 5, 3, 5]);
    const bins = normalizeCountsToBins(counts, 25);
    for (const b of bins) {
      expect(Number.isInteger(b)).toBe(true);
      expect(b).toBeGreaterThanOrEqual(0);
      expect(b).toBeLessThanOrEqual(25);
    }
  });
});

describe('generateBlendedHeatmapColors', () => {
  it('produces rows*cols*3 bytes', () => {
    expect(generateBlendedHeatmapColors(25, 25)).toHaveLength(25 * 25 * 3);
    expect(generateBlendedHeatmapColors(2, 3)).toHaveLength(18);
  });

  it('places the four corner colors exactly', () => {
    const rows = 10,
      cols = 10;
    const g = generateBlendedHeatmapColors(rows, cols);
    const px = (r: number, c: number) =>
      Array.from(g.slice((r * cols + c) * 3, (r * cols + c) * 3 + 3));
    expect(px(0, 0)).toEqual([0, 0, 0]); // top-left: dark grey
    expect(px(0, cols - 1)).toEqual([106, 0, 255]); // top-right: purple
    expect(px(rows - 1, 0)).toEqual([0, 255, 0]); // bottom-left: green
    expect(px(rows - 1, cols - 1)).toEqual([255, 255, 0]); // bottom-right: yellow
  });

  it('interpolates bilinearly (edge midpoints are channel averages)', () => {
    const g = generateBlendedHeatmapColors(3, 3);
    const px = (r: number, c: number) => Array.from(g.slice((r * 3 + c) * 3, (r * 3 + c) * 3 + 3));
    // top edge midpoint between [0,0,0] and [106,0,255]
    expect(px(0, 1)).toEqual([53, 0, 128]);
    // left edge midpoint between [0,0,0] and [0,255,0]
    expect(px(1, 0)).toEqual([0, 128, 0]);
    // center: average of the four corners
    expect(px(1, 1)).toEqual([Math.round(361 / 4), Math.round(510 / 4), Math.round(255 / 4)]);
  });
});
