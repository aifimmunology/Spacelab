import { cellBox, cellsInBox } from './cells';
import type { Box, Extent, GeneIndex } from './types';

// Share of the cell's area the box covers.
export const coverage = (cell: Box, box: Box): number => {
  const w = Math.min(cell[2], box[2]) - Math.max(cell[0], box[0]);
  const h = Math.min(cell[3], box[3]) - Math.max(cell[1], box[1]);
  return w > 0 && h > 0 ? (w * h) / ((cell[2] - cell[0]) * (cell[3] - cell[1])) : 0;
};

// The deepest level whose in-view rows, summed over levels 0..D, stay within
// Pmax. A cell's rows count in proportion to how much of it the view covers:
// shallow levels are indexed coarsely (a level-0 cell is a quarter of the
// extent), so counting whole cells would hold the depth at 0 however far the
// view zooms in. Counts come from the index, so this costs no network.
// Level 0 is always drawn, even when it alone exceeds Pmax.
export const chooseDepth = (
  viewBox: Box,
  index: GeneIndex,
  extent: Extent,
  Pmax: number,
): { D: number; counts: number[] } => {
  const counts: number[] = [];
  let total = 0;
  for (let d = 0; d <= index.Dmax; d++) {
    const depth = d + index.g;
    let n = 0;
    for (const c of cellsInBox(viewBox, depth, extent)) {
      const rows = index.cellCount(d, c);
      if (rows) n += rows * coverage(cellBox(c, depth, extent), viewBox);
    }
    n = Math.round(n);
    if (total + n > Pmax && d > 0) return { D: d - 1, counts };
    counts.push(n);
    total += n;
  }
  return { D: index.Dmax, counts };
};
