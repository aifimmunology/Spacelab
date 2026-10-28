// "Paired" (blended two-gene view) input computed from a gene's transcript points.
// The allen format ships a prep-time 10 µm density CSR (transcripts/density/
// gene); a SpatialData store has only the points, so the same two outputs
// BlendedHeatmap.tsx derives from that CSR are built here instead:
//   polygons — one closed square (5 vertices, 10 uint32s) per non-empty tile,
//              row-major, in world (image pixel) space
//   counts   — dense per-tile bins, 0 = empty, else normalized count + 1
// TranscriptsLayer walks two genes' `counts` in lockstep, so the grid is sized
// by the IMAGE, not by a gene's own extent — every gene gets the same tiling.

import { normalizeCountsToBins } from '../components/BlendedHeatmap';

export interface DensityGrid {
  rows: number;
  cols: number;
  tilePx: number; // tile edge in world pixels
}

export const densityGrid = (
  imageWidthPx: number,
  imageHeightPx: number,
  tileUnits: number, // tile edge in the points' units (µm), = the paired bin size
  pxPerUnit: number,
): DensityGrid => {
  const tilePx = tileUnits * pxPerUnit;
  return {
    rows: Math.max(1, Math.ceil(imageHeightPx / tilePx)),
    cols: Math.max(1, Math.ceil(imageWidthPx / tilePx)),
    tilePx,
  };
};

// Raw per-tile counts for flat [x0, y0, x1, y1, …] world positions. Points
// outside the image are dropped rather than clamped into edge tiles.
export const binPoints = (positions: ArrayLike<number>, grid: DensityGrid): Uint32Array => {
  const counts = new Uint32Array(grid.rows * grid.cols);
  for (let i = 0; i + 1 < positions.length; i += 2) {
    const c = Math.floor(positions[i] / grid.tilePx);
    const r = Math.floor(positions[i + 1] / grid.tilePx);
    if (c < 0 || r < 0 || c >= grid.cols || r >= grid.rows) continue;
    counts[r * grid.cols + c]++;
  }
  return counts;
};

export const blendedHeatmapFromCounts = (
  raw: Uint32Array,
  grid: DensityGrid,
  capMax: number,
  targetMax: number,
): { polygons: Uint32Array; counts: Uint8Array } => {
  let nonEmpty = 0;
  for (let i = 0; i < raw.length; i++) if (raw[i] > 0) nonEmpty++;

  const sparse = new Uint32Array(nonEmpty);
  const polygons = new Uint32Array(nonEmpty * 10);
  let k = 0;
  for (let r = 0; r < grid.rows; r++) {
    const y1 = r * grid.tilePx;
    const y2 = y1 + grid.tilePx;
    for (let c = 0; c < grid.cols; c++) {
      const n = raw[r * grid.cols + c];
      if (n === 0) continue;
      const x1 = c * grid.tilePx;
      const x2 = x1 + grid.tilePx;
      polygons.set([x1, y1, x2, y1, x2, y2, x1, y2, x1, y1], k * 10);
      sparse[k++] = n;
    }
  }

  const normalized = normalizeCountsToBins(sparse, targetMax, capMax);
  const counts = new Uint8Array(raw.length);
  k = 0;
  for (let i = 0; i < raw.length; i++) if (raw[i] > 0) counts[i] = normalized[k++] + 1;
  return { polygons, counts };
};
