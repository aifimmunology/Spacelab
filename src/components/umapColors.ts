import { useEffect, useMemo, useRef, useState } from 'react';

import { formatContinuousValue } from '../utils/functions';
import type { useCellsLayer } from './CellsLayer';

type CellsLayerState = ReturnType<typeof useCellsLayer>;

const DEFAULT_COLOR: [number, number, number] = [128, 128, 128];
const POINT_ALPHA = 200;

interface UmapColoring {
  colors: Uint8Array | null;
  // Per-point category for the tooltip; only set for categorical annotations.
  categoryOf: Int32Array | null;
}

const NO_COLORING: UmapColoring = { colors: null, categoryOf: null };

// Per-point colors mirroring whatever is coloring the tissue's cells: the counts
// overlay, a continuous annotation, or a categorical one (same precedence as the
// cells layer), built in the UMAP worker. Only active while a UMAP pane is open
// with its embedding loaded; no coloring means a single default color. Also
// returns a hover-text lookup matching the cells' own tooltips (category name,
// or "<label>: <value>" for continuous and counts); null text hides the tooltip.
export const useUmapColors = (
  cells: CellsLayerState,
  coordinates: Float32Array | null,
  worker: Worker | null,
  enabled: boolean,
  // Per-cell expression of a gene picked on the UMAP itself; takes precedence over
  // whatever colors the tissue.
  geneColoring: {
    gene: string;
    values: Float32Array;
    range: [number, number];
  } | null = null,
  // A gene is picked but its column hasn't arrived: keep the current colors as they are.
  holdColors = false,
) => {
  const [coloring, setColoring] = useState<UmapColoring>(NO_COLORING);
  // A recolor is posted to the worker and its answer hasn't come back.
  const [pending, setPending] = useState(false);
  const requestCounterRef = useRef(0);
  const latestRequestRef = useRef(0);

  const {
    flatPolygonsMismatch,
    continuousCellColors,
    cellsDataState,
    cellColorOverrides,
    cellAnnotationsColorMap,
    layerVisibility,
  } = cells;
  const nPoints = coordinates ? coordinates.length / 2 : 0;
  const active = enabled && !!worker && nPoints > 0 && !flatPolygonsMismatch;

  const mode: 'packed' | 'categorical' | 'expression' | null = !active
    ? null
    : geneColoring
      ? 'expression'
      : cellsDataState.annotationType === 'continuous'
        ? 'packed'
        : Object.keys(cellsDataState.cellAnnotationsCodes).length > 0
          ? 'categorical'
          : null;
  const packedRgb = continuousCellColors;
  const codes = cellsDataState.cellAnnotationsCodes;

  useEffect(() => {
    if (!worker) return;
    const onMessage = (e: MessageEvent) => {
      const msg = e.data;
      if (msg.type !== 'COLORS' || msg.requestId !== latestRequestRef.current) return;
      setColoring({ colors: msg.colors, categoryOf: msg.categoryOf });
      setPending(false);
    };
    worker.addEventListener('message', onMessage);
    return () => worker.removeEventListener('message', onMessage);
  }, [worker]);

  // The category -> cells table changes only with the annotation, so it is sent
  // once per annotation; recoloring then posts just the small color table.
  // Flipping to a gene coloring and back leaves the table unchanged, so it is not re-cloned.
  const sentCodesRef = useRef<{ worker: Worker; codes: unknown; nPoints: number } | null>(null);
  useEffect(() => {
    if (mode !== 'categorical' || !worker) return;
    const sent = sentCodesRef.current;
    if (sent && sent.worker === worker && sent.codes === codes && sent.nPoints === nPoints) return;
    worker.postMessage({ type: 'SET_CODES', codes, nPoints });
    sentCodesRef.current = { worker, codes, nPoints };
  }, [mode, worker, codes, nPoints]);

  // Another tissue's colors must not be held over (same cell count or not).
  useEffect(() => {
    latestRequestRef.current = ++requestCounterRef.current;
    setColoring(NO_COLORING);
    setPending(false);
  }, [coordinates]);

  useEffect(() => {
    if (holdColors) return;
    if (!worker || !mode) {
      latestRequestRef.current = ++requestCounterRef.current;
      setColoring(NO_COLORING);
      setPending(false);
      return;
    }
    const requestId = ++requestCounterRef.current;
    latestRequestRef.current = requestId;
    // Every path below posts a request that the worker answers with COLORS.
    setPending(true);

    if (mode === 'packed') {
      if (!packedRgb) {
        setColoring(NO_COLORING);
        setPending(false);
        return;
      }
      worker.postMessage({
        type: 'COLORS_PACKED',
        requestId,
        rgb: packedRgb,
        nPoints,
      });
      return;
    }

    if (mode === 'expression') {
      if (!geneColoring) {
        setColoring(NO_COLORING);
        setPending(false);
        return;
      }
      worker.postMessage({
        type: 'COLORS_EXPRESSION',
        requestId,
        values: geneColoring.values,
        range: geneColoring.range,
        nPoints,
      });
      return;
    }

    const colorByCat: Record<number, [number, number, number, number]> = {};
    cellsDataState.cellAnnotationsCats.forEach((name, i) => {
      const [r, g, b] = cellColorOverrides[name] ?? cellAnnotationsColorMap[name] ?? DEFAULT_COLOR;
      colorByCat[i] = [r, g, b, layerVisibility[i] === false ? 0 : POINT_ALPHA];
    });
    worker.postMessage({ type: 'COLORS_CATEGORICAL', requestId, colorByCat });
  }, [
    worker,
    mode,
    packedRgb,
    geneColoring,
    holdColors,
    coordinates,
    nPoints,
    codes,
    cellsDataState.cellAnnotationsCats,
    cellColorOverrides,
    cellAnnotationsColorMap,
    layerVisibility,
  ]);

  const getTooltip = useMemo(() => {
    if (!enabled) return undefined;
    if (holdColors) return () => null;
    if (geneColoring) {
      const { gene, values } = geneColoring;
      return (i: number) => `${gene}: ${formatContinuousValue(values[i])}`;
    }
    if (cellsDataState.annotationType === 'continuous') {
      const values = cellsDataState.continuousValues;
      const label = cellsDataState.cellAnnotationsSelection?.label ?? '';
      return (i: number) => (values ? `${label}: ${formatContinuousValue(values[i])}` : null);
    }
    const { categoryOf } = coloring;
    const cats = cellsDataState.cellAnnotationsCats;
    return (i: number) => {
      const c = categoryOf ? categoryOf[i] : -1;
      return c >= 0 ? cats[c] : null;
    };
  }, [enabled, holdColors, geneColoring, cellsDataState, coloring]);

  return { colors: coloring.colors, getTooltip, pending };
};
