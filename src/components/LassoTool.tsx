import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PolygonLayer } from '@deck.gl/layers';

import type {
  CellsDataStateType,
  TranscriptsData,
  TranscriptsDropdownSelectionType,
} from '../config/types';
import {
  countPointsInRing,
  countSelectedByCategory,
  gatherFiniteValues,
  scaleToTotal,
} from '../utils/lassoStats';
import LassoSettings from '../ui/LassoSettings';
import LassoMenu, { type LassoBar, type LassoChart } from '../ui/LassoMenu';

interface LassoSelection {
  uuid: string;
  // Flat world-space [x, y, ...] ring, as drawn.
  ring: number[];
  // Ascending cell indices (obs-table order); null while the worker computes them.
  indices: Uint32Array | null;
  error: string | null;
}

interface UseLassoToolArgs {
  // The lasso panel is open (and the UI visible): drawing is armed.
  open: boolean;
  uuid: string | null;
  cellsReady: boolean;
  // Cell outlines the worker holds; barcodes must line up one-to-one with them.
  nCells: number;
  selectCells: (ring: number[]) => Promise<Uint32Array>;
  loadBarcodes: (uuid: string) => Promise<string[]>;
  // Used to name the downloaded file.
  tissueLabel: string;
  // What the Cells layer is plotting, for the cell-type chart.
  cellsDataState: CellsDataStateType;
  cellAnnotationsColorMap: Record<string, RGB>;
  cellColorOverrides: Record<string, RGB>;
  // The gradient the Cells layer colours a continuous annotation with.
  continuousScale: RGB[];
  // What the Transcripts layer has loaded, for the gene-count chart.
  transcriptsAvailable: boolean;
  transcriptSelection: TranscriptsDropdownSelectionType;
  transcriptsData: TranscriptsData;
  transcriptColors: Record<string, number[]>;
}

type RGB = [number, number, number];
const FALLBACK_COLOR: RGB = [128, 128, 128];
const toRgb = (c: number[] | undefined): RGB =>
  c && c.length >= 3 ? [c[0], c[1], c[2]] : FALLBACK_COLOR;

export type LassoColor = [number, number, number];
const DEFAULT_LASSO_COLOR: LassoColor = [255, 255, 255];
const LASSO_FILL_ALPHA = 40;

