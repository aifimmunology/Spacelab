// Per-cell gene score = weighted mean of the selected genes' per-cell
// expression: score(cell) = Σ(wᵢ·exprᵢ) / Σ(wᵢ). Shared by both loader modules
// (allen cells/X dense columns, SpatialData dense or CSC columns) so the "Scores" view
// means the same thing whichever format a tissue is stored in.
// - Per cell, non-finite expression entries are skipped (their weight excluded
//   from that cell's denominator) so NaNs don't poison a cell.
// - A cell with no finite contributions is left as NaN (rendered grey by viridis).
// - With `useZScore`, each gene is standardized across cells (subtract its mean,
//   divide by its population std) BEFORE the weighted average, so genes on
//   different expression scales contribute comparably. Zero-variance genes
//   contribute 0 (their std is treated as 1 to avoid /0).

export interface CellScoreAccumulator {
  add: (values: ArrayLike<number>, weight: number) => void;
  result: () => { scoreValues: Float32Array; scoreRange: [number, number] };
}

// Columns are added one at a time so a caller can fetch-and-fold without
// holding every gene's column at once.
export const createCellScoreAccumulator = (useZScore: boolean): CellScoreAccumulator => {
  let nCells = 0;
  let weightedSum: Float64Array | null = null;
  let weightTotal: Float64Array | null = null;

  const add = (values: ArrayLike<number>, weight: number) => {
    if (!weightedSum) {
      nCells = values.length;
      weightedSum = new Float64Array(nCells);
      weightTotal = new Float64Array(nCells);
    }

    let mean = 0;
    let std = 1;
    if (useZScore) {
      let sum = 0;
      let sumSq = 0;
      let count = 0;
      for (let i = 0; i < nCells; i++) {
        const v = values[i];
        if (Number.isFinite(v)) {
          sum += v;
          sumSq += v * v;
          count += 1;
        }
      }
      if (count > 0) {
        mean = sum / count;
        const variance = sumSq / count - mean * mean;
        std = variance > 0 ? Math.sqrt(variance) : 1;
      }
    }

    for (let i = 0; i < nCells; i++) {
      const v = values[i];
      if (Number.isFinite(v)) {
        const contribution = useZScore ? (v - mean) / std : v;
        weightedSum![i] += weight * contribution;
        weightTotal![i] += weight;
      }
    }
  };

  const result = () => {
    const scoreValues = new Float32Array(nCells);
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < nCells; i++) {
      const denom = weightTotal![i];
      const score = denom > 0 ? weightedSum![i] / denom : NaN;
      scoreValues[i] = score;
      if (Number.isFinite(score)) {
        if (score < min) min = score;
        if (score > max) max = score;
      }
    }
    return { scoreValues, scoreRange: (min <= max ? [min, max] : [0, 1]) as [number, number] };
  };

  return { add, result };
};

// [min, max] over the finite entries, or null when there are none.
export const finiteRange = (values: ArrayLike<number>): [number, number] | null => {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (Number.isFinite(v)) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  return min <= max ? [min, max] : null;
};

// Resolves requested genes against the matrix's gene list. Genes absent from it
// are dropped entirely (reported in `missingGenes`) and never contribute; a
// non-finite weight defaults to 1.0.
export const resolveScoreGenes = (
  names: string[],
  genes: string[],
  weights: Record<string, number>,
): { resolved: { col: number; weight: number }[]; missingGenes: string[] } => {
  const missingGenes: string[] = [];
  const resolved: { col: number; weight: number }[] = [];
  for (const gene of genes) {
    const col = names.indexOf(gene);
    if (col === -1) {
      missingGenes.push(gene);
      continue;
    }
    const w = weights[gene];
    resolved.push({ col, weight: Number.isFinite(w) ? w : 1.0 });
  }
  return { resolved, missingGenes };
};
