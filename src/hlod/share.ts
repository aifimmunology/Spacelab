import { cellBox, cellsInBox } from './cells';
import { coverage } from './depth';
import type { Box, Extent, GeneIndex } from './types';

// Every gene's level 0 holds the same P rows however many transcripts it has, so
// drawing each gene to the same row count makes a gene with 10x the transcripts
// look no denser than the rare one. The on-screen budget is shared instead: each
// gene draws the same fraction f of its transcripts in view, so densities keep
// their true ratios. Levels come in 4x steps, so a gene loads the shallowest
// levels that hold its share and the shader thins them to it (see thinPoints).

export interface GenePlan {
  D: number; // deepest level to draw
  target: number; // rows to draw in view
  counts: number[]; // in-view rows of levels 0..D
}

// In-view rows of each level, each cell counted in proportion to its overlap
// with the view (see chooseDepth). Stops once the levels so far hold `enough`
// rows: no gene's share exceeds the budget, so deeper levels would never be
// drawn, and that many rows is plenty to estimate the gene's total from.
// Cells, not points, so it stays on the main thread: planShares for 24 genes
// (one of 4M rows, so the store reaches its deepest level) at a 1M budget
// takes ~2 ms over the whole tissue, once per settled view.
export const levelCounts = (
  view: Box,
  index: GeneIndex,
  extent: Extent,
  enough: number,
): number[] => {
  const counts: number[] = [];
  let total = 0;
  for (let d = 0; d <= index.Dmax; d++) {
    // A rare gene's deeper levels are empty; skip their cell walk.
    if (d > 0 && index.levelEnd(d) === index.levelStart(d)) break;
    const depth = d + index.g;
    let n = 0;
    for (const c of cellsInBox(view, depth, extent)) {
      const rows = index.cellCount(d, c);
      if (rows) n += rows * coverage(cellBox(c, depth, extent), view);
    }
    counts.push(n);
    total += n;
    if (total >= enough) break;
  }
  return counts;
};

// The gene's transcripts in view: levels 0..d are a uniform random sample of
// their share of the gene's rows, so scale their in-view rows up by it.
export const viewTotal = (counts: number[], index: GeneIndex): number => {
  const rows = index.end - index.start;
  if (!rows || !counts.length) return 0;
  const sampled = (index.levelEnd(counts.length - 1) - index.start) / rows;
  return counts.reduce((a, b) => a + b, 0) / sampled;
};

export const planShares = (
  view: Box,
  indexes: GeneIndex[],
  extent: Extent,
  budget: number,
): Map<number, GenePlan> => {
  const counts = indexes.map((index) => levelCounts(view, index, extent, budget));
  const totals = counts.map((c, k) => viewTotal(c, indexes[k]));
  const sum = totals.reduce((a, b) => a + b, 0);
  const f = sum > budget ? budget / sum : 1;
  const out = new Map<number, GenePlan>();
  indexes.forEach((index, k) => {
    const target = f * totals[k];
    const c = counts[k];
    let D = 0;
    let cum = c[0] ?? 0;
    // Float slack: at f = 1 the target is exactly the last level's sum.
    while (D < c.length - 1 && cum < target * (1 - 1e-9)) cum += c[++D];
    out.set(index.gene, { D, target, counts: c.slice(0, D + 1) });
  });
  return out;
};
