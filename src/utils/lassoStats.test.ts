import { describe, expect, it } from 'vitest';
import {
  countPointsInRing,
  countSelectedByCategory,
  gatherFiniteValues,
  scaleToTotal,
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
