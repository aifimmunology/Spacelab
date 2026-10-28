import { describe, it, expect } from 'vitest';
import { colorsFromCategories, colorsFromPacked, POINT_ALPHA } from './umapProcessing';

describe('colorsFromPacked', () => {
  it('expands RGB to RGBA and greys cells past the end', () => {
    const out = colorsFromPacked(new Uint8Array([1, 2, 3, 4, 5, 6]), 3);
    expect(Array.from(out)).toEqual([
      1,
      2,
      3,
      POINT_ALPHA,
      4,
      5,
      6,
      POINT_ALPHA,
      128,
      128,
      128,
      POINT_ALPHA,
    ]);
  });
});

describe('colorsFromCategories', () => {
  it('colors members, leaves unlabeled transparent and hides alpha-0 categories', () => {
    const { colors, categoryOf } = colorsFromCategories(
      { 0: [0, 3], 1: [1] },
      { 0: [10, 20, 30, 200], 1: [40, 50, 60, 0] },
      5,
    );
    expect(Array.from(colors.slice(0, 4))).toEqual([10, 20, 30, 200]);
    expect(Array.from(colors.slice(12, 16))).toEqual([10, 20, 30, 200]);
    expect(colors[7]).toBe(0); // hidden category
    expect(colors[11]).toBe(0); // cell 2: no category
    expect(Array.from(categoryOf)).toEqual([0, -1, -1, 0, -1]);
  });

  it('ignores cells beyond nPoints', () => {
    const { categoryOf } = colorsFromCategories({ 0: [0, 9] }, { 0: [1, 1, 1, 200] }, 2);
    expect(Array.from(categoryOf)).toEqual([0, -1]);
  });
});
