// Gene columns out of a CSR expression matrix (tables/<table>/X). The cells
// layer wants a dense, cell-indexed column per gene, but CSR is row-major, so a
// column touches every row. Rather than keep a transposed copy (doubling the
// matrix's memory), every request is one pass over the nonzeros that fills all
// requested columns at once — ~10M entries, tens of ms, for a 200k-cell panel.

export interface CsrMatrix {
  indptr: ArrayLike<number>; // nRows + 1
  indices: ArrayLike<number>; // column of each nonzero
  data: ArrayLike<number>;
  nRows: number;
  nCols: number;
}

// Dense float32 columns for `cols`, in request order. Implicit entries are 0.
// Duplicate (row, col) entries are summed, matching scipy's semantics.
export const csrColumns = (m: CsrMatrix, cols: number[]): Float32Array[] => {
  const out = cols.map(() => new Float32Array(m.nRows));
  // A column requested twice is filled once, into its first slot, then copied.
  const slotOf = new Int32Array(m.nCols).fill(-1);
  cols.forEach((c, s) => {
    if (c >= 0 && c < m.nCols && slotOf[c] === -1) slotOf[c] = s;
  });

  const { indptr, indices, data } = m;
  for (let r = 0; r < m.nRows; r++) {
    for (let k = indptr[r]; k < indptr[r + 1]; k++) {
      const s = slotOf[indices[k]];
      if (s >= 0) out[s][r] += data[k];
    }
  }
  cols.forEach((c, s) => {
    if (c >= 0 && c < m.nCols && slotOf[c] !== s) out[s].set(out[slotOf[c]]);
  });
  return out;
};
