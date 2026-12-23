// Counting what falls inside a lasso, for the lasso panel's charts. Pure and
// allocation-light: both functions are single typed-array passes, cheap enough
// for the main thread even at ~1M cells / 800k points per gene.

import { pointInRing } from '../workers/polygonsProcessing';
import { valueToScale, VIRIDIS_STOPS } from './functions';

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

// Each cell's category code (-1 for none): the inverse of the cells layer's
// cellAnnotationsCodes, in one pass. `outOfRange` says some category lists a cell
// past nCells, or more cells than there are: the labels belong to another
// segmentation and do not index these cells.
export const cellCodesFor = (
  codes: Record<number, ArrayLike<number>>,
  nCategories: number,
  nCells: number,
): { cellCodes: Int32Array; outOfRange: boolean } => {
  const cellCodes = new Int32Array(nCells).fill(-1);
  let outOfRange = false;
  let annotated = 0;
  for (let c = 0; c < nCategories; c++) {
    const cells = codes[c];
    if (!cells) continue;
    annotated += cells.length;
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      if (cell >= 0 && cell < nCells) cellCodes[cell] = c;
      else outOfRange = true;
    }
  }
  return { cellCodes, outOfRange: outOfRange || annotated > nCells };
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

// --- Localized expression density map ---------------------------------------------
// A gene's transcript points, binned into a grid of squares laid over the lasso. Each
// square holds how many of the gene's points fall in it; squares whose centre is
// outside the lasso are ignored, so the density map follows the lasso's shape.

// Squares along the lasso's longer side: coarse enough that a square holds a readable
// count, fine enough to show structure. The square size follows the lasso, so a small
// lasso gets small squares and a whole-tissue lasso gets large ones.
export const HEATMAP_SQUARES_ACROSS = 64;

export interface DensityGrid {
  size: number; // side of a square, in world units
  minX: number;
  minY: number;
  nx: number;
  ny: number;
  counts: Uint32Array; // points per square, row-major (iy * nx + ix)
  inside: Uint8Array; // 1 where the square's centre is inside the lasso
}

export const binPointsInRing = (
  points: ArrayLike<number>,
  ring: ArrayLike<number>,
  across = HEATMAP_SQUARES_ACROSS,
): DensityGrid | null => {
  if (ring.length < 6) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let k = 0; k < ring.length; k += 2) {
    const x = ring[k];
    const y = ring[k + 1];
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const w = maxX - minX;
  const h = maxY - minY;
  if (!(w > 0) || !(h > 0)) return null;

  const size = Math.max(w, h) / across;
  const nx = Math.max(1, Math.ceil(w / size));
  const ny = Math.max(1, Math.ceil(h / size));
  const inside = new Uint8Array(nx * ny);
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      if (pointInRing(minX + (ix + 0.5) * size, minY + (iy + 0.5) * size, ring)) {
        inside[iy * nx + ix] = 1;
      }
    }
  }

  const counts = new Uint32Array(nx * ny);
  for (let i = 0; i + 1 < points.length; i += 2) {
    const x = points[i];
    const y = points[i + 1];
    if (x < minX || x > maxX || y < minY || y > maxY) continue;
    const ix = Math.min(nx - 1, Math.floor((x - minX) / size));
    const iy = Math.min(ny - 1, Math.floor((y - minY) / size));
    const b = iy * nx + ix;
    if (inside[b]) counts[b]++;
  }
  return { size, minX, minY, nx, ny, counts, inside };
};

export interface DensitySummary {
  squares: Uint32Array; // indices (into the grid) of the squares inside the lasso
  values: Float32Array; // their counts, times `scale`, aligned with `squares`
  min: number;
  max: number;
  nonEmpty: number; // squares holding at least one point
}

// The squares inside the lasso and their values. `scale` lifts the counts of a gene
// that was downsampled for display back to the whole gene (1 when it was not), so the
// values may then be fractional. min/max are over the squares inside the lasso, empty
// ones included: the colour scale is local to the lasso, not the tissue's.
export const summarizeDensity = (grid: DensityGrid, scale: number): DensitySummary => {
  let n = 0;
  for (let b = 0; b < grid.inside.length; b++) n += grid.inside[b];
  const squares = new Uint32Array(n);
  const values = new Float32Array(n);
  let min = Infinity;
  let max = -Infinity;
  let nonEmpty = 0;
  let k = 0;
  for (let b = 0; b < grid.inside.length; b++) {
    if (!grid.inside[b]) continue;
    const v = grid.counts[b] * scale;
    squares[k] = b;
    values[k] = v;
    if (v < min) min = v;
    if (v > max) max = v;
    if (grid.counts[b] > 0) nonEmpty++;
    k++;
  }
  return { squares, values, min: n ? min : 0, max: n ? max : 0, nonEmpty };
};

export interface HeatmapSquare {
  polygon: [number, number][];
  color: [number, number, number, number];
}

// The coloured squares to draw: every square inside the lasso, opaque. A square with no
// points takes the scale's lowest colour like any other low value; leaving empty ones
// out would hide how thinly a lowly expressed gene is spread, which is exactly the
// contrast the density map is for.
export const heatmapSquares = (
  grid: DensityGrid,
  summary: DensitySummary,
  stops: [number, number, number][] = VIRIDIS_STOPS,
  alpha = 255,
): HeatmapSquare[] => {
  const out: HeatmapSquare[] = [];
  for (let k = 0; k < summary.squares.length; k++) {
    const b = summary.squares[k];
    const ix = b % grid.nx;
    const iy = Math.floor(b / grid.nx);
    const x0 = grid.minX + ix * grid.size;
    const y0 = grid.minY + iy * grid.size;
    const [r, g, bl] = valueToScale(summary.values[k], summary.min, summary.max, stops);
    out.push({
      polygon: [
        [x0, y0],
        [x0 + grid.size, y0],
        [x0 + grid.size, y0 + grid.size],
        [x0, y0 + grid.size],
      ],
      color: [r, g, bl, alpha],
    });
  }
  return out;
};

// Histogram bins and bin range for the squares' counts. Whole-number counts get bins a
// whole number of levels wide (one level per bin up to `maxBins` levels, then the
// smallest whole width that fits), so a bar is exactly "squares with N transcripts"
// instead of the aliased comb that 40 fractional-width bins make of integer data. When
// the width is above 1 the bins run slightly past the data's maximum, so `range` is
// wider than [min, max]. Fractional (scaled-up) values just use `maxBins` over [min, max].
export const countHistogramSetup = (
  min: number,
  max: number,
  wholeNumbers: boolean,
  maxBins = 40,
): { bins: number; range: [number, number] } => {
  if (wholeNumbers && Number.isInteger(min) && Number.isInteger(max) && max > min) {
    const levels = max - min + 1;
    const width = Math.ceil(levels / maxBins);
    const bins = Math.ceil(levels / width);
    return { bins, range: width === 1 ? [min, max] : [min, min + bins * width] };
  }
  return { bins: maxBins, range: [min, max] };
};
