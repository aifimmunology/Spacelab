import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PathLayer, ScatterplotLayer, SolidPolygonLayer, TextLayer } from '@deck.gl/layers';

import type { SpatialDataElementNames, TranscriptsDropdownSelectionType } from '../config/types';
import type { GeneGroup } from '../utils/geneGroups';
import {
  type ChartLabel,
  type ChartSide,
  DEFAULT_BIN_UM,
  MAX_PATH_POINTS,
  type Point,
  type WidthMode,
  buildGradientChart,
  cumulativeLengths,
  halfWidthWorld,
  gradientBins,
} from '../utils/expressionGradient';
import { usePerDatasetState } from '../utils/usePerDatasetState';
import ExpressionGradientSettings from '../ui/ExpressionGradientSettings';
import { ExpressionGradientMenu } from '../ui/ExpressionGradientMenu';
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
const BAND_ALPHA = 45;
// The chart's axes and text, and its backdrop: dark and translucent by default, so
// it reads over bright and dark tissue.
const DEFAULT_INK: RGB = [255, 255, 255];
const DEFAULT_BACKDROP: RGB = [0, 0, 0];
const DEFAULT_BACKDROP_OPACITY = 0.47;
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

// Why a tissue's expression matrix can't feed an expression gradient, or null if it can.
const unavailableReason = (layout: ExpressionMatrixLayout | undefined): string | null => {
  if (layout === undefined) return 'Checking the expression matrix…';
  if (layout === 'dense' || layout === 'csc') return null;
  if (layout === null)
    return 'Expression gradients need per-cell gene expression, which this data set does not have';
  return `Expression gradients need a dense or CSC expression matrix; this data set's is ${layout === 'csr' ? 'CSR' : layout}`;
};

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
  cellSizeWorld: number;
  selectCellsAlongPath: (
    path: number[],
    halfWidth: number,
  ) => Promise<{ indices: Uint32Array; distances: Float32Array }>;
  // Which cells the Cells layer draws; a new value re-runs the band query.
  drawnCellGroups: unknown;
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
  cellSizeWorld,
  selectCellsAlongPath,
  drawnCellGroups,
  umPerUnit,
  zoom,
  transcriptSelection,
  transcriptColors,
  geneGroups,
  onOpenTranscripts,
  tissueLabel,
}: UseExpressionGradientArgs) => {
  const [drawing, setDrawing] = useState(false);
  const [path, setPath] = useState<LinePath | null>(null);
  const [hits, setHits] = useState<Hits | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [geneChoice, setGeneChoice] = useState<string | null>(null);
  const [widthMode, setWidthMode] = usePerDatasetState<WidthMode>(uuid, 'um');
  const [widthUm, setWidthUm] = usePerDatasetState<number>(uuid, 20);
  const [widthCells, setWidthCells] = usePerDatasetState<number>(uuid, 3);
  const [binUm, setBinUm] = usePerDatasetState<number>(uuid, DEFAULT_BIN_UM);
  const [side, setSide] = usePerDatasetState<ChartSide>(uuid, 'left');
  const [color, setColor] = usePerDatasetState<RGB>(uuid, DEFAULT_LINE_COLOR);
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
  const reason = unavailableReason(layout?.key === layoutKey ? layout.layout : undefined);
  const available = reason === null;

  // --- The band ---
  const width = widthMode === 'um' ? widthUm : widthCells;
  const setWidth = widthMode === 'um' ? setWidthUm : setWidthCells;
  const halfWidth = halfWidthWorld(widthMode, width, umPerUnit, cellSizeWorld);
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
  // Read only once there is a line to chart it along.
  const loadGene = available && linePoints ? gene : null;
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

  // --- The chart ---
  const length = useMemo(() => {
    if (!linePoints) return 0;
    const cum = cumulativeLengths(linePoints);
    return cum[cum.length - 1] ?? 0;
  }, [linePoints]);
  const bins = useMemo(() => {
    if (!currentHits || !values || mismatch || !(length > 0)) return null;
    return gradientBins(
      currentHits.indices,
      currentHits.distances,
      values,
      length,
      binUm / umPerUnit,
    );
  }, [currentHits, values, mismatch, length, binUm, umPerUnit]);
  const chart = useMemo(
    () =>
      bins && linePoints && gene && bins.cells > 0
        ? buildGradientChart({ path: linePoints, halfWidth, bins, umPerUnit, side, gene })
        : null,
    [bins, linePoints, gene, halfWidth, umPerUnit, side],
  );
  const geneColor: RGB = useMemo(() => {
    const c = gene ? transcriptColors[gene] : undefined;
    return c && c.length >= 3 ? [c[0], c[1], c[2]] : FALLBACK_GENE_COLOR;
  }, [gene, transcriptColors]);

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
  }, [linePoints, halfWidth, color, ink]);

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
    return [
      new SolidPolygonLayer({
        id: 'gradient-chart-frame',
        data: [chart.frame],
        getPolygon: (d: Point[]) => d,
        getFillColor: [...backdrop, Math.round(backdropOpacity * 255)],
        pickable: false,
      }),
      new SolidPolygonLayer({
        id: 'gradient-chart-se',
        data: chart.band,
        getPolygon: (d: Point[]) => d,
        getFillColor: [...geneColor, 80],
        pickable: false,
      }),
      new PathLayer({
        id: 'gradient-chart-axes',
        data: [...chart.axes, ...chart.ticks],
        getPath: (d: Point[]) => d,
        getColor: [...ink, 235],
        getWidth: 1.5,
        widthUnits: 'pixels',
        pickable: false,
      }),
      new PathLayer({
        id: 'gradient-chart-curve',
        data: chart.curve,
        getPath: (d: Point[]) => d,
        getColor: [...geneColor, 255],
        getWidth: 2.5,
        widthUnits: 'pixels',
        jointRounded: true,
        capRounded: true,
        pickable: false,
      }),
      new ScatterplotLayer({
        id: 'gradient-chart-dots',
        data: chart.dots,
        getPosition: (d: Point) => d,
        getRadius: 2.5,
        radiusUnits: 'pixels',
        getFillColor: [...geneColor, 255],
        stroked: true,
        getLineColor: OUTLINE,
        lineWidthUnits: 'pixels',
        getLineWidth: 0.5,
        pickable: false,
      }),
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
  }, [chart, geneColor, ink, backdrop, backdropOpacity]);

  // Band beneath, chart over it, the line on top.
  const layers = useMemo(
    () => [lineLayers[0], ...chartLayers, ...lineLayers.slice(1)].filter(Boolean),
    [lineLayers, chartLayers],
  );

  const status = !linePoints
    ? null
    : !currentHits
      ? 'Finding cells along the line…'
      : gene && !expression.settled && loadGene
        ? `Loading ${gene} expression…`
        : null;
  const lineError =
    error ??
    (mismatch
      ? 'The expression matrix does not match the current segmentation.'
      : linePoints && gene && expression.settled && !values
        ? `No per-cell expression found for ${gene}.`
        : null);

  const renderControls = () => (
    <ExpressionGradientMenu
      cellsReady={cellsReady}
      drawing={drawing}
      onToggleDrawing={() => setDrawing((d) => !d)}
      hasLine={!!linePoints}
      onClear={clear}
      widthMode={widthMode}
      onWidthModeChange={setWidthMode}
      width={width}
      onWidthChange={setWidth}
      options={options}
      geneGroups={geneGroups}
      groupOpen={groupOpen}
      setGroupOpen={setGroupOpen}
      onOpenTranscripts={onOpenTranscripts}
      status={status}
      error={lineError}
      cellCount={currentHits ? currentHits.indices.length : null}
      lengthUm={linePoints ? length * umPerUnit : null}
      bins={bins}
      umPerUnit={umPerUnit}
      gene={gene}
      fileStem={tissueLabel}
    />
  );

  const renderSettings = () => (
    <ExpressionGradientSettings
      color={color}
      onColorChange={setColor}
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
    />
  );

  return {
    layers,
    renderControls,
    renderSettings,
    // Drawing needs a gene to chart and cells to take.
    drawing: drawing && cellsReady && available,
    complete,
    maxPoints: MAX_PATH_POINTS,
    color,
    // The band's full width on screen, for the drawing preview.
    bandWidthPx: halfWidth * 2 * 2 ** zoom,
    hasLine: !!linePoints,
    available,
    unavailableReason: reason,
  };
};
