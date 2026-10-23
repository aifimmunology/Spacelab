import { useMemo } from 'react';

import type { useCellsLayer } from './CellsLayer';

type CellsLayerState = ReturnType<typeof useCellsLayer>;

const DEFAULT_COLOR: [number, number, number] = [128, 128, 128];
const POINT_ALPHA = 200;

// Packed RGBA (one 4-byte entry per UMAP point, in obs order) mirroring whatever
// is coloring the tissue's cells: the counts overlay, a continuous annotation,
// or a categorical one. Same precedence as the cells layer. Null means nothing
// colors the cells, and the pane falls back to its single default color.
export const computeUmapColors = (cells: CellsLayerState, nPoints: number): Uint8Array | null => {
  if (cells.flatPolygonsMismatch) return null;

  const out = new Uint8Array(nPoints * 4);

  const fromPacked = (rgb: Uint8Array) => {
    for (let i = 0; i < nPoints; i++) {
      const o = i * 3;
      const ok = o + 2 < rgb.length;
      out[i * 4] = ok ? rgb[o] : DEFAULT_COLOR[0];
      out[i * 4 + 1] = ok ? rgb[o + 1] : DEFAULT_COLOR[1];
      out[i * 4 + 2] = ok ? rgb[o + 2] : DEFAULT_COLOR[2];
      out[i * 4 + 3] = POINT_ALPHA;
    }
    return out;
  };

  if (cells.expressionActive)
    return cells.expressionColors ? fromPacked(cells.expressionColors) : null;

  const { cellsDataState } = cells;
  if (cellsDataState.annotationType === 'continuous') {
    return cells.continuousCellColors ? fromPacked(cells.continuousCellColors) : null;
  }

  const { cellAnnotationsCodes: codes, cellAnnotationsCats: cats } = cellsDataState;
  const keys = Object.keys(codes);
  if (keys.length === 0) return null;

  // Cells in no category (unlabeled) stay transparent, as they are hidden in the tissue.
  for (const key of keys) {
    const catIndex = Number(key);
    const name = cats[catIndex];
    const color =
      cells.cellColorOverrides[name] ?? cells.cellAnnotationsColorMap[name] ?? DEFAULT_COLOR;
    const alpha = cells.layerVisibility[catIndex] === false ? 0 : POINT_ALPHA;
    const members = codes[catIndex];
    for (let j = 0; j < members.length; j++) {
      const cell = members[j];
      if (cell >= nPoints) continue;
      out[cell * 4] = color[0];
      out[cell * 4 + 1] = color[1];
      out[cell * 4 + 2] = color[2];
      out[cell * 4 + 3] = alpha;
    }
  }
  return out;
};

// Only computed while a UMAP pane is open with its embedding loaded.
export const useUmapColors = (
  cells: CellsLayerState,
  coordinates: Float32Array | null,
  enabled: boolean,
) =>
  useMemo(
    () => (enabled && coordinates ? computeUmapColors(cells, coordinates.length / 2) : null),
    // Depend on the individual inputs, not the hook's fresh-each-render return object.
    [
      enabled,
      coordinates,
      cells.flatPolygonsMismatch,
      cells.expressionActive,
      cells.expressionColors,
      cells.continuousCellColors,
      cells.cellsDataState,
      cells.cellColorOverrides,
      cells.cellAnnotationsColorMap,
      cells.layerVisibility,
    ],
  );
