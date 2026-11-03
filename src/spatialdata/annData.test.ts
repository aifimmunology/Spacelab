import { describe, it, expect } from 'vitest';
import { MAX_PLOTTABLE_CATEGORIES } from '../config/constants';
import { UNLABELED_CELL_CODE } from '../utils/functions';
import { normalizeCategorical, toNumbers, valuesToCategorical } from './annData';

describe('normalizeCategorical', () => {
  it('passes valid codes through', () => {
    const col = normalizeCategorical(['a', 'b'], Int8Array.from([1, 0, 1]));
    expect(col).toEqual({
      kind: 'categorical',
      categories: ['a', 'b'],
      codes: Uint8Array.from([1, 0, 1]),
    });
  });

  it('marks missing (-1) and out-of-range codes unlabeled, adding no category', () => {
    const col = normalizeCategorical(['a', 'b'], Int8Array.from([0, -1, 1, 7]));
    expect(col.kind === 'categorical' && col.categories).toEqual(['a', 'b']);
    expect(col.kind === 'categorical' && Array.from(col.codes)).toEqual([
      0,
      UNLABELED_CELL_CODE,
      1,
      UNLABELED_CELL_CODE,
    ]);
  });

  it('returns every stored category, leaving the plot limit to the cells layer', () => {
    const cats = Array.from({ length: MAX_PLOTTABLE_CATEGORIES + 1 }, (_, i) => `c${i}`);
    const col = normalizeCategorical(cats, [0]);
    expect(col.kind === 'categorical' && col.categories.length).toBe(MAX_PLOTTABLE_CATEGORIES + 1);
  });
});

describe('valuesToCategorical', () => {
  it('builds sorted categories from strings, independent of cell order', () => {
    const col = valuesToCategorical(['nucleus', 'boundary', 'nucleus', 'interior']);
    expect(col.kind === 'categorical' && col.categories).toEqual([
      'boundary',
      'interior',
      'nucleus',
    ]);
    expect(col.kind === 'categorical' && Array.from(col.codes)).toEqual([2, 0, 2, 1]);
  });

  it('sorts numerically-named categories naturally', () => {
    const col = valuesToCategorical(['10', '9', '1']);
    expect(col.kind === 'categorical' && col.categories).toEqual(['1', '9', '10']);
  });

  it('marks masked and empty entries unlabeled', () => {
    const col = valuesToCategorical(['a', '', 'b'], [false, false, true]);
    expect(col.kind === 'categorical' && col.categories).toEqual(['a']);
    expect(col.kind === 'categorical' && Array.from(col.codes)).toEqual([
      0,
      UNLABELED_CELL_CODE,
      UNLABELED_CELL_CODE,
    ]);
  });

  it('turns booleans into false/true categories', () => {
    const col = valuesToCategorical([true, false, true]);
    expect(col.kind === 'categorical' && col.categories).toEqual(['false', 'true']);
  });

  it('stops one past the plot limit instead of categorizing every distinct value', () => {
    const ids = Array.from({ length: 200_000 }, (_, i) => `cell-${i}`);
    const col = valuesToCategorical(ids);
    expect(col.kind === 'categorical' && col.categories.length).toBe(MAX_PLOTTABLE_CATEGORIES + 1);
  });

  it('keeps a column at exactly the limit', () => {
    const ids = Array.from({ length: MAX_PLOTTABLE_CATEGORIES }, (_, i) => `g${i}`);
    const col = valuesToCategorical([...ids, ...ids]);
    expect(col.kind === 'categorical' && col.categories.length).toBe(MAX_PLOTTABLE_CATEGORIES);
    expect(col.kind === 'categorical' && col.codes.length).toBe(2 * MAX_PLOTTABLE_CATEGORIES);
  });
});

describe('toNumbers', () => {
  it('converts int64 (BigInt) columns to plain numbers', () => {
    expect(Array.from(toNumbers(BigInt64Array.from([1n, 42n])))).toEqual([1, 42]);
  });

  it('keeps float columns as-is', () => {
    const data = Float64Array.from([0.1, 2.5]);
    expect(toNumbers(data)).toBe(data);
  });

  it('masks nullable entries to NaN', () => {
    const out = Array.from(toNumbers(Int32Array.from([1, 2, 3]), [false, true, false]));
    expect(out[0]).toBe(1);
    expect(out[1]).toBeNaN();
    expect(out[2]).toBe(3);
  });
});
