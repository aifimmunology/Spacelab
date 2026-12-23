import { describe, expect, it } from 'vitest';
import { histogramBinIndex } from './functions';
import {
  binPointsInRing,
  cellCodesFor,
  countHistogramSetup,
  countPointsInRing,
  countSelectedByCategory,
  gatherFiniteValues,
  heatmapSquares,
  scaleToTotal,
  summarizeDensity,
} from './lassoStats';

describe('countSelectedByCategory', () => {
  // 10 cells: category 0 = {0,1,2,3}, category 1 = {4,5,6}, cells 7-9 unlabeled.
  const codes = { 0: [0, 1, 2, 3], 1: [4, 5, 6] };

  it('counts the selected cells in each category', () => {
    const { counts, labeled } = countSelectedByCategory(codes, 2, Uint32Array.of(1, 3, 4, 8), 10);
    expect(counts).toEqual([2, 1]);
    expect(labeled).toBe(3); // cell 8 is in no category
  });

  it('gives zeros for an empty selection and for a category with no entry', () => {
    expect(countSelectedByCategory(codes, 3, new Uint32Array(0), 10)).toEqual({
      counts: [0, 0, 0],
      labeled: 0,
    });
  });

  it('counts a category once per cell, whatever order the selection comes in', () => {
    const a = countSelectedByCategory(codes, 2, Uint32Array.of(6, 0, 5, 1), 10);
    expect(a.counts).toEqual([2, 2]);
  });

  it('ignores selected indices outside the cell range', () => {
    const { counts } = countSelectedByCategory(codes, 2, Uint32Array.of(1, 99), 10);
    expect(counts).toEqual([1, 0]);
  });
});

describe('countPointsInRing', () => {
  const square = [0, 0, 10, 0, 10, 10, 0, 10];

  it('counts only the points inside', () => {
    // inside: (5,5) (1,9); outside: (11,5) (5,-1) (20,20)
    const pts = Float32Array.of(5, 5, 11, 5, 1, 9, 5, -1, 20, 20);
    expect(countPointsInRing(pts, square)).toBe(2);
  });

  it('respects a concave ring (the notch is outside)', () => {
    const c = [0, 0, 10, 0, 10, 4, 4, 4, 4, 6, 10, 6, 10, 10, 0, 10];
    expect(countPointsInRing(Float32Array.of(2, 5, 7, 5, 7, 2), c)).toBe(2);
  });

  it('is zero for no points or a degenerate ring', () => {
    expect(countPointsInRing(new Float32Array(0), square)).toBe(0);
    expect(countPointsInRing(Float32Array.of(5, 5), [0, 0, 10, 10])).toBe(0);
  });
});

describe('scaleToTotal', () => {
  it('scales a downsampled count up to the full gene', () => {
    expect(scaleToTotal(100, 800_000, 2_000_000)).toBe(250);
  });
  it('leaves a gene that was not downsampled alone', () => {
    expect(scaleToTotal(100, 5_000, 5_000)).toBe(100);
  });
  it('does not divide by zero when nothing was kept', () => {
    expect(scaleToTotal(0, 0, 0)).toBe(0);
  });
});

describe('gatherFiniteValues', () => {
  const values = Float32Array.of(10, 20, Number.NaN, 40, Number.POSITIVE_INFINITY, 60);

  it('picks the values at the selected cells, in selection order', () => {
    expect(Array.from(gatherFiniteValues(values, Uint32Array.of(0, 1, 5)))).toEqual([10, 20, 60]);
  });

  it('drops missing values instead of binning them', () => {
    expect(Array.from(gatherFiniteValues(values, Uint32Array.of(1, 2, 3, 4)))).toEqual([20, 40]);
  });

  it('is empty for an empty selection or a selection of only missing values', () => {
    expect(gatherFiniteValues(values, new Uint32Array(0)).length).toBe(0);
    expect(gatherFiniteValues(values, Uint32Array.of(2, 4)).length).toBe(0);
  });

  it('returns a tight buffer, not one sized for the whole selection', () => {
    const out = gatherFiniteValues(values, Uint32Array.of(0, 2, 4));
    expect(out.buffer.byteLength).toBe(out.byteLength);
  });
});

