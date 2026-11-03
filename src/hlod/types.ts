// Shared types for the Hilbert additive-LOD point store (py/src/spacelab/hlod
// builds it; its build.py docstring describes the layout).

// Square extent of every point in the store, in the points' own units.
export interface Extent {
  x0: number;
  y0: number;
  size: number;
}

// [minX, minY, maxX, maxY] in the points' units.
export type Box = [number, number, number, number];

// Absolute rows [start, end), plus the cells (of one level) it covers.
export interface RowRange {
  start: number;
  end: number;
  cells: number[];
}

export interface HlodAttrs {
  format: 'hilbert-lod-points';
  format_version: number;
  K: number;
  g: number;
  P: number;
  Dmax: number;
  extent: Extent;
  genes: string[];
  columns: string[];
  source?: { rows?: number };
}

export interface GeneIndex {
  gene: number;
  start: number; // absolute rows
  end: number;
  g: number;
  Dmax: number;
  levelStart(d: number): number; // absolute
  levelEnd(d: number): number;
  cellRange(d: number, c: number): [number, number]; // absolute [start, end)
  cellCount(d: number, c: number): number;
}
