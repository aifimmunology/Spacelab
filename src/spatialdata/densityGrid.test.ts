import { describe, it, expect } from 'vitest';
import { binPoints, blendedHeatmapFromCounts, densityGrid } from './densityGrid';

describe('densityGrid', () => {
  it('tiles the whole image in world pixels', () => {
    // 30 µm tiles at 2 px/µm = 60 px; 130x100 px image -> 3 cols x 2 rows
    expect(densityGrid(130, 100, 30, 2)).toEqual({ rows: 2, cols: 3, tilePx: 60 });
  });
});

describe('binPoints', () => {
  const grid = { rows: 2, cols: 2, tilePx: 10 };

  it('counts points per tile, row-major', () => {
    const counts = binPoints([1, 1, 2, 2, 15, 1, 1, 15], grid);
    expect(Array.from(counts)).toEqual([2, 1, 1, 0]);
  });

  it('drops points outside the image', () => {
    expect(Array.from(binPoints([-1, 5, 25, 5, 5, 25], grid))).toEqual([0, 0, 0, 0]);
  });
});

describe('blendedHeatmapFromCounts', () => {
  const grid = { rows: 2, cols: 2, tilePx: 10 };

  it('emits one closed square per non-empty tile, in tile order', () => {
    const { polygons } = blendedHeatmapFromCounts(Uint32Array.from([0, 3, 1, 0]), grid, 100, 24);
    const square = (x: number, y: number) => [x, y, x + 10, y, x + 10, y + 10, x, y + 10, x, y];
    expect(polygons.length).toBe(20);
    expect(Array.from(polygons.subarray(0, 10))).toEqual(square(10, 0)); // tile (row 0, col 1)
    expect(Array.from(polygons.subarray(10, 20))).toEqual(square(0, 10)); // tile (row 1, col 0)
  });

  it('marks empty tiles 0 and non-empty ones normalized + 1', () => {
    const { counts } = blendedHeatmapFromCounts(Uint32Array.from([0, 3, 1, 0]), grid, 100, 24);
    expect(counts[0]).toBe(0);
    expect(counts[3]).toBe(0);
    expect(counts[2]).toBe(1); // the min bins to 0
    expect(counts[1]).toBe(25); // the max bins to targetMax
  });

  it('keeps two genes aligned tile for tile', () => {
    const a = blendedHeatmapFromCounts(Uint32Array.from([1, 0, 0, 0]), grid, 100, 24);
    const b = blendedHeatmapFromCounts(Uint32Array.from([0, 0, 0, 5]), grid, 100, 24);
    expect(a.counts.length).toBe(b.counts.length);
  });
});