describe('binPointsInRing', () => {
  // A 10 x 10 square lasso, 5 squares across: each square is 2 x 2.
  const square = [0, 0, 10, 0, 10, 10, 0, 10];

  it('lays a grid over the lasso and counts the points in each square', () => {
    // two points in the square [0,2) x [0,2), one in [8,10] x [8,10]; one outside the lasso
    const g = binPointsInRing(Float32Array.of(0.5, 0.5, 1.5, 1.9, 9.9, 9.9, 20, 20), square, 5)!;
    expect([g.nx, g.ny, g.size]).toEqual([5, 5, 2]);
    expect(g.counts[0]).toBe(2);
    expect(g.counts[4 * 5 + 4]).toBe(1);
    expect(g.counts.reduce((a, b) => a + b, 0)).toBe(3);
    expect(g.inside.every((v) => v === 1)).toBe(true);
  });

  it('counts a point exactly on the far edge in the last square, not off the grid', () => {
    const g = binPointsInRing(Float32Array.of(10, 10), square, 5)!;
    expect(g.counts[4 * 5 + 4]).toBe(1);
  });

  it('ignores squares whose centre is outside a non-rectangular lasso', () => {
    // a triangle: the lower-left half of the square
    const tri = [0, 0, 10, 0, 0, 10];
    const g = binPointsInRing(Float32Array.of(0.5, 0.5, 9.5, 9.5), tri, 5)!;
    expect(g.inside[0]).toBe(1); // bottom-left square is inside
    expect(g.inside[4 * 5 + 4]).toBe(0); // top-right square is outside
    expect(g.counts[0]).toBe(1);
    expect(g.counts.reduce((a, b) => a + b, 0)).toBe(1); // the point in the outside square is dropped
  });

  it('sizes the squares by the longer side, so any lasso gets about `across` squares', () => {
    const wide = [0, 0, 100, 0, 100, 20, 0, 20];
    const g = binPointsInRing(new Float32Array(0), wide, 10)!;
    expect(g.size).toBe(10);
    expect([g.nx, g.ny]).toEqual([10, 2]);
  });

  it('gives nothing for a degenerate lasso', () => {
    expect(binPointsInRing(Float32Array.of(1, 1), [0, 0, 10, 10], 5)).toBeNull();
    expect(binPointsInRing(Float32Array.of(1, 1), [0, 0, 5, 0, 10, 0], 5)).toBeNull(); // no area
    expect(binPointsInRing(Float32Array.of(1, 1), [0, 0, 10, 0, Number.NaN, 10], 5)).toBeNull();
  });
});

describe('summarizeDensity', () => {
  const square = [0, 0, 4, 0, 4, 4, 0, 4];
  const grid = () =>
    binPointsInRing(Float32Array.of(0.5, 0.5, 0.6, 0.6, 0.7, 0.7, 3.5, 3.5), square, 2)!;

  it('covers the squares inside the lasso, empty ones included, with a local range', () => {
    const s = summarizeDensity(grid(), 1);
    expect(s.squares.length).toBe(4);
    expect(Array.from(s.values).sort()).toEqual([0, 0, 1, 3]);
    expect([s.min, s.max, s.nonEmpty]).toEqual([0, 3, 2]);
  });

  it('scales the counts of a downsampled gene, leaving the empty count at zero', () => {
    const s = summarizeDensity(grid(), 2.5);
    expect(Array.from(s.values).sort((a, b) => a - b)).toEqual([0, 0, 2.5, 7.5]);
    expect(s.max).toBe(7.5);
    expect(s.nonEmpty).toBe(2);
  });
});

