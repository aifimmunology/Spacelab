import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PathStyleExtension } from '@deck.gl/extensions';
import { PolygonLayer, SolidPolygonLayer } from '@deck.gl/layers';

import type {
  CellsDataStateType,
  TranscriptsData,
  TranscriptsDropdownSelectionType,
} from '../config/types';
import { VIRIDIS_STOPS } from '../utils/functions';
import {
  binPointsInRing,
  countHistogramSetup,
  countPointsInRing,
  countSelectedByCategory,
  gatherFiniteValues,
  heatmapSquares,
  scaleToTotal,
  summarizeDensity,
} from '../utils/lassoStats';
import LassoSettings from '../ui/LassoSettings';
import LassoMenu, { type ChartTab, type LassoBar, type LassoChart } from '../ui/LassoMenu';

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
  // Which cells the Cells layer draws (the lasso selects only those); a new value
  // re-runs the current lasso.
  drawnCellGroups: unknown;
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
  // Set when the transcripts come from a Hilbert LOD store, whose drawn points are
  // only a sample: every transcript of a gene inside a world-space box.
  loadTranscriptsInBox?: (
    gene: string,
    box: [number, number, number, number],
  ) => Promise<Float32Array>;
  // A selection to put back once this tissue's cells are ready: the one a preset's
  // reload carried over (see SessionShareValue).
  restoreSelection?: { ring: number[]; tab?: string } | null;
}

type RGB = [number, number, number];
const FALLBACK_COLOR: RGB = [128, 128, 128];
const ringBounds = (ring: number[]): [number, number, number, number] => {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let k = 0; k + 1 < ring.length; k += 2) {
    minX = Math.min(minX, ring[k]);
    maxX = Math.max(maxX, ring[k]);
    minY = Math.min(minY, ring[k + 1]);
    maxY = Math.max(maxY, ring[k + 1]);
  }
  return [minX, minY, maxX, maxY];
};

const toRgb = (c: number[] | undefined): RGB =>
  c && c.length >= 3 ? [c[0], c[1], c[2]] : FALLBACK_COLOR;

export type LassoColor = [number, number, number];
const DEFAULT_LASSO_COLOR: LassoColor = [255, 255, 255];
const LASSO_FILL_ALPHA = 40;
// In line widths: dash, gap.
const LASSO_DASH: [number, number] = [4, 3];
const DASH_EXTENSIONS = [new PathStyleExtension({ dash: true })];

