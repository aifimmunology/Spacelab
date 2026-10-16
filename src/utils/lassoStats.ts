// Counting what falls inside a lasso, for the lasso panel's charts. Pure and
// allocation-light: both functions are single typed-array passes, cheap enough
// for the main thread even at ~1M cells / 800k points per gene.

import { pointInRing } from '../workers/polygonsProcessing';

// Selected cells per annotation category. `codes[i]` lists the cell indices of
// category i (the cells layer's cellAnnotationsCodes); `selected` holds cell
// indices from the lasso. `labeled` is the selected cells that sit in any
// category — cells in none (a missing label) are in neither count.
export const countSelectedByCategory = (
  codes: Record<number, ArrayLike<number>>,
  nCategories: number,
  selected: ArrayLike<number>,
  nCells: number,
): { counts: number[]; labeled: number } => {
  const isSelected = new Uint8Array(nCells);
  for (let i = 0; i < selected.length; i++) {
    const cell = selected[i];
    if (cell >= 0 && cell < nCells) isSelected[cell] = 1;
  }
  const counts = new Array<number>(nCategories).fill(0);
  let labeled = 0;
  for (let c = 0; c < nCategories; c++) {
    const cells = codes[c];
    if (!cells) continue;
    let n = 0;
    // `| 0`: an index past nCells reads undefined and must count as unselected.
    for (let i = 0; i < cells.length; i++) n += isSelected[cells[i]] | 0;
    counts[c] = n;
    labeled += n;
  }
  return { counts, labeled };
};

// Points of a flat [x0, y0, x1, y1, ...] array inside a flat world-space ring.
// The ring's bounding box rejects most points before the exact test.
export const countPointsInRing = (
  positions: ArrayLike<number>,
  ring: ArrayLike<number>,
): number => {
  if (ring.length < 6) return 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let k = 0; k < ring.length; k += 2) {
    const x = ring[k];
    const y = ring[k + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  let n = 0;
  for (let i = 0; i + 1 < positions.length; i += 2) {
    const x = positions[i];
    const y = positions[i + 1];
    if (x < minX || x > maxX || y < minY || y > maxY) continue;
    if (pointInRing(x, y, ring)) n++;
  }
  return n;
};

// A count taken over `kept` of `total` points, scaled to the whole. Transcript
// points are capped per gene (reservoir sampling), so a lasso count over the
// kept points understates a downsampled gene by total / kept.
export const scaleToTotal = (count: number, kept: number, total: number): number =>
  kept > 0 && total > kept ? Math.round((count * total) / kept) : count;

// The per-cell values of the selected cells, minus any that are missing (NaN or
// infinite), as a tight array. A continuous annotation indexes by cell, like the
// lasso's cell indices, so this is the sample the selection histogram bins.
export const gatherFiniteValues = (
  values: ArrayLike<number>,
  selected: ArrayLike<number>,
): Float32Array => {
  const out = new Float32Array(selected.length);
  let n = 0;
  for (let i = 0; i < selected.length; i++) {
    const v = values[selected[i]];
    if (Number.isFinite(v)) out[n++] = v;
  }
  // slice, not subarray: the result is held in state and should not pin the
  // oversized buffer
  return out.slice(0, n);
};
