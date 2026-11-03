// A tissue's cell-type hierarchy, from the manifest's `cellTypeHierarchy`:
//
//   "cellTypeHierarchy": {
//     "levels": ["label_L1", "label_L2", "label_L3"],
//     "children": {
//       "Stromal": { "label_L2": ["FRC", "FDC"], "label_L3": ["FRC", "ACTA2 FRC", "FDC"] }
//     }
//   }
//
// `levels` are obs columns, coarsest first; `children` lists, under each value of the
// first level, the cell types it holds in every finer level. When a finer level is
// plotted the legend groups its cell types under their first-level parent.
//
// Returned in the shape the cells layer already reads (the allen format's
// `celltype_hierarchy` attr): { celltype_hierarchy_levels, keys }.

import type { CelltypeHierarchy } from '../config/types';

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : [];

// Malformed input is dropped piece by piece, like the manifest's other optional
// fields: null (no hierarchy) when there are fewer than two levels or no usable parent.
export const parseCellTypeHierarchy = (raw: unknown): CelltypeHierarchy | null => {
  if (!isRecord(raw)) return null;
  const levels = [...new Set(strings(raw.levels).filter((c) => c.length > 0))];
  if (levels.length < 2 || !isRecord(raw.children)) return null;

  const finer = new Set(levels.slice(1));
  const keys: CelltypeHierarchy['keys'] = {};
  for (const [parent, byLevel] of Object.entries(raw.children)) {
    if (!isRecord(byLevel)) continue;
    const kept: Record<string, string[]> = {};
    for (const [level, cellTypes] of Object.entries(byLevel)) {
      if (finer.has(level) && Array.isArray(cellTypes)) kept[level] = strings(cellTypes);
    }
    keys[parent] = kept;
  }
  return Object.keys(keys).length > 0 ? { celltype_hierarchy_levels: levels, keys } : null;
};
