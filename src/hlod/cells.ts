// Quadtree-cell lookups; a port of py/src/spacelab/hlod/cells.py.

import { d2xy, xy2d } from './hilbert';
import type { Box, Extent, GeneIndex, RowRange } from './types';

export const DEFAULT_MAX_GAP_ROWS = 32_768; // two chunks

// B[d]: where level d's block starts in a gene's cell_index row; B[Dmax + 1] = S.
export const blockOffsets = (g: number, dmax: number): number[] => {
  const out = [0];
  for (let d = 0; d <= dmax; d++) out.push(out[d] + 4 ** (d + g) + 1);
  return out;
};

export const cellCoord = (v: number, v0: number, size: number, depth: number): number => {
  const n = 2 ** depth;
  return Math.min(Math.max(Math.floor(((v - v0) / size) * n), 0), n - 1);
};

const outside = (box: Box, e: Extent): boolean =>
  box[2] < e.x0 ||
  box[3] < e.y0 ||
  box[0] > e.x0 + e.size ||
  box[1] > e.y0 + e.size ||
  box[0] > box[2] ||
  box[1] > box[3];

// Hilbert indices of every depth-`depth` cell the box touches, ascending. A box
// entirely outside the extent touches none; one partly outside is clamped.
export const cellsInBox = (box: Box, depth: number, extent: Extent): number[] => {
  if (outside(box, extent)) return [];
  const { x0, y0, size } = extent;
  const i0 = cellCoord(box[0], x0, size, depth);
  const i1 = cellCoord(box[2], x0, size, depth);
  const j0 = cellCoord(box[1], y0, size, depth);
  const j1 = cellCoord(box[3], y0, size, depth);
  const out = new Array<number>((i1 - i0 + 1) * (j1 - j0 + 1));
  let k = 0;
  for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) out[k++] = xy2d(depth, i, j);
  return out.sort((a, b) => a - b);
};

// A cell's box in the points' units.
export const cellBox = (c: number, depth: number, extent: Extent): Box => {
  const [i, j] = d2xy(depth, c);
  const s = extent.size / 2 ** depth;
  const x = extent.x0 + i * s;
  const y = extent.y0 + j * s;
  return [x, y, x + s, y + s];
};

export const rangesFor = (index: GeneIndex, d: number, cells: number[]): RowRange[] => {
  const out: RowRange[] = [];
  for (const c of cells) {
    const [start, end] = index.cellRange(d, c);
    if (end > start) out.push({ start, end, cells: [c] });
  }
  return out;
};

// Merges ranges whose gap is <= maxGapRows; each keeps the cells it covers so
// the response can be split back per cell.
export const coalesce = (ranges: RowRange[], maxGapRows = DEFAULT_MAX_GAP_ROWS): RowRange[] => {
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  const out: RowRange[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.start - last.end <= maxGapRows) {
      last.end = Math.max(last.end, r.end);
      last.cells.push(...r.cells);
    } else {
      out.push({ start: r.start, end: r.end, cells: [...r.cells] });
    }
  }
  return out;
};

// The box grown by `frac` of its width/height on each side.
export const expand = (box: Box, frac: number): Box => {
  const w = (box[2] - box[0]) * frac;
  const h = (box[3] - box[1]) * frac;
  return [box[0] - w, box[1] - h, box[2] + w, box[3] + h];
};

export const intersects = (a: Box, b: Box): boolean =>
  a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
