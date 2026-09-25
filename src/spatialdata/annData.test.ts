import { describe, it, expect } from 'vitest';
import {
  MAX_CATEGORIES,
  MISSING_CATEGORY,
  normalizeCategorical,
  toNumbers,
  valuesToCategorical,
} from './annData';

describe('normalizeCategorical', () => {
  it('passes valid codes through', () => {
    const col = normalizeCategorical(['a', 'b'], Int8Array.from([1, 0, 1]));
    expect(col).toEqual({
      kind: 'categorical',
      categories: ['a', 'b'],
      codes: Uint8Array.from([1, 0, 1]),
    });
  });

  it('sends missing (-1) codes to a trailing NA category', () => {
    const col = normalizeCategorical(['a', 'b'], Int8Array.from([0, -1, 1]));
    expect(col.kind === 'categorical' && col.categories).toEqual(['a', 'b', MISSING_CATEGORY]);
    expect(col.kind === 'categorical' && Array.from(col.codes)).toEqual([0, 2, 1]);
  });

  it('refuses more categories than the codes can hold', () => {
    const cats = Array.from({ length: MAX_CATEGORIES + 1 }, (_, i) => `c${i}`);
    expect(() => normalizeCategorical(cats, [0])).toThrow(/too many/);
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

  it('treats masked and empty entries as missing', () => {
    const col = valuesToCategorical(['a', '', 'b'], [false, false, true]);
    expect(col.kind === 'categorical' && col.categories).toEqual(['a', MISSING_CATEGORY]);
    expect(col.kind === 'categorical' && Array.from(col.codes)).toEqual([0, 1, 1]);
  });

  it('turns booleans into false/true categories', () => {
    const col = valuesToCategorical([true, false, true]);
    expect(col.kind === 'categorical' && col.categories).toEqual(['false', 'true']);
  });

  it('stops at the category limit instead of building a huge legend', () => {
    const ids = Array.from({ length: MAX_CATEGORIES + 5 }, (_, i) => `cell-${i}`);
    expect(() => valuesToCategorical(ids)).toThrow(/too many/);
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