describe('heatmapSquares', () => {
  // 4 x 4 lasso, 2 squares across: square (0,0) holds 2 points, (1,1) holds 1, the other two none.
  const square = [0, 0, 4, 0, 4, 4, 0, 4];
  const grid = binPointsInRing(Float32Array.of(0.5, 0.5, 0.6, 0.6, 3.5, 3.5), square, 2)!;
  const summary = summarizeDensity(grid, 1);
  const squares = heatmapSquares(grid, summary);

  it('draws every square inside the lasso, empty ones included, as quads of the right size and place', () => {
    expect(squares.length).toBe(4);
    expect(squares[0].polygon[0]).toEqual([0, 0]); // square (0,0): [0,2) x [0,2)
    expect(squares[0].polygon[2]).toEqual([2, 2]);
    expect(squares[3].polygon[0]).toEqual([2, 2]); // square (1,1)
  });

  it('gives squares with no points the darkest colour of the scale, not nothing', () => {
    const empty = [squares[1], squares[2]]; // (1,0) and (0,1)
    for (const sq of empty) expect(sq.color.slice(0, 3)).toEqual([68, 1, 84]); // viridis purple
  });

  it('colours the rest along the local range, the busiest square at the top of the scale', () => {
    expect(squares[0].color.slice(0, 3)).toEqual([224, 227, 30]); // 2 of [0, 2]: viridis yellow
    expect(squares[3].color.slice(0, 3)).toEqual([38, 130, 142]); // 1 of [0, 2]: the middle stop
  });

  it('is fully opaque by default, and takes another opacity when asked', () => {
    expect(new Set(squares.map((q) => q.color[3]))).toEqual(new Set([255]));
    expect(heatmapSquares(grid, summary, undefined, 100)[0].color[3]).toBe(100);
  });

  it('draws the squares of a lasso that is not a rectangle only where the lasso is', () => {
    // An L: the 4 x 4 box minus its top-right 2 x 2 corner, so three of the four square
    // centres, (1,1), (3,1) and (1,3), are inside and (3,3) is not.
    const ell = [0, 0, 4, 0, 4, 2, 2, 2, 2, 4, 0, 4];
    const l = binPointsInRing(Float32Array.of(0.5, 0.5), ell, 2)!;
    const drawn = heatmapSquares(l, summarizeDensity(l, 1));
    expect(drawn.length).toBe(3);
    expect(drawn.some((q) => q.polygon[0][0] === 2 && q.polygon[0][1] === 2)).toBe(false);
  });
});

describe('histogram bins for whole-number counts', () => {
  it('gives each level its own bin when there are few', () => {
    expect(countHistogramSetup(0, 12, true)).toEqual({ bins: 13, range: [0, 12] });
  });

  it('uses whole-number widths for wide ranges, with the range extended to fit', () => {
    // 0..58 is 59 levels; 40 bins would be 1.45 wide. Width 2 -> 30 bins over [0, 60].
    expect(countHistogramSetup(0, 58, true)).toEqual({ bins: 30, range: [0, 60] });
  });

  it('falls back to the maximum over [min, max] for fractional or single-level data', () => {
    expect(countHistogramSetup(0, 12.5, true)).toEqual({ bins: 40, range: [0, 12.5] });
    expect(countHistogramSetup(0, 12, false)).toEqual({ bins: 40, range: [0, 12] });
    expect(countHistogramSetup(5, 5, true)).toEqual({ bins: 40, range: [5, 5] });
  });

  it('puts every whole-number count in exactly the bin it belongs to, for any range', () => {
    for (const min of [0, 1, 3]) {
      for (let max = min + 1; max <= min + 400; max++) {
        const { bins, range } = countHistogramSetup(min, max, true);
        const levels = max - min + 1;
        const width = bins === levels ? 1 : Math.ceil(levels / 40);
        for (let v = min; v <= max; v++) {
          const expected = Math.min(bins - 1, Math.floor((v - min) / width));
          expect(histogramBinIndex(v, range[0], range[1], bins)).toBe(expected);
        }
      }
    }
  });
});

describe('histogramBinIndex', () => {
  it('clamps to the ends and keeps edge values out of the lower bin', () => {
    expect(histogramBinIndex(-5, 0, 10, 5)).toBe(0);
    expect(histogramBinIndex(10, 0, 10, 5)).toBe(4);
    expect(histogramBinIndex(2, 0, 10, 5)).toBe(1); // exactly on an edge goes up
    expect(histogramBinIndex(2, 0, 60, 30)).toBe(1); // 2/60*30 is just under 1 in floating point
  });
});

describe('cellCodesFor', () => {
  it("gives each cell its category's code and -1 to the rest", () => {
    const { cellCodes, outOfRange } = cellCodesFor({ 0: [0, 2], 1: [3] }, 2, 5);
    expect(Array.from(cellCodes)).toEqual([0, -1, 0, 1, -1]);
    expect(outOfRange).toBe(false);
  });

  it('flags labels that do not index these cells', () => {
    expect(cellCodesFor({ 0: [0, 9] }, 1, 5).outOfRange).toBe(true);
    expect(cellCodesFor({ 0: [0, 1], 1: [1, 2] }, 2, 3).outOfRange).toBe(true);
  });
});
