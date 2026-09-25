import { describe, it, expect } from 'vitest';
import { csrColumns, type CsrMatrix } from './csrColumns';

// Dense row-major -> CSR, the way scipy stores anndata X.
const toCsr = (dense: number[][]): CsrMatrix => {
  const indptr = [0];
  const indices: number[] = [];
  const data: number[] = [];
  for (const row of dense) {
    row.forEach((v, c) => {
      if (v !== 0) {
        indices.push(c);
        data.push(v);
      }
    });
    indptr.push(indices.length);
  }
  return {
    indptr: Int32Array.from(indptr),
    indices: Int32Array.from(indices),
    data: Float32Array.from(data),
    nRows: dense.length,
    nCols: dense[0].length,
  };
};

const dense = [
  [0, 1, 0, 4],
  [2, 0, 0, 0],
  [0, 3, 5, 0],
];

describe('csrColumns', () => {
  it('matches the dense column slice, zeros included', () => {
    const m = toCsr(dense);
    const [c1, c3, c0] = csrColumns(m, [1, 3, 0]);
    expect(Array.from(c1)).toEqual([1, 0, 3]);
    expect(Array.from(c3)).toEqual([4, 0, 0]);
    expect(Array.from(c0)).toEqual([0, 2, 0]);
  });

  it('gives an all-zero column for a gene with no counts', () => {
    const m = toCsr([
      [1, 0],
      [2, 0],
    ]);
    expect(Array.from(csrColumns(m, [1])[0])).toEqual([0, 0]);
  });

  it('fills a column requested twice in both slots', () => {
    const [a, b] = csrColumns(toCsr(dense), [2, 2]);
    expect(Array.from(a)).toEqual([0, 0, 5]);
    expect(Array.from(b)).toEqual([0, 0, 5]);
  });

  it('sums duplicate entries like scipy', () => {
    const m: CsrMatrix = {
      indptr: Int32Array.from([0, 2]),
      indices: Int32Array.from([0, 0]),
      data: Float32Array.from([1, 2]),
      nRows: 1,
      nCols: 1,
    };
    expect(Array.from(csrColumns(m, [0])[0])).toEqual([3]);
  });

  it('returns zeros for an out-of-range column rather than reading garbage', () => {
    expect(Array.from(csrColumns(toCsr(dense), [9])[0])).toEqual([0, 0, 0]);
  });
});
