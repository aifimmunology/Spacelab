import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PathStyleExtension } from '@deck.gl/extensions';
import { PathLayer, ScatterplotLayer, SolidPolygonLayer, TextLayer } from '@deck.gl/layers';
import { saveAs } from 'file-saver';

import type {
  CellsDataStateType,
  SpatialDataElementNames,
  TranscriptsDropdownSelectionType,
} from '../config/types';
import type { GeneGroup } from '../utils/geneGroups';
import {
  type CategoryBins,
  type CategoryStyle,
  type ChartFrame,
  type ChartLabel,
  type ChartSide,
  DEFAULT_BIN_UM,
  type GradientBins,
  MAX_PATH_POINTS,
  type Point,
  bandOutline,
  type SlotShape,
  buildCategoryChart,
  buildGradientChart,
  categoryBins,
  cumulativeLengths,
  halfWidthWorld,
  geneUnavailableReason,
  gradientBins,
} from '../utils/expressionGradient';
import { cellCodesFor } from '../utils/lassoStats';
import { usePerDatasetState } from '../utils/usePerDatasetState';
import ExpressionGradientSettings from '../ui/ExpressionGradientSettings';
import {
  type ChartMode,
  ExpressionGradientMenu,
  type LegendEntry,
} from '../ui/ExpressionGradientMenu';
import type { GeneOption } from '../ui/UmapMenu';
import {
  type ExpressionMatrixLayout,
  probeCellExpressionMatrix,
  useCellExpressionData,
} from './dataLoaders';
import {
  probeSpatialDataExpressionMatrix,
  useSpatialDataCellExpression,
} from './spatialDataLoaders';

type RGB = [number, number, number];
const DEFAULT_LINE_COLOR: RGB = [255, 255, 255];
const FALLBACK_GENE_COLOR: RGB = [255, 214, 10];
// Cell types with no color of their own, and cells with no label.
const FALLBACK_TYPE_COLOR: RGB = [128, 128, 128];
const UNLABELED_COLOR: RGB = [160, 160, 160];
const UNLABELED = 'Unlabeled';
const NO_TYPES: ReadonlySet<string> = new Set();
const BAND_ALPHA = 45;
// The band's edges: dashed, so they read as a boundary rather than another line.
const DEFAULT_BAND_EDGE: RGB = [255, 255, 255];
// In line widths: dash, gap.
const BAND_DASH: [number, number] = [5, 4];
const DASH_EXTENSIONS = [new PathStyleExtension({ dash: true })];
// The chart's axes and text, and its backdrop: dark and translucent by default, so
// it reads over bright and dark tissue.
const DEFAULT_INK: RGB = [255, 255, 255];
const DEFAULT_BACKDROP: RGB = [0, 0, 0];
const DEFAULT_BACKDROP_OPACITY = 0.75;
const OUTLINE: [number, number, number, number] = [0, 0, 0, 220];
// Text keeps a halo of the opposite lightness, so a dark ink still reads on dark tissue.
const haloFor = ([r, g, b]: RGB): [number, number, number, number] =>
  0.2126 * r + 0.7152 * g + 0.0722 * b > 128 ? OUTLINE : [255, 255, 255, 220];
// The app's own type, in place of deck.gl's monospace default.
const CHART_FONT = '"AllenInstitutePlusText", "Roboto", "Helvetica", "Arial", sans-serif';
// A width slider drag re-runs the band query; wait for it to settle.
const WIDTH_DEBOUNCE_MS = 150;

interface LinePath {
  uuid: string;
  points: number[];
}

interface Hits {
  path: number[];
  halfWidth: number;
  indices: Uint32Array;
  distances: Float32Array;
}

const toPoints = (flat: number[]): Point[] => {
  const out: Point[] = [];
  for (let i = 0; i + 1 < flat.length; i += 2) out.push([flat[i], flat[i + 1]]);
  return out;
};