// Lasso selection: draw a region, find the cells inside it, hand out their
// barcodes. Mirrors useCellsLayer / useTranscriptsLayer — owns its state and
// returns the deck layers plus the sidebar content.
export const useLassoTool = ({
  open,
  uuid,
  cellsReady,
  nCells,
  selectCells,
  loadBarcodes,
  tissueLabel,
  cellsDataState,
  cellAnnotationsColorMap,
  cellColorOverrides,
  continuousScale,
  transcriptsAvailable,
  transcriptSelection,
  transcriptsData,
  transcriptColors,
}: UseLassoToolArgs) => {
  const [drawing, setDrawing] = useState(false);
  const [selection, setSelection] = useState<LassoSelection | null>(null);
  const [color, setColor] = useState<LassoColor>(DEFAULT_LASSO_COLOR);

  // Drawing is armed only by the Draw button. Closing the panel disarms it, and
  // so does a finished lasso (see complete), so the view can be panned to look
  // at the result.
  useEffect(() => {
    if (!open) setDrawing(false);
  }, [open]);

  // Latest values for async callbacks that must not be re-created per render.
  const uuidRef = useRef(uuid);
  uuidRef.current = uuid;
  const nCellsRef = useRef(nCells);
  nCellsRef.current = nCells;
  // Bumped by every new lasso and tissue switch; a result for an older value is stale.
  const generationRef = useRef(0);

  // Barcodes for the whole table are read once per tissue, on first copy or
  // download — not at selection time — and only the active tissue's are kept.
  const barcodeCacheRef = useRef<{ uuid: string; promise: Promise<string[]> } | null>(null);

  useEffect(() => {
    generationRef.current++;
    barcodeCacheRef.current = null;
    setSelection(null);
  }, [uuid]);

  const complete = useCallback(
    (ring: number[]) => {
      const currentUuid = uuidRef.current;
      if (!currentUuid) return;
      const generation = ++generationRef.current;
      setDrawing(false);
      setSelection({ uuid: currentUuid, ring, indices: null, error: null });
      selectCells(ring)
        .then((indices) => {
          if (generation !== generationRef.current) return;
          setSelection({ uuid: currentUuid, ring, indices, error: null });
        })
        .catch((err) => {
          if (generation !== generationRef.current) return;
          console.error('Lasso selection failed:', err);
          setSelection({
            uuid: currentUuid,
            ring,
            indices: null,
            error: err instanceof Error ? err.message : 'Selection failed',
          });
        });
    },
    [selectCells],
  );

  const clear = useCallback(() => {
    generationRef.current++;
    setSelection(null);
  }, []);

  const getBarcodes = useCallback(async (): Promise<string[]> => {
    const indices = selection?.indices;
    const currentUuid = uuidRef.current;
    if (!indices || !currentUuid) return [];

    let cached = barcodeCacheRef.current;
    if (cached?.uuid !== currentUuid) {
      const promise = loadBarcodes(currentUuid);
      cached = { uuid: currentUuid, promise };
      barcodeCacheRef.current = cached;
      // A failed read must not stick: the next click retries.
      promise.catch(() => {
        if (barcodeCacheRef.current?.promise === promise) barcodeCacheRef.current = null;
      });
    }
    const all = await cached.promise;
    if (currentUuid !== uuidRef.current) throw new Error('The tissue changed');
    // Indices are positions in the cell outlines; they only name barcodes when
    // the table has the same rows (an alternative segmentation may not).
    if (all.length !== nCellsRef.current) {
      throw new Error(
        `The cell table has ${all.length.toLocaleString()} rows but the cell outlines have ${nCellsRef.current.toLocaleString()}, so barcodes cannot be matched.`,
      );
    }
    return Array.from(indices, (i) => all[i]);
  }, [selection, loadBarcodes]);

  const layers = useMemo(() => {
    if (!selection || selection.ring.length < 6) return [];
    const polygon: [number, number][] = [];
    for (let i = 0; i < selection.ring.length; i += 2) {
      polygon.push([selection.ring[i], selection.ring[i + 1]]);
    }
    return [
      new PolygonLayer({
        id: 'lasso-selection',
        data: [polygon],
        getPolygon: (d: [number, number][]) => d,
        filled: true,
        stroked: true,
        getFillColor: [...color, LASSO_FILL_ALPHA],
        getLineColor: [...color, 255],
        getLineWidth: 2,
        lineWidthUnits: 'pixels',
        pickable: false,
      }),
    ];
  }, [selection, color]);

  const resolved = selection?.indices ?? null;
  const ring = selection?.ring ?? null;

  // Cell types inside the lasso. Categorical annotations only: continuous ones
  // have no categories to count.
  const cellChart = useMemo<LassoChart | null>(() => {
    if (!resolved || resolved.length === 0) return null;
    const annotation = cellsDataState.cellAnnotationsSelection;
    if (!annotation) {
      return {
        kind: 'hint',
        text: 'Select a cell annotation in the Cells layer to chart cell types in this selection.',
      };
    }
    if (cellsDataState.annotationType === 'continuous') {
      const values = cellsDataState.continuousValues;
      const range = cellsDataState.continuousRange;
      if (!values || !range) return { kind: 'hint', text: 'Loading cell annotations…' };
      // One value per cell outline, or the values do not index these cells.
      if (values.length !== nCells) {
        return { kind: 'hint', text: 'These annotations do not match the current segmentation.' };
      }
      const picked = gatherFiniteValues(values, resolved);
      if (picked.length === 0) {
        return { kind: 'hint', text: 'None of the selected cells have a value.' };
      }
      const missing = resolved.length - picked.length;
      return {
        kind: 'histogram',
        title: annotation.label,
        values: picked,
        range,
        stops: continuousScale,
        note: missing > 0 ? `${missing.toLocaleString()} selected cells have no value.` : undefined,
      };
    }
    const cats = cellsDataState.cellAnnotationsCats;
    if (cats.length === 0) return { kind: 'hint', text: 'Loading cell annotations…' };

    const codes = cellsDataState.cellAnnotationsCodes;
    let annotated = 0;
    for (let c = 0; c < cats.length; c++) annotated += codes[c]?.length ?? 0;
    // More labels than cell outlines: an alternative segmentation with another
    // cell count, so the labels do not index these cells.
    if (annotated > nCells) {
      return { kind: 'hint', text: 'These annotations do not match the current segmentation.' };
    }

    const { counts, labeled } = countSelectedByCategory(codes, cats.length, resolved, nCells);
    const bars: LassoBar[] = [];
    cats.forEach((cat, i) => {
      if (counts[i] > 0) {
        bars.push({
          key: cat,
          label: cat,
          count: counts[i],
          color: cellColorOverrides[cat] || cellAnnotationsColorMap[cat] || FALLBACK_COLOR,
        });
      }
    });
    bars.sort((a, b) => b.count - a.count);
    const unlabeled = resolved.length - labeled;
    return {
      kind: 'bars',
      title: annotation.label,
      mode: 'proportion',
      bars,
      note:
        unlabeled > 0 ? `${unlabeled.toLocaleString()} selected cells have no label.` : undefined,
    };
  }, [
    resolved,
    nCells,
    cellsDataState,
    cellAnnotationsColorMap,
    cellColorOverrides,
    continuousScale,
  ]);

  // Per-gene counts already taken for the current lasso, so picking one more
  // gene doesn't re-scan the others (up to ~800k points each). Valid only while
  // the point array and the lasso are the very ones counted.
  const geneCountsRef = useRef(
    new Map<string, { positions: Float32Array; ring: number[]; count: number }>(),
  );
  useEffect(() => {
    geneCountsRef.current.clear();
  }, [uuid]);

  // Transcripts of each selected gene inside the lasso, from the points the
  // Transcripts layer has loaded: those passing its quality cutoff, and capped
  // per gene — a capped gene's count is scaled up and marked as an estimate.
  const transcriptChart = useMemo<LassoChart | null>(() => {
    if (!transcriptsAvailable || !resolved || resolved.length === 0 || !ring) return null;
    if (transcriptSelection.length === 0) {
      return {
        kind: 'hint',
        text: 'Select genes in the Transcripts layer to count them in this selection.',
      };
    }
    const cache = geneCountsRef.current;
    const wanted = new Set(transcriptSelection.map((g) => g.label));
    for (const label of cache.keys()) if (!wanted.has(label)) cache.delete(label);

    let anyEstimated = false;
    const bars: LassoBar[] = transcriptSelection.map(({ label }) => {
      const color = toRgb(transcriptColors[label]);
      const info = transcriptsData[label];
      if (!info) return { key: label, label, count: 0, color, loading: true };
      const positions = info.transcriptPositions;
      let hit = cache.get(label);
      if (!hit || hit.positions !== positions || hit.ring !== ring) {
        hit = { positions, ring, count: countPointsInRing(positions, ring) };
        cache.set(label, hit);
      }
      const estimated = info.isDownsampled;
      if (estimated) anyEstimated = true;
      const count = estimated
        ? scaleToTotal(hit.count, info.nDownsampledTranscripts, info.nTotalTranscripts)
        : hit.count;
      return { key: label, label, count, color, estimated };
    });
    return {
      kind: 'bars',
      title: 'Transcripts',
      mode: 'count',
      bars,
      note: anyEstimated
        ? '~ Genes over the point cap in the Transcripts settings are scaled up from the points loaded.'
        : undefined,
    };
  }, [
    transcriptsAvailable,
    resolved,
    ring,
    transcriptSelection,
    transcriptsData,
    transcriptColors,
  ]);

  const renderControls = () => (
    <LassoMenu
      drawing={drawing}
      cellsReady={cellsReady}
      onToggleDrawing={() => setDrawing((d) => !d)}
      computing={!!selection && !selection.indices && !selection.error}
      error={selection?.error ?? null}
      selectedCount={selection?.indices?.length ?? null}
      totalCells={nCells}
      getBarcodes={getBarcodes}
      cellChart={cellChart}
      transcriptChart={transcriptChart}
      onClear={clear}
      fileStem={`${tissueLabel}_lasso`}
    />
  );

  const renderSettings = () => <LassoSettings color={color} onColorChange={setColor} />;

  return {
    layers,
    renderControls,
    renderSettings,
    drawing: drawing && cellsReady,
    color,
    complete,
    selectedCount: selection?.indices?.length ?? 0,
  };
};