// Lasso selection: draw a region, find the cells inside it, hand out their
// barcodes. Mirrors useCellsLayer / useTranscriptsLayer — owns its state and
// returns the deck layers plus the sidebar content.
export const useLassoTool = ({
  open,
  uuid,
  cellsReady,
  nCells,
  selectCells,
  drawnCellGroups,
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
  loadTranscriptsInBox,
  restoreSelection,
}: UseLassoToolArgs) => {
  const [drawing, setDrawing] = useState(false);
  const [selection, setSelection] = useState<LassoSelection | null>(null);
  const [color, setColor] = useState<LassoColor>(DEFAULT_LASSO_COLOR);
  const [clearFill, setClearFill] = useState(false);
  const [dashed, setDashed] = useState(false);
  const [tab, setTab] = useState<ChartTab>('cells');
  // The gene the Expression tab shows; falls back to the first selected gene when
  // this one is no longer selected in the Transcripts layer.
  const [expressionGeneChoice, setExpressionGeneChoice] = useState<string | null>(null);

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

  // Selects the cells inside `ring`. A re-run keeps the old indices on screen
  // until the new ones arrive.
  const runSelection = useCallback(
    (ring: number[], rerun: boolean) => {
      const currentUuid = uuidRef.current;
      if (!currentUuid) return;
      const generation = ++generationRef.current;
      if (!rerun) setSelection({ uuid: currentUuid, ring, indices: null, error: null });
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

  const complete = useCallback(
    (ring: number[]) => {
      setDrawing(false);
      runSelection(ring, false);
    },
    [runSelection],
  );

  // The drawn cells changed (another annotation, or one that finished loading):
  // re-run the lasso so it never holds cells that are not on screen.
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  useEffect(() => {
    const current = selectionRef.current;
    if (current && current.uuid === uuidRef.current) runSelection(current.ring, true);
  }, [drawnCellGroups]);

  // Put a carried-over selection back, once, when the cells can be selected.
  const restoredRef = useRef(false);
  useEffect(() => {
    if (restoredRef.current || !restoreSelection || !cellsReady || !uuid) return;
    restoredRef.current = true;
    const t = restoreSelection.tab;
    if (t === 'cells' || t === 'transcripts' || t === 'expression') setTab(t);
    runSelection(restoreSelection.ring, false);
  }, [restoreSelection, cellsReady, uuid, runSelection]);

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

  const resolved = selection?.indices ?? null;
  const ring = selection?.ring ?? null;

  // With a Hilbert LOD store, each selected gene's transcripts inside the lasso's
  // bounding box are read from the store once per lasso, and the charts below use
  // them in place of the drawn points. A gene still loading has no entry.
  const [regionPoints, setRegionPoints] = useState<{
    ring: number[];
    genes: Record<string, Float32Array>;
  } | null>(null);
  const regionRequestedRef = useRef<{
    ring: number[] | null;
    load: unknown;
    genes: Set<string>;
  }>({ ring: null, load: null, genes: new Set() });
  useEffect(() => {
    if (!loadTranscriptsInBox || !ring || ring.length < 6) return;
    if (
      regionRequestedRef.current.ring !== ring ||
      regionRequestedRef.current.load !== loadTranscriptsInBox
    ) {
      regionRequestedRef.current = { ring, load: loadTranscriptsInBox, genes: new Set() };
      setRegionPoints({ ring, genes: {} });
    }
    const requested = regionRequestedRef.current.genes;
    const box = ringBounds(ring);
    for (const { label } of transcriptSelection) {
      if (requested.has(label)) continue;
      requested.add(label);
      loadTranscriptsInBox(label, box)
        .then((positions) =>
          setRegionPoints((prev) =>
            prev?.ring === ring ? { ring, genes: { ...prev.genes, [label]: positions } } : prev,
          ),
        )
        .catch((err) => {
          console.warn(`lasso: transcripts of ${label} failed`, err);
          requested.delete(label);
        });
    }
  }, [loadTranscriptsInBox, ring, transcriptSelection]);

  const lassoTranscriptsData = useMemo<TranscriptsData>(() => {
    if (!loadTranscriptsInBox) return transcriptsData;
    const genes = regionPoints && regionPoints.ring === ring ? regionPoints.genes : {};
    const out: TranscriptsData = {};
    for (const [label, info] of Object.entries(transcriptsData)) {
      const positions = genes[label];
      if (positions) out[label] = { ...info, transcriptPositions: positions, isDownsampled: false };
    }
    return out;
  }, [loadTranscriptsInBox, transcriptsData, regionPoints, ring]);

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
      const info = lassoTranscriptsData[label];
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
      title: 'Transcripts per gene',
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
    lassoTranscriptsData,
    transcriptColors,
  ]);

  // --- Expression tab ---
  // A localized density map of one gene's transcript points inside the lasso: a grid of
  // squares over the lasso, each coloured by how many of the gene's points fall in it.
  // It is built from the points themselves rather than read from the cell table's
  // expression matrix, which is normalised across the whole tissue; this tab is about
  // what is happening locally, so its colour scale is the lasso's own (min to max over
  // its squares). The histogram is the distribution of those same squares, so its
  // colours are the density map's.
  const geneLabels = useMemo(() => transcriptSelection.map((g) => g.label), [transcriptSelection]);
  const expressionGene =
    expressionGeneChoice && geneLabels.includes(expressionGeneChoice)
      ? expressionGeneChoice
      : (geneLabels[0] ?? null);
  const expressionActive = open && tab === 'expression' && transcriptsAvailable;
  const geneInfo = expressionGene ? lassoTranscriptsData[expressionGene] : undefined;

  const density = useMemo(() => {
    if (!expressionActive || !geneInfo || !ring || !resolved || resolved.length === 0) return null;
    const grid = binPointsInRing(geneInfo.transcriptPositions, ring);
    if (!grid) return null;
    // A gene the Transcripts layer downsampled for display is scaled back up to the
    // whole gene, so its squares read in real transcripts (marked as estimates).
    const kept = geneInfo.nDownsampledTranscripts;
    const scale = geneInfo.isDownsampled && kept > 0 ? geneInfo.nTotalTranscripts / kept : 1;
    return { grid, summary: summarizeDensity(grid, scale), scale };
  }, [expressionActive, geneInfo, ring, resolved]);

  const expressionChart = useMemo<LassoChart | null>(() => {
    if (!transcriptsAvailable || !resolved || resolved.length === 0) return null;
    if (geneLabels.length === 0 || !expressionGene) {
      return {
        kind: 'hint',
        text: 'Add genes in the Transcripts layer first to see their expression in this selection.',
      };
    }
    if (!geneInfo) return { kind: 'hint', text: `Loading ${expressionGene} transcripts…` };
    // The density map is only built while this tab is up, but the tab itself has to be
    // offered before then, so "not built yet" is a placeholder, not an absence.
    if (!density) {
      return {
        kind: 'hint',
        text: expressionActive
          ? 'The selected area is too small to map.'
          : 'Mapping the selected area…',
      };
    }
    const { summary, scale } = density;
    if (summary.max <= 0) {
      return { kind: 'hint', text: `No ${expressionGene} transcripts in the selected area.` };
    }
    if (summary.max === summary.min) {
      return {
        kind: 'hint',
        text: `${expressionGene} is spread evenly across the selected area (${summary.max} per square).`,
      };
    }
    const estimated = scale !== 1;
    const { bins, range: binRange } = countHistogramSetup(summary.min, summary.max, !estimated);
    return {
      kind: 'histogram',
      title: 'Transcripts per square',
      values: summary.values,
      range: [summary.min, summary.max],
      binRange,
      stops: VIRIDIS_STOPS,
      bins,
      note: estimated
        ? 'Counts are scaled up from the points loaded (over the point cap).'
        : undefined,
    };
  }, [
    transcriptsAvailable,
    resolved,
    geneLabels,
    expressionGene,
    geneInfo,
    density,
    expressionActive,
  ]);

  // The density map itself, over the lasso: every square, fully opaque, empty ones in the
  // scale's darkest colour.
  const heatmapLayers = useMemo(() => {
    if (!density || density.summary.max <= density.summary.min) return [];
    return [
      new SolidPolygonLayer({
        id: 'lasso-expression',
        data: heatmapSquares(density.grid, density.summary, VIRIDIS_STOPS),
        getPolygon: (d: { polygon: [number, number][] }) => d.polygon,
        getFillColor: (d: { color: [number, number, number, number] }) => d.color,
        filled: true,
        pickable: false,
      }),
    ];
  }, [density]);

  // The outline of the lasso. Over the Expression density map it keeps only its edge: its
  // faint fill would wash out the colours being read.
  const outlineLayers = useMemo(() => {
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
        getFillColor: [...color, heatmapLayers.length > 0 || clearFill ? 0 : LASSO_FILL_ALPHA],
        getLineColor: [...color, 255],
        getLineWidth: 2,
        lineWidthUnits: 'pixels',
        getDashArray: dashed ? LASSO_DASH : [0, 0],
        extensions: DASH_EXTENSIONS,
        pickable: false,
      }),
    ];
  }, [selection, color, heatmapLayers, clearFill, dashed]);

  // Density map beneath, outline on top.
  const layers = useMemo(
    () => [...heatmapLayers, ...outlineLayers],
    [heatmapLayers, outlineLayers],
  );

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
      expressionChart={expressionChart}
      expressionGenes={geneLabels}
      expressionGene={expressionGene}
      onExpressionGeneChange={setExpressionGeneChoice}
      tab={tab}
      onTabChange={setTab}
      onClear={clear}
      fileStem={`${tissueLabel}_lasso`}
    />
  );

  const renderSettings = () => (
    <LassoSettings
      color={color}
      onColorChange={setColor}
      clearFill={clearFill}
      onClearFillChange={setClearFill}
      dashed={dashed}
      onDashedChange={setDashed}
    />
  );

  return {
    layers,
    renderControls,
    renderSettings,
    drawing: drawing && cellsReady,
    color,
    clearFill,
    dashed,
    complete,
    selectedCount: selection?.indices?.length ?? 0,
    selectedIndices: selection && selection.uuid === uuid ? selection.indices : null,
    // The current lasso and chart, for a preset's reload to carry over.
    ring: selection && selection.uuid === uuid ? selection.ring : null,
    tab,
  };
};