// The value after it has held still for `ms`.
const useSettled = <T,>(value: T, ms: number): T => {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), ms);
    return () => window.clearTimeout(timer);
  }, [value, ms]);
  return settled;
};

const safeFileName = (stem: string) => stem.replace(/[^\w.-]+/g, '_');
const csvCell = (text: string) => (/[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);

interface UseExpressionGradientArgs {
  // The panel is open (and the UI visible): drawing can be armed.
  open: boolean;
  uuid: string | null;
  // The tissue being loaded, which the expression readers key on.
  expressionUuid: string | null;
  rootUrl: string;
  isSpatialData: boolean;
  elements?: SpatialDataElementNames;
  cellsReady: boolean;
  nCells: number;
  selectCellsAlongPath: (
    path: number[],
    halfWidth: number,
  ) => Promise<{ indices: Uint32Array; distances: Float32Array }>;
  // Which cells the Cells layer draws; a new value re-runs the band query.
  drawnCellGroups: unknown;
  // The tissue has a Transcripts layer, where the genes to chart are picked.
  transcriptsAvailable: boolean;
  // The Cells layer's annotation and its colors, for the cell-types chart.
  cellsDataState: CellsDataStateType;
  cellAnnotationsColorMap: Record<string, RGB>;
  cellColorOverrides: Record<string, RGB>;
  onOpenCells: () => void;
  onOpenSettings: () => void;
  // µm per world unit (the image's pixel size).
  umPerUnit: number;
  // World-to-screen scale exponent of the detail view, for the drawing preview.
  zoom: number;
  transcriptSelection: TranscriptsDropdownSelectionType;
  transcriptColors: Record<string, number[]>;
  geneGroups: GeneGroup[];
  onOpenTranscripts: () => void;
  tissueLabel: string;
}

// Expression gradients: draw a path, take the cells in a band around it, and chart one
// gene's per-cell expression against distance along it, beside the path on the
// tissue. Mirrors useLassoTool: owns its state and returns the deck layers plus
// the sidebar content.
export const useExpressionGradient = ({
  open,
  uuid,
  expressionUuid,
  rootUrl,
  isSpatialData,
  elements,
  cellsReady,
  nCells,
  selectCellsAlongPath,
  drawnCellGroups,
  transcriptsAvailable,
  cellsDataState,
  cellAnnotationsColorMap,
  cellColorOverrides,
  onOpenCells,
  onOpenSettings,
  umPerUnit,
  zoom,
  transcriptSelection,
  transcriptColors,
  geneGroups,
  onOpenTranscripts,
  tissueLabel,
}: UseExpressionGradientArgs) => {
  const [drawing, setDrawing] = useState(false);
  // Collapsed to start. Lives here, not in the panel, so it stays as left when the panel reopens.
  const [helpOpen, setHelpOpen] = useState(false);
  const [path, setPath] = useState<LinePath | null>(null);
  const [hits, setHits] = useState<Hits | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [geneChoice, setGeneChoice] = useState<string | null>(null);
  // The cell types unchecked in the legend (by label, so they survive re-binning).
  const [hiddenTypes, setHiddenTypes] = useState<ReadonlySet<string>>(NO_TYPES);
  const [modeChoice, setMode] = usePerDatasetState<ChartMode>(uuid, 'gene');
  const [categoryStyle, setCategoryStyle] = usePerDatasetState<CategoryStyle>(uuid, 'lines');
  const [widthUm, setWidthUm] = usePerDatasetState<number>(uuid, 50);
  const [binUm, setBinUm] = usePerDatasetState<number>(uuid, DEFAULT_BIN_UM);
  const [side, setSide] = usePerDatasetState<ChartSide>(uuid, 'left');
  const [color, setColor] = usePerDatasetState<RGB>(uuid, DEFAULT_LINE_COLOR);
  const [bandEdge, setBandEdge] = usePerDatasetState<RGB>(uuid, DEFAULT_BAND_EDGE);
  const [showGrid, setShowGrid] = usePerDatasetState<boolean>(uuid, true);
  const [ink, setInk] = usePerDatasetState<RGB>(uuid, DEFAULT_INK);
  const [backdrop, setBackdrop] = usePerDatasetState<RGB>(uuid, DEFAULT_BACKDROP);
  const [backdropOpacity, setBackdropOpacity] = usePerDatasetState<number>(
    uuid,
    DEFAULT_BACKDROP_OPACITY,
  );
  const [groupOpen, setGroupOpen] = usePerDatasetState<Record<string, boolean>>(uuid, {});

  useEffect(() => {
    if (!open) setDrawing(false);
  }, [open]);

  // A line belongs to one tissue.
  const generationRef = useRef(0);
  useEffect(() => {
    generationRef.current++;
    setPath(null);
    setHits(null);
    setError(null);
  }, [uuid]);

  // --- Can this tissue's expression be read one gene at a time? ---
  const [layout, setLayout] = useState<{ key: string; layout: ExpressionMatrixLayout } | null>(
    null,
  );
  const layoutKey = expressionUuid ? `${rootUrl}\0${expressionUuid}` : null;
  useEffect(() => {
    if (!expressionUuid || !layoutKey) return;
    let cancelled = false;
    const probe = isSpatialData
      ? probeSpatialDataExpressionMatrix(rootUrl, expressionUuid, elements)
      : probeCellExpressionMatrix(rootUrl, expressionUuid);
    probe.then((l) => {
      if (!cancelled) setLayout({ key: layoutKey, layout: l });
    });
    return () => {
      cancelled = true;
    };
  }, [rootUrl, expressionUuid, layoutKey, isSpatialData, elements]);
  const probed = layout?.key === layoutKey ? layout.layout : undefined;
  const geneReason = geneUnavailableReason(transcriptsAvailable, probed);
  const geneReady = !geneReason && probed !== undefined;
  // Without a gene chart to draw, the panel charts the cells.
  const mode: ChartMode = geneReason ? 'celltypes' : modeChoice;

  // --- The band ---
  const halfWidth = halfWidthWorld(widthUm, umPerUnit);
  const queryHalfWidth = useSettled(halfWidth, WIDTH_DEBOUNCE_MS);
  const linePoints = path && path.uuid === uuid ? path.points : null;

  useEffect(() => {
    if (!linePoints || !cellsReady || !(queryHalfWidth > 0)) return;
    const generation = ++generationRef.current;
    setError(null);
    selectCellsAlongPath(linePoints, queryHalfWidth)
      .then(({ indices, distances }) => {
        if (generation !== generationRef.current) return;
        setHits({ path: linePoints, halfWidth: queryHalfWidth, indices, distances });
      })
      .catch((err) => {
        if (generation !== generationRef.current) return;
        console.error('Expression gradient selection failed:', err);
        setError(err instanceof Error ? err.message : 'Finding the cells failed');
      });
  }, [linePoints, cellsReady, queryHalfWidth, selectCellsAlongPath, drawnCellGroups]);
  // Hits for an older line are never shown; for the same line at an older width
  // they stay up until the new ones arrive.
  const currentHits = hits && hits.path === linePoints ? hits : null;

  const complete = useCallback(
    (points: number[]) => {
      setDrawing(false);
      if (!uuid) return;
      setHits(null);
      setPath({ uuid, points });
    },
    [uuid],
  );

  const clear = useCallback(() => {
    generationRef.current++;
    setPath(null);
    setHits(null);
    setError(null);
  }, []);

  // --- The gene ---
  const geneLabels = useMemo(() => transcriptSelection.map((g) => g.label), [transcriptSelection]);
  const gene = geneChoice && geneLabels.includes(geneChoice) ? geneChoice : (geneLabels[0] ?? null);
  // Read only once there is a line to chart it along, in gene mode.
  const loadGene = mode === 'gene' && geneReady && linePoints ? gene : null;
  const allenExpression = useCellExpressionData(
    rootUrl,
    isSpatialData ? null : expressionUuid,
    loadGene,
  );
  const spatialExpression = useSpatialDataCellExpression(
    rootUrl,
    isSpatialData ? expressionUuid : null,
    loadGene,
    elements,
  );
  const expression = isSpatialData ? spatialExpression : allenExpression;
  const values = expression.expressionValues;
  // A column with another row count does not index these cell outlines (an
  // alternative segmentation).
  const mismatch = !!values && values.length !== nCells;

  const options = useMemo<GeneOption[]>(
    () =>
      geneLabels.map((label) => ({
        key: `gene:${label}`,
        label,
        active: label === gene,
        onSelect: () => setGeneChoice(label),
        color: transcriptColors[label] as RGB | undefined,
      })),
    [geneLabels, gene, transcriptColors],
  );

  // --- The cell annotation (cell-types mode) ---
  const annotation = cellsDataState.cellAnnotationsSelection;
  const continuous = cellsDataState.annotationType === 'continuous';
  const cats = cellsDataState.cellAnnotationsCats;
  const annotationValues = continuous ? (cellsDataState.continuousValues ?? null) : null;
  const wantTypes = mode === 'celltypes' && !!linePoints && !!annotation;
  // Each cell's category, built once per annotation (one pass over every cell).
  const cellCodes = useMemo(
    () =>
      wantTypes && !continuous && cats.length > 0
        ? cellCodesFor(cellsDataState.cellAnnotationsCodes, cats.length, nCells)
        : null,
    [wantTypes, continuous, cats.length, cellsDataState.cellAnnotationsCodes, nCells],
  );
  const annotationMismatch =
    wantTypes &&
    (continuous
      ? !!annotationValues && annotationValues.length !== nCells
      : !!cellCodes?.outOfRange);
  const annotationLoading =
    wantTypes && (continuous ? !annotationValues : cats.length === 0) && !annotationMismatch;

  // --- The chart ---
  const length = useMemo(() => {
    if (!linePoints) return 0;
    const cum = cumulativeLengths(linePoints);
    return cum[cum.length - 1] ?? 0;
  }, [linePoints]);
  const binWorld = binUm / umPerUnit;
  // Mean ± SE bins: the gene in gene mode, a continuous annotation in cell-types mode.
  const meanValues =
    mode === 'gene'
      ? values && !mismatch
        ? values
        : null
      : wantTypes && continuous && !annotationMismatch
        ? annotationValues
        : null;
  const bins = useMemo(() => {
    if (!currentHits || !meanValues || !(length > 0)) return null;
    return gradientBins(currentHits.indices, currentHits.distances, meanValues, length, binWorld);
  }, [currentHits, meanValues, length, binWorld]);
  const typeBins = useMemo(() => {
    if (!currentHits || !cellCodes || cellCodes.outOfRange || !(length > 0)) return null;
    return categoryBins(
      currentHits.indices,
      currentHits.distances,
      cellCodes.cellCodes,
      cats.length,
      length,
      binWorld,
    );
  }, [currentHits, cellCodes, cats.length, length, binWorld]);

  // Each slot's color: the Cells layer's, then gray for cells with no label.
  const slotColors = useMemo<RGB[]>(
    () => [
      ...cats.map(
        (cat) => cellColorOverrides[cat] || cellAnnotationsColorMap[cat] || FALLBACK_TYPE_COLOR,
      ),
      UNLABELED_COLOR,
    ],
    [cats, cellColorOverrides, cellAnnotationsColorMap],
  );
  // The types in the band, largest share first (the bottom of the stack); cells
  // with no label always last.
  const legend = useMemo<LegendEntry[] | null>(() => {
    if (!typeBins || typeBins.cells === 0) return null;
    const { counts, slots, n } = typeBins;
    const totals = new Float64Array(slots);
    for (let b = 0; b < n.length; b++)
      for (let c = 0; c < slots; c++) totals[c] += counts[b * slots + c];
    const entries: LegendEntry[] = [];
    for (let c = 0; c < slots - 1; c++) {
      if (totals[c] > 0)
        entries.push({ slot: c, label: cats[c], color: slotColors[c], count: totals[c] });
    }
    entries.sort((x, y) => y.count - x.count);
    if (totals[slots - 1] > 0)
      entries.push({
        slot: slots - 1,
        label: UNLABELED,
        color: slotColors[slots - 1],
        count: totals[slots - 1],
      });
    return entries.map((e) => ({ ...e, share: e.count / typeBins.cells }));
  }, [typeBins, cats, slotColors]);

  const yTitle =
    mode === 'gene' ? (gene ? `${gene} expression` : null) : (annotation?.label ?? null);
  // The band's width as set, for its axis label on the tissue and the panel's note.
  const widthText = `${widthUm} µm`;
  const bandLabel = `Band width ${widthText}`;
  const meanChart = useMemo(
    () =>
      bins && linePoints && yTitle && bins.cells > 0
        ? buildGradientChart({
            path: linePoints,
            halfWidth,
            bins,
            umPerUnit,
            side,
            gene: gene ?? '',
            yTitle,
            grid: showGrid,
            bandLabel,
          })
        : null,
    [bins, linePoints, yTitle, gene, halfWidth, umPerUnit, side, showGrid, bandLabel],
  );
  // The slots left checked; null while every type in the band is, so the chart draws all.
  const shownSlots = useMemo(() => {
    if (!legend?.some((e) => hiddenTypes.has(e.label))) return null;
    return new Set(legend.filter((e) => !hiddenTypes.has(e.label)).map((e) => e.slot));
  }, [legend, hiddenTypes]);
  useEffect(() => {
    setHiddenTypes(NO_TYPES);
  }, [annotation?.value, uuid]);
  const toggleType = useCallback((label: string, show: boolean) => {
    setHiddenTypes((prev) => {
      const next = new Set(prev);
      if (show) next.delete(label);
      else next.add(label);
      return next;
    });
  }, []);
  const showAllTypes = useCallback(
    (show: boolean) => setHiddenTypes(show ? NO_TYPES : new Set(legend?.map((e) => e.label))),
    [legend],
  );
  const typeChart = useMemo(
    () =>
      typeBins && legend && linePoints && annotation
        ? buildCategoryChart({
            path: linePoints,
            halfWidth,
            bins: typeBins,
            order: legend.map((e) => e.slot),
            style: categoryStyle,
            umPerUnit,
            side,
            title: annotation.label,
            shown: shownSlots,
            grid: showGrid,
            bandLabel,
          })
        : null,
    [
      typeBins,
      legend,
      linePoints,
      annotation,
      halfWidth,
      categoryStyle,
      umPerUnit,
      side,
      shownSlots,
      showGrid,
      bandLabel,
    ],
  );
  const chart: ChartFrame | null = mode === 'gene' || continuous ? meanChart : typeChart;
  const geneColor: RGB = useMemo(() => {
    const c = gene ? transcriptColors[gene] : undefined;
    return c && c.length >= 3 ? [c[0], c[1], c[2]] : FALLBACK_GENE_COLOR;
  }, [gene, transcriptColors]);
  const curveColor = mode === 'gene' ? geneColor : FALLBACK_GENE_COLOR;

  const lineLayers = useMemo(() => {
    if (!linePoints) return [];
    const data = [toPoints(linePoints)];
    const ends = [
      { text: 'A', position: data[0][0] },
      { text: 'B', position: data[0][data[0].length - 1] },
    ];
    return [
      new PathLayer({
        id: 'gradient-band',
        data,
        getPath: (d: Point[]) => d,
        getColor: [...color, BAND_ALPHA],
        getWidth: halfWidth * 2,
        widthUnits: 'common',
        jointRounded: true,
        capRounded: false,
        pickable: false,
      }),
      new PathLayer({
        id: 'gradient-band-edge',
        data: [bandOutline(linePoints, halfWidth)],
        getPath: (d: Point[]) => d,
        getColor: [...bandEdge, 230],
        getWidth: 1.5,
        widthUnits: 'pixels',
        getDashArray: BAND_DASH,
        dashJustified: true,
        extensions: DASH_EXTENSIONS,
        pickable: false,
      }),
      new PathLayer({
        id: 'gradient-line',
        data,
        getPath: (d: Point[]) => d,
        getColor: [...color, 255],
        getWidth: 2,
        widthUnits: 'pixels',
        jointRounded: true,
        pickable: false,
      }),
      new ScatterplotLayer({
        id: 'gradient-points',
        data: data[0],
        getPosition: (d: Point) => d,
        getRadius: 4,
        radiusUnits: 'pixels',
        getFillColor: [...color, 255],
        stroked: true,
        getLineColor: OUTLINE,
        lineWidthUnits: 'pixels',
        getLineWidth: 1,
        pickable: false,
      }),
      new TextLayer({
        id: 'gradient-ends',
        data: ends,
        getText: (d: { text: string }) => d.text,
        getPosition: (d: { position: Point }) => d.position,
        getSize: 14,
        getPixelOffset: [10, -10],
        getColor: [...ink, 235],
        fontFamily: CHART_FONT,
        fontWeight: 600,
        fontSettings: { sdf: true },
        outlineWidth: 3,
        outlineColor: haloFor(ink),
        pickable: false,
      }),
    ];
  }, [linePoints, halfWidth, color, bandEdge, ink]);

  const chartLayers = useMemo(() => {
    if (!chart) return [];
    const textLayer = (id: string, labels: ChartLabel[], fontWeight: number) =>
      new TextLayer({
        id,
        data: labels,
        getText: (d: ChartLabel) => d.text,
        getPosition: (d: ChartLabel) => d.position,
        getAngle: (d: ChartLabel) => d.angle,
        getTextAnchor: (d: ChartLabel) => d.anchor,
        getAlignmentBaseline: 'center',
        getSize: chart.fontSize,
        sizeUnits: 'common',
        // Readable when zoomed out, not shouting when zoomed in.
        sizeMinPixels: 10,
        sizeMaxPixels: 18,
        getColor: [...ink, 235],
        fontFamily: CHART_FONT,
        fontWeight,
        // µ is outside the default ASCII atlas.
        characterSet: 'auto',
        fontSettings: { sdf: true },
        outlineWidth: 2,
        outlineColor: haloFor(ink),
        pickable: false,
      });
    // The mean ± SE series, or the cell types, between the backdrop and the axes.
    const series =
      meanChart && chart === meanChart
        ? [
            new SolidPolygonLayer({
              id: 'gradient-chart-se',
              data: meanChart.band,
              getPolygon: (d: Point[]) => d,
              getFillColor: [...curveColor, 80],
              pickable: false,
            }),
          ]
        : typeChart && chart === typeChart
          ? [
              new SolidPolygonLayer({
                id: 'gradient-chart-areas',
                data: typeChart.areas,
                getPolygon: (d: SlotShape) => d.points,
                getFillColor: (d: SlotShape) => [...slotColors[d.slot], 220],
                updateTriggers: { getFillColor: slotColors },
                pickable: false,
              }),
            ]
          : [];
    const marks =
      meanChart && chart === meanChart
        ? [
            new PathLayer({
              id: 'gradient-chart-curve',
              data: meanChart.curve,
              getPath: (d: Point[]) => d,
              getColor: [...curveColor, 255],
              getWidth: 2.5,
              widthUnits: 'pixels',
              jointRounded: true,
              capRounded: true,
              pickable: false,
            }),
            new ScatterplotLayer({
              id: 'gradient-chart-dots',
              data: meanChart.dots,
              getPosition: (d: Point) => d,
              getRadius: 2.5,
              radiusUnits: 'pixels',
              getFillColor: [...curveColor, 255],
              stroked: true,
              getLineColor: OUTLINE,
              lineWidthUnits: 'pixels',
              getLineWidth: 0.5,
              pickable: false,
            }),
          ]
        : typeChart && chart === typeChart
          ? [
              new PathLayer({
                id: 'gradient-chart-type-lines',
                data: typeChart.lines,
                getPath: (d: SlotShape) => d.points,
                getColor: (d: SlotShape) => [...slotColors[d.slot], 255],
                updateTriggers: { getColor: slotColors },
                getWidth: 2,
                widthUnits: 'pixels',
                jointRounded: true,
                capRounded: true,
                pickable: false,
              }),
              new ScatterplotLayer({
                id: 'gradient-chart-type-dots',
                data: typeChart.dots,
                getPosition: (d: { position: Point }) => d.position,
                getRadius: 2,
                radiusUnits: 'pixels',
                getFillColor: (d: { slot: number }) => [...slotColors[d.slot], 255],
                updateTriggers: { getFillColor: slotColors },
                stroked: true,
                getLineColor: OUTLINE,
                lineWidthUnits: 'pixels',
                getLineWidth: 0.5,
                pickable: false,
              }),
            ]
          : [];
    return [
      new SolidPolygonLayer({
        id: 'gradient-chart-frame',
        data: [chart.frame],
        getPolygon: (d: Point[]) => d,
        getFillColor: [...backdrop, Math.round(backdropOpacity * 255)],
        pickable: false,
      }),
      new PathLayer({
        id: 'gradient-chart-grid',
        data: chart.grid,
        getPath: (d: Point[]) => d,
        getColor: [...ink, 110],
        getWidth: 0.75,
        widthUnits: 'pixels',
        pickable: false,
      }),
      ...series,
      new PathLayer({
        id: 'gradient-chart-axes',
        data: [...chart.axes, ...chart.ticks],
        getPath: (d: Point[]) => d,
        getColor: [...ink, 235],
        getWidth: 1.5,
        widthUnits: 'pixels',
        pickable: false,
      }),
      ...marks,
      textLayer(
        'gradient-chart-ticks',
        chart.labels.filter((l) => !l.title),
        400,
      ),
      textLayer(
        'gradient-chart-titles',
        chart.labels.filter((l) => l.title),
        600,
      ),
    ];
  }, [chart, meanChart, typeChart, curveColor, slotColors, ink, backdrop, backdropOpacity]);

  // Band and its edges beneath, chart over them, the line on top.
  const layers = useMemo(
    () => [...lineLayers.slice(0, 2), ...chartLayers, ...lineLayers.slice(2)].filter(Boolean),
    [lineLayers, chartLayers],
  );

  const status = !linePoints
    ? null
    : !currentHits
      ? 'Finding cells along the line…'
      : mode === 'gene'
        ? gene && !geneReady
          ? 'Checking the count matrix…'
          : gene && !expression.settled && loadGene
            ? `Loading ${gene} expression…`
            : null
        : annotationLoading
          ? 'Loading cell annotations…'
          : null;
  const lineError =
    error ??
    (mode === 'gene'
      ? mismatch
        ? 'The expression matrix does not match the current segmentation.'
        : linePoints && gene && expression.settled && !values
          ? `No per-cell expression found for ${gene}.`
          : null
      : annotationMismatch
        ? 'These annotations do not match the current segmentation.'
        : null);

  // The binned chart as CSV, one row per bin.
  const download = useMemo(() => {
    const binUmActual = (b: { width: number }) => b.width * umPerUnit;
    const edges = (w: number, b: number) => [(b * w).toFixed(2), ((b + 1) * w).toFixed(2)];
    const meanCsv = (mb: GradientBins, name: string) => {
      const w = binUmActual(mb);
      const rows = Array.from(mb.n, (n, b) =>
        [...edges(w, b), n, n > 0 ? mb.mean[b] : '', n > 0 ? mb.se[b] : ''].join(','),
      );
      return `start_um,end_um,n_cells,${csvCell(`mean_${name}`)},${csvCell(`se_${name}`)}\n${rows.join('\n')}\n`;
    };
    const typeCsv = (tb: CategoryBins) => {
      const w = binUmActual(tb);
      const header = [
        'start_um',
        'end_um',
        'n_cells',
        ...cats.map((c) => `${c}_count`),
        'unlabeled_count',
      ];
      const rows = Array.from(tb.n, (n, b) =>
        [...edges(w, b), n, ...tb.counts.subarray(b * tb.slots, (b + 1) * tb.slots)].join(','),
      );
      return `${header.map(csvCell).join(',')}\n${rows.join('\n')}\n`;
    };
    let text: string | null = null;
    let name: string | null = null;
    if (mode === 'gene' && bins && gene) {
      text = meanCsv(bins, gene);
      name = gene;
    } else if (mode === 'celltypes' && annotation) {
      name = annotation.label;
      if (continuous && bins) text = meanCsv(bins, annotation.label);
      else if (!continuous && typeBins) text = typeCsv(typeBins);
    }
    if (text === null || name === null) return null;
    const csv = text;
    const file = `${safeFileName(`${tissueLabel}_${name}`)}_gradient.csv`;
    return () => saveAs(new Blob([csv], { type: 'text/csv;charset=utf-8' }), file);
  }, [mode, bins, typeBins, gene, annotation, continuous, cats, umPerUnit, tissueLabel]);

  const renderControls = () => (
    <ExpressionGradientMenu
      cellsReady={cellsReady}
      drawing={drawing}
      onToggleDrawing={() => setDrawing((d) => !d)}
      helpOpen={helpOpen}
      onHelpOpenChange={setHelpOpen}
      hasLine={!!linePoints}
      onClear={clear}
      mode={mode}
      onModeChange={setMode}
      geneDisabledReason={geneReason}
      options={options}
      geneGroups={geneGroups}
      groupOpen={groupOpen}
      setGroupOpen={setGroupOpen}
      onOpenTranscripts={onOpenTranscripts}
      annotationLabel={annotation?.label ?? null}
      annotationContinuous={continuous}
      legend={legend}
      hiddenTypes={hiddenTypes}
      onToggleType={toggleType}
      onShowAllTypes={showAllTypes}
      onOpenCells={onOpenCells}
      onOpenSettings={onOpenSettings}
      widthText={widthText}
      binUm={binUm}
      status={status}
      error={lineError}
      cellCount={currentHits ? currentHits.indices.length : null}
      lengthUm={linePoints ? length * umPerUnit : null}
      onDownload={download}
    />
  );

  const renderSettings = () => (
    <ExpressionGradientSettings
      color={color}
      onColorChange={setColor}
      bandEdge={bandEdge}
      onBandEdgeChange={setBandEdge}
      ink={ink}
      onInkChange={setInk}
      backdrop={backdrop}
      onBackdropChange={setBackdrop}
      backdropOpacity={backdropOpacity}
      onBackdropOpacityChange={setBackdropOpacity}
      side={side}
      onSideChange={setSide}
      binUm={binUm}
      onBinUmChange={setBinUm}
      showGrid={showGrid}
      onShowGridChange={setShowGrid}
      widthUm={widthUm}
      onWidthUmChange={setWidthUm}
      categoryStyle={categoryStyle}
      onCategoryStyleChange={setCategoryStyle}
    />
  );

  return {
    layers,
    renderControls,
    renderSettings,
    // Drawing needs cells to take; what is charted can be picked after.
    drawing: drawing && cellsReady,
    complete,
    maxPoints: MAX_PATH_POINTS,
    color,
    // The band's full width on screen, for the drawing preview.
    bandWidthPx: halfWidth * 2 * 2 ** zoom,
    hasLine: !!linePoints,
  };
};
