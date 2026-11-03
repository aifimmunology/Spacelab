// Region reads for the lasso: every point of a gene inside a world-space box,
// from every level, reading only the index cells the box overlaps (the same
// query as read.py's roi).

import { invert } from '../spatialdata/transforms';
import { type Affine2D, transformFlatInPlace } from '../utils/affine';
import { cellsInBox, coalesce, rangesFor } from './cells';
import type { HlodStore } from './store';
import type { Box } from './types';

// A world-space box in the points' own units (the bounding box of its corners).
const toPointsBox = (box: Box, toWorld: Affine2D): Box => {
  const t = invert(toWorld);
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [x, y] of [
    [box[0], box[1]],
    [box[2], box[1]],
    [box[0], box[3]],
    [box[2], box[3]],
  ]) {
    xs.push(t.a * x + t.b * y + t.tx);
    ys.push(t.c * x + t.d * y + t.ty);
  }
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};

// Every point of `gene` inside the world-space `box`, in world space.
export const readRegion = async (
  store: HlodStore,
  gene: number,
  box: Box,
  toWorld: Affine2D,
): Promise<Float32Array> => {
  const index = await store.geneIndex(gene);
  const pointsBox = toPointsBox(box, toWorld);
  const parts: Float32Array[] = [];
  for (let d = 0; d <= index.Dmax; d++) {
    const cells = cellsInBox(pointsBox, d + index.g, store.extent);
    for (const r of coalesce(rangesFor(index, d, cells))) {
      parts.push(await store.readCoords(r.start, r.end));
    }
  }
  // Cells overhang the box; keep only the points inside it.
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Float32Array(n);
  let o = 0;
  for (const p of parts) {
    transformFlatInPlace(p, toWorld);
    for (let i = 0; i + 1 < p.length; i += 2) {
      const x = p[i];
      const y = p[i + 1];
      if (x < box[0] || x > box[2] || y < box[1] || y > box[3]) continue;
      out[o++] = x;
      out[o++] = y;
    }
  }
  return out.slice(0, o);
};
