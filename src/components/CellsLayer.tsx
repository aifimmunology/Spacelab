import type React from 'react';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { SolidPolygonLayer, PathLayer, ScatterplotLayer } from '@deck.gl/layers';

import type {
  CellAnnotationsColorMapType,
  CellsDataStateType,
  PolygonResolutionModeType,
  PolygonResolutionLevelType,
  PolygonCullStateType,
  binaryPolygonDataType,
  CellAnnotationOptionType,
  CelltypeHierarchy,
  DataSource,
  SecondaryAnnotationState,
  PolygonPickingInfo,
  SegmentationOption,
  ZarrGroupSource,
} from '../config/types';
import {
  allenCellsSource,
  allenSegmentationsSource,
  usePolygonData,
  loadCellAnnotationOptions,
  loadCellAnnotationColumn,
  loadCellCount,
} from './dataLoaders';
import {
  useSpatialDataPolygonData,
  useSpatialDataSidecars,
  loadSpatialDataCellAnnotationOptions,
  loadSpatialDataCellAnnotationColumn,
  loadSpatialDataCellCount,
  loadSpatialDataShapesSource,
} from './spatialDataLoaders';
import {
  ANNOTATION_COLORS,
  POLYGON_RESOLUTION_STRIDES,
  MIN_POLYGON_DISTINCT_VERTICES,
  POLYGON_AUTO_RESOLUTION_PX,
  POLYGON_AUTO_RESOLUTION_HYSTERESIS,
  POLYGON_NOMINAL_CELL_EXTENT,
  POLYGON_CULL_PADDING,
  POLYGON_CULL_DEBOUNCE_MS,
  MAX_PLOTTABLE_CATEGORIES,
} from '../config/constants';
import {
  crossTabulate,
  numericToCategoricalCodes,
  separateGroups,
  toCellCodes,
  valueToViridis,
  valueToScale,
  VIRIDIS_STOPS,
  formatContinuousValue,
  viewportWorldBounds,
  viewZoomScalar,
  padBounds,
  boundsContain,
  autoPolygonResolution,
  polygonResolutionLevels,
} from '../utils/functions';
import { parseCellTypeHierarchy } from '../utils/cellTypeHierarchy';
import { getPolygonTooltip } from '../utils/tooltips';
import { revealProps } from './revealLayers';
import { CellsLayerMenu, CellsLayerSettings } from '../ui/CellsLayerMenu';
import SecondaryHeatmap from './SecondaryHeatmap';
import { legendGroups } from '../utils/legendOrder';
import { parseCellsSlice, type ShareSlice } from '../utils/shareState';

// Color of a segmentation drawn without annotations: its polygon count doesn't
// match the cell table. Same as the "All cells" category.
const SINGLE_SEGMENTATION_COLOR = ANNOTATION_COLORS[0];
// The fixed build parameters for "view as points" (see buildCull).
const POINTS_CULL: PolygonCullStateType = { level: 'low', bounds: null };

// deck.gl treats a new `data` object as new geometry and re-tessellates and
// re-uploads all of it, so each built group maps to one data object for as long
// as its buffers live; opacity, color or visibility changes then reuse it.
type PolygonGroup = binaryPolygonDataType[string];
type BinaryLayerData = {
  length: number;
  startIndices?: Uint32Array;
  attributes: Record<string, { value: Float32Array; size: number } | Uint32Array>;
};
const polygonDataCache = new WeakMap<Float32Array, BinaryLayerData>();
const pathDataCache = new WeakMap<Float32Array, BinaryLayerData>();
const polygonData = (g: PolygonGroup) => {
  let d = polygonDataCache.get(g.positions);
  if (!d) {
    const getPolygon = { value: g.positions, size: 2 };
    d = {
      length: g.length,
      startIndices: g.startIndices,
      attributes: g.indices ? { getPolygon, indices: g.indices } : { getPolygon },
    };
    polygonDataCache.set(g.positions, d);
  }
  return d;
};
const pointsDataCache = new WeakMap<Float32Array, BinaryLayerData>();
const pointsData = (g: PolygonGroup) => {
  let d = pointsDataCache.get(g.positions);
  if (!d) {
    d = { length: g.length, attributes: { getPosition: { value: g.positions, size: 2 } } };
    pointsDataCache.set(g.positions, d);
  }
  return d;
};
const pathData = (g: PolygonGroup) => {
  let d = pathDataCache.get(g.positions);
  if (!d) {
    d = {
      length: g.length,
      startIndices: g.startIndices,
      attributes: { getPath: { value: g.positions, size: 2 } },
    };
    pathDataCache.set(g.positions, d);
  }
  return d;
};

// Manifest "segmentations": [{ label, path }]; malformed entries are dropped.
const parseSegmentations = (raw: unknown): SegmentationOption[] =>
  Array.isArray(raw)
    ? raw
        .filter(
          (s): s is SegmentationOption =>
            !!s && typeof s.path === 'string' && s.path.length > 0 && typeof s.label === 'string',
        )
        .map((s) => ({ label: s.label, path: s.path.replace(/^\/+|\/+$/g, '') }))
    : [];

const NO_INDICES: number[] = [];
const NO_COLORS: [number, number, number][] = [];
const EMPTY_SECONDARY: SecondaryAnnotationState = {
  selection: null,
  cats: [],
  crossKey: null,
  counts: null,
};

// Prefix of the collapse keys of the secondary breakdown under each primary row, so
// they share collapsedCellGroups (and expand/collapse all) with the hierarchy groups.
const BREAKDOWN_KEY_PREFIX = '__secondary__:';

// No hierarchy: nothing is grouped.
const NO_HIERARCHY: CelltypeHierarchy = { celltype_hierarchy_levels: [], keys: {} };

// Stored as the segmentation choice when the user picks the Xenium outlines. null means
// "no choice yet", which resolves to the manifest's first segmentation when it lists any,
// so the explicit Xenium choice needs a value of its own (also what a share link records).
const XENIUM_SEGMENTATION = '__xenium__';

// Per-cell viridis RGB lookup (packed) for expression values over [min, max].
export const computeExpressionColors = (
  values: Float32Array | null,
  range: [number, number] | null,
): Uint8Array | null => {
  if (!values || !range) return null;
  const [min, max] = range;
  const out = new Uint8Array(values.length * 3);
  for (let i = 0; i < values.length; i++) {
    const [r, g, b] = valueToViridis(values[i], min, max);
    out[i * 3] = r;
    out[i * 3 + 1] = g;
    out[i * 3 + 2] = b;
  }
  return out;
};

// --- custom hook to persist state automatically by dataset UUID ---
function usePerDatasetState<T>(uuid: string | null, initialValue: T) {
  const [stateMap, setStateMap] = useState<Record<string, T>>({});
  const initRef = useRef(initialValue); // cache initial value to prevent reference loops

  // get current value from map, or fallback to the initial value
  const value = uuid && stateMap[uuid] !== undefined ? stateMap[uuid] : initRef.current;

  const setValue = useCallback(
    (action: T | ((prev: T) => T)) => {
      if (!uuid) return;
      setStateMap((prevMap) => {
        const prevVal = prevMap[uuid] !== undefined ? prevMap[uuid] : initRef.current;
        const nextVal = typeof action === 'function' ? (action as (prev: T) => T)(prevVal) : action;
        return { ...prevMap, [uuid]: nextVal };
      });
    },
    [uuid],
  );

  return [value, setValue] as const;
}

// Encapsulates all cells-layer state, data loading, the polygon worker, layer
// construction, and the cells sidebar UI. Mirrors useTranscriptsLayer.
// Expression override (driven by the transcripts layer's Expression or Scores
// view): when active, the cell polygons are colored by per-cell values (viridis),
// drawn instead of the selected annotation, which is kept and comes back when the
// overlay ends. Hiding the cells layer still hides them (it honors cellsLayerVisible).
export interface CellExpressionOverride {
  active: boolean;
  kind: 'expression' | 'scores';
  values: Float32Array | null;
  range: [number, number] | null;
  gene: string | null;
}

export const useCellsLayer = (
  selectedDatasetUUID: string | null,
  cellsLayerVisible: boolean,
  sharedValue: unknown,
  expressionOverride: CellExpressionOverride | undefined,
  // Called when the user actively changes the cell annotation, so the caller can
  // exit the transcripts "counts" expression overlay — the most recent of the two
  // is what colors the polygons.
  onCellAnnotationSelected: (() => void) | undefined,
  // The detail view's orthographic view state ({ target, zoom }). Drives the
  // zoom-based resolution level and the view-window cull. Sampled on a debounce,
  // so a pan/zoom gesture does NOT rebuild geometry per frame.
  viewStateDetail: { target?: number[]; zoom?: number | number[] } | null | undefined,
  rootUrl: string,
  dataSource: DataSource,
) => {
  const expressionActive = !!expressionOverride?.active;
  const isSpatialData = dataSource.type === 'spatialData';
  const spatialDataElements = dataSource.elements;
  // The obs reads behind the annotation dropdown, for this tissue's format.
  const annotationLoaders = isSpatialData
    ? {
        options: (uuid: string) =>
          loadSpatialDataCellAnnotationOptions(rootUrl, uuid, spatialDataElements),
        column: (uuid: string, key: string) =>
          loadSpatialDataCellAnnotationColumn(rootUrl, uuid, key, spatialDataElements),
        cellCount: (uuid: string) => loadSpatialDataCellCount(rootUrl, uuid, spatialDataElements),
      }
    : {
        options: (uuid: string) => loadCellAnnotationOptions(rootUrl, uuid),
        column: (uuid: string, key: string) => loadCellAnnotationColumn(rootUrl, uuid, key),
        cellCount: (uuid: string) => loadCellCount(rootUrl, uuid),
      };
  const [collapsedCellGroups, setCollapsedCellGroups] = useState<Record<string, boolean>>({});
  const [isLoadingPolygonAnnotations, setIsLoadingPolygonAnnotations] = useState(false);
  // Set when the picked column has too many categories to plot; shown under
  // the annotation dropdown until dismissed or another column is picked.
  const [categoryLimitAlert, setCategoryLimitAlert] = useState<string | null>(null);
  useEffect(() => {
    setCategoryLimitAlert(null);
  }, [selectedDatasetUUID]);

  const [cellAnnotationsColorMap, setCellAnnotationsColorMap] =
    usePerDatasetState<CellAnnotationsColorMapType>(selectedDatasetUUID, {});
  const [cellsDataState, setCellsDataState] = usePerDatasetState<CellsDataStateType>(
    selectedDatasetUUID,
    {
      cellAnnotationsSelection: null,
      cellAnnotationsCodes: {},
      cellAnnotationsCats: [],
      annotationType: 'categorical',
      continuousValues: null,
      continuousRange: null,
    },
  );

  const [secondaryState, setSecondaryState] = usePerDatasetState<SecondaryAnnotationState>(
    selectedDatasetUUID,
    EMPTY_SECONDARY,
  );
  const [isLoadingSecondary, setIsLoadingSecondary] = useState(false);
  const [heatmapOpen, setHeatmapOpen] = useState(false);
  const [secondaryAlert, setSecondaryAlert] = useState<string | null>(null);
  // The secondary column's per-cell codes for the open tissue only (a byte per cell),
  // kept so a new primary annotation can be re-counted without refetching. The state
  // holds just the small count matrix.
  const secondaryCodesRef = useRef<{ uuid: string; key: string; codes: Uint8Array } | null>(null);
  const currentUuidRef = useRef(selectedDatasetUUID);
  currentUuidRef.current = selectedDatasetUUID;
  useEffect(() => {
    setSecondaryAlert(null);
    setIsLoadingSecondary(false);
    if (secondaryCodesRef.current?.uuid !== selectedDatasetUUID) secondaryCodesRef.current = null;
  }, [selectedDatasetUUID]);

  const [polygonOpacity, setPolygonOpacity] = usePerDatasetState<number>(selectedDatasetUUID, 0.6);
  // Outline line width (pixels), used when cells are shown as outlines.
  const [polygonLineWidth, setPolygonLineWidth] = usePerDatasetState<number>(
    selectedDatasetUUID,
    2,
  );
  // Point radius (pixels), used when cells are shown as points.
  const [cellPointSize, setCellPointSize] = usePerDatasetState<number>(selectedDatasetUUID, 2);
  const [layerVisibility, setLayerVisibility] = usePerDatasetState<Record<number, boolean>>(
    selectedDatasetUUID,
    {},
  );
  const [cellsMenuAlignment, setCellsMenuAlignment] = usePerDatasetState<string>(
    selectedDatasetUUID,
    'solid',
  );
  // "auto" (the default) derives the vertex-downsampling level from the current
  // zoom; low/medium/high pin it. Superseded the old cell-count default, which
  // picked one level for the whole session regardless of what was on screen.
  const [polygonResolutionMode, setPolygonResolutionMode] =
    usePerDatasetState<PolygonResolutionModeType>(selectedDatasetUUID, 'auto');

  // The tissue image resolving is what unblocks the app, and ImageLayer sets the
  // view state in the same tick it sets the loader — so a non-null view state is
  // the "image zarr is up, app is interactive" signal. Cell polygons (the app's
  // largest download) start only after that and stream in behind the image.
  const imageReady = !!viewStateDetail;

  // Outlines come from a zarr vertex array — the allen cells/ group, or a
  // SpatialData store's prepped shapes.zarr — or, for an unprepped SpatialData
  // store, from its shapes parquet. Both hooks are always called (hook order);
  // the one not in use gets no uuid and stays idle.
  const sidecars = useSpatialDataSidecars(
    rootUrl,
    isSpatialData ? selectedDatasetUUID : null,
    spatialDataElements,
  );
  const allenCells = useMemo(
    () => (selectedDatasetUUID ? allenCellsSource(rootUrl, selectedDatasetUUID) : null),
    [rootUrl, selectedDatasetUUID],
  );
  const cellsZarr = isSpatialData ? sidecars.cells : allenCells;
  const usesShapesParquet = isSpatialData && !sidecars.cells;

  // --- Segmentation choice ---
  // The manifest's "segmentations" (set by the manifest read below): zarr groups
  // holding a flat vertex array (see scripts/geojson_to_flat_zarr.py), drawn through the
  // same polygon worker. When the manifest lists any, the FIRST is what a tissue opens
  // with and the tissue's own Xenium outlines come last in the dropdown; with none
  // listed, the Xenium outlines are the only (and default) choice. null = Xenium.
  const [segmentations, setSegmentations] = useState<SegmentationOption[]>([]);
  // Which tissue `segmentations` was read for. Polygon downloads wait on it, so a
  // shared view naming an alternative segmentation never first fetches the
  // default outlines (~200 MB at 1M cells) only to switch away from them.
  const [segmentationsUuid, setSegmentationsUuid] = useState<string | null>(null);
  const segmentationsResolved = !!selectedDatasetUUID && segmentationsUuid === selectedDatasetUUID;
  const [segmentationPath, setSegmentationPath] = usePerDatasetState<string | null>(
    selectedDatasetUUID,
    null,
  );
  // What is actually drawn: the user's choice if there is one, else the manifest's first
  // segmentation, else (none listed, or Xenium chosen) the Xenium outlines.
  const selectedSegmentation =
    segmentationPath === XENIUM_SEGMENTATION
      ? null
      : (segmentations.find((s) => s.path === segmentationPath) ?? segmentations[0] ?? null);
  // The dropdown reports null for Xenium; that is a choice to remember, not "no choice".
  const handleSegmentationChange = useCallback(
    (path: string | null) => setSegmentationPath(path ?? XENIUM_SEGMENTATION),
    [setSegmentationPath],
  );

  // Where alternative segmentations live, and their transform to image pixels:
  // cells/uns/ for allen, the cells' shapes element for SpatialData.
  const [spatialDataShapesSource, setSpatialDataShapesSource] = useState<{
    uuid: string;
    source: ZarrGroupSource | null;
  } | null>(null);
  const needsShapesSource = isSpatialData && !!selectedSegmentation && !!selectedDatasetUUID;
  useEffect(() => {
    if (!needsShapesSource || !selectedDatasetUUID) return;
    let cancelled = false;
    loadSpatialDataShapesSource(rootUrl, selectedDatasetUUID, spatialDataElements)
      .catch((err) => {
        console.error('Could not resolve the SpatialData cells shapes element:', err);
        return null;
      })
      .then((source) => {
        if (!cancelled) setSpatialDataShapesSource({ uuid: selectedDatasetUUID, source });
      });
    return () => {
      cancelled = true;
    };
  }, [needsShapesSource, rootUrl, selectedDatasetUUID, spatialDataElements]);
  const segmentationsBase = useMemo(() => {
    if (!selectedDatasetUUID) return null;
    if (!isSpatialData) return allenSegmentationsSource(rootUrl, selectedDatasetUUID);
    return spatialDataShapesSource?.uuid === selectedDatasetUUID
      ? spatialDataShapesSource.source
      : null;
  }, [isSpatialData, rootUrl, selectedDatasetUUID, spatialDataShapesSource]);
  const segmentationSource = useMemo<ZarrGroupSource | null>(
    () =>
      selectedSegmentation && segmentationsBase
        ? {
            url: `${segmentationsBase.url}/${selectedSegmentation.path}`,
            toWorld: segmentationsBase.toWorld,
          }
        : null,
    [selectedSegmentation, segmentationsBase],
  );

  // The polygon worker's cache key: a tissue AND the segmentation drawn from it,
  // so switching segmentation invalidates geometry exactly like switching tissue.
  const geomKey = selectedDatasetUUID
    ? `${selectedDatasetUUID}|${selectedSegmentation?.path ?? ''}`
    : null;

  // The polygon worker keeps recently used geometries (see polygons.worker.ts).
  // On every key change this side asks it to ACTIVATE the cached one first; only
  // a NOT_CACHED reply sets fetchKey, and only then does a loader download.
  // Cleared again once that geometry is INIT'd, so a later switch back to it
  // asks the cache instead of re-enabling (and so refetching from) its loader.
  const [fetchKey, setFetchKey] = useState<string | null>(null);
  const shouldFetch = imageReady && segmentationsResolved && !!geomKey && fetchKey === geomKey;

  // Only the selected segmentation's loader runs.
  const zarrPolygons = usePolygonData(
    cellsZarr,
    cellsZarr ? selectedDatasetUUID : null,
    shouldFetch && !selectedSegmentation,
    isSpatialData ? 'polygon_vertices' : 'uns/polygon_vertices',
  );
  const parquetPolygons = useSpatialDataPolygonData(
    rootUrl,
    usesShapesParquet && sidecars.resolved ? selectedDatasetUUID : null,
    shouldFetch && !selectedSegmentation,
    spatialDataElements,
  );
  const flatSegmentationPolygons = usePolygonData(
    segmentationSource,
    selectedDatasetUUID,
    shouldFetch && !!selectedSegmentation,
    'polygon_vertices',
  );
  const {
    polygonOffset,
    polygonCoords,
    releasePolygonCoords,
    loading: polygonFetching,
    error: polygonError,
  } = selectedSegmentation
    ? flatSegmentationPolygons
    : usesShapesParquet
      ? parquetPolygons
      : zarrPolygons;

  const [cellAnnotationDropdownOptions, setCellAnnotationDropdownOptions] = useState<
    CellAnnotationOptionType[]
  >([]);
  const [isLoadingAnnotations, setIsLoadingAnnotations] = useState<boolean>(false);

  const [cellColorOverrides, setCellColorOverrides] = usePerDatasetState<
    Record<string, [number, number, number]>
  >(selectedDatasetUUID, {});

  // Optional per-tissue custom colors from tissue-set-manifest.json, keyed by
  // obs column. Each column's value is an object:
  //   { "continuous": <bool>, "colors": <dict | list> }
  //   - continuous:false → CATEGORICAL. `colors` is { <category>: [r,g,b] }.
  //       Also FORCES the column to be colored categorically even when its data
  //       are numeric (e.g. tls_index). `colors` may be omitted/empty to just
  //       force categorical with the default palette.
  //   - continuous:true  → CONTINUOUS. `colors` is an ordered list of >= 2
  //       [r,g,b] stops forming a gradient (smoothed to be linear in-app).
  // Colors are [r,g,b] integers 0–255. Purely optional; when a tissue, column,
  // category, or gradient is absent or malformed we fall back to the defaults
  // (ANNOTATION_COLORS / viridis).
  const [customColors, setCustomColors] = useState<Record<string, unknown>>({});

  // Optional per-tissue allowlist of obs columns to expose in the annotation
  // dropdown (manifest key "obsColumnsToKeep"). null → show all columns.
  const [obsColumnsToKeep, setObsColumnsToKeep] = useState<string[] | null>(null);

  // Optional per-tissue cell-type hierarchy (manifest key "cellTypeHierarchy"), used to
  // group the legend. The manifest is its only source; nothing is read from the data.
  const [manifestHierarchy, setManifestHierarchy] = useState<CelltypeHierarchy | null>(null);
  const celltypeHierarchy = manifestHierarchy ?? NO_HIERARCHY;

  useEffect(() => {
    if (!selectedDatasetUUID) {
      setCustomColors({});
      setObsColumnsToKeep(null);
      setManifestHierarchy(null);
      setSegmentations([]);
      return;
    }
    let cancelled = false;
    fetch(`${rootUrl}/tissue-set-manifest.json`)
      .then((res) => res.json())
      .then((data) => {
        if (cancelled) return;
        const entry = data?.[selectedDatasetUUID];
        const raw = entry?.customColors;
        setCustomColors(raw && typeof raw === 'object' ? raw : {});
        const keep = entry?.obsColumnsToKeep;
        setObsColumnsToKeep(
          Array.isArray(keep) ? keep.filter((c: unknown) => typeof c === 'string') : null,
        );
        setManifestHierarchy(parseCellTypeHierarchy(entry?.cellTypeHierarchy));
        setSegmentations(parseSegmentations(entry?.segmentations));
        setSegmentationsUuid(selectedDatasetUUID);
      })
      .catch(() => {
        if (!cancelled) {
          setCustomColors({});
          setObsColumnsToKeep(null);
          setManifestHierarchy(null);
          setSegmentations([]);
          setSegmentationsUuid(selectedDatasetUUID);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedDatasetUUID, rootUrl]);

  // Length of the per-cell values currently coloring the polygons: what an
  // alternative segmentation's polygon count must equal for index-based coloring
  // to hold. Measured from the loaded values, not the cells/ number_cells attr,
  // which older prep runs left stale (e.g. 323k against 258k real obs rows).
  // null = nothing per-cell to misalign ("None"/all cells is one color anyway).
  const annotationLength = useMemo(() => {
    if (expressionActive) return expressionOverride?.values?.length ?? null;
    const selection = cellsDataState.cellAnnotationsSelection;
    if (!selection || selection.value === 'None') return null;
    if (cellsDataState.annotationType === 'continuous') {
      return cellsDataState.continuousValues?.length ?? null;
    }
    let n = 0;
    for (const key in cellsDataState.cellAnnotationsCodes) {
      n += cellsDataState.cellAnnotationsCodes[key].length;
    }
    return n > 0 ? n : null;
  }, [
    expressionActive,
    expressionOverride?.values,
    cellsDataState.cellAnnotationsSelection,
    cellsDataState.annotationType,
    cellsDataState.continuousValues,
    cellsDataState.cellAnnotationsCodes,
  ]);

  // Validate a manifest color entry ([r, g, b] with each channel 0–255);
  // returns null for anything malformed so callers fall back to the default.
  const asRgb = (v: unknown): [number, number, number] | null => {
    if (!Array.isArray(v) || v.length < 3) return null;
    const [r, g, b] = v;
    const ok = [r, g, b].every(
      (c) => typeof c === 'number' && Number.isFinite(c) && c >= 0 && c <= 255,
    );
    return ok ? [r, g, b] : null;
  };

  // Validate a continuous gradient: an array of >= 2 valid [r, g, b] stops.
  // Returns null for anything else so continuous coloring falls back to viridis.
  const asGradient = (v: unknown): [number, number, number][] | null => {
    if (!Array.isArray(v) || v.length < 2) return null;
    const stops = v.map(asRgb);
    return stops.some((s) => s === null) ? null : (stops as [number, number, number][]);
  };

  // A categorical color dict: a plain { category: color } object.
  const asCategoryMap = (v: unknown): Record<string, unknown> | null =>
    v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

  // The raw { continuous, colors } custom-color entry for a column, or null.
  const customEntry = (
    key: string | undefined,
  ): { continuous?: unknown; colors?: unknown } | null => {
    if (!key) return null;
    const e = customColors?.[key];
    return e && typeof e === 'object' && !Array.isArray(e)
      ? (e as { continuous?: unknown; colors?: unknown })
      : null;
  };

  useEffect(() => {
    if (!selectedDatasetUUID) return;

    let isMounted = true;
    const fetchAnnotationDropdownOptions = async () => {
      setIsLoadingAnnotations(true);

      try {
        const { options } = await annotationLoaders.options(selectedDatasetUUID);

        if (isMounted) {
          // Every obs column the data has; the manifest's obsColumnsToKeep (below)
          // is the only filter.
          let visibleOptions = options;

          // If the manifest declares a celltype hierarchy, surface its levels
          // first (in their declared order), then the remaining options as-is.
          const hierarchyLevels = manifestHierarchy?.celltype_hierarchy_levels;
          if (hierarchyLevels) {
            const ordered = hierarchyLevels.filter((lvl) => visibleOptions.includes(lvl));
            const rest = visibleOptions.filter((cat: string) => !ordered.includes(cat));
            visibleOptions = [...ordered, ...rest];
          }

          // Manifest allowlist: when present, keep only these columns (order
          // preserved from the list above). Absent → show everything.
          if (obsColumnsToKeep) {
            visibleOptions = visibleOptions.filter((cat: string) => obsColumnsToKeep.includes(cat));
          }

          const formattedOptions = visibleOptions.map((cat: string) => ({
            label: cat,
            value: cat,
          }));

          setCellAnnotationDropdownOptions(formattedOptions);
        }
      } catch (error) {
        console.error('Failed to load cell annotations from Zarr:', error);
        if (isMounted) setCellAnnotationDropdownOptions([]);
      } finally {
        if (isMounted) setIsLoadingAnnotations(false);
      }
    };

    fetchAnnotationDropdownOptions();
    return () => {
      isMounted = false;
    };
    // annotationLoaders is rebuilt every render; what it reads from is listed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    selectedDatasetUUID,
    obsColumnsToKeep,
    manifestHierarchy,
    rootUrl,
    isSpatialData,
    spatialDataElements,
  ]);

  const handleOpacityChange = useCallback(
    (_event: Event, value: number | number[]) => {
      setPolygonOpacity(value as number);
    },
    [setPolygonOpacity],
  );

  const handlePolygonResolutionChange = useCallback(
    (_event: React.MouseEvent<HTMLElement>, value: string | null) => {
      if (value !== null) {
        setPolygonResolutionMode(value as PolygonResolutionModeType);
      }
    },
    [setPolygonResolutionMode],
  );

  const handleCellLayerVisibilityChange = useCallback(
    (layerIndex: number, visible: boolean) => {
      setLayerVisibility((prev) => ({
        ...prev,
        [layerIndex]: visible,
      }));
    },
    [setLayerVisibility],
  );

  const handleToggleAllCellLayers = useCallback(() => {
    const allVisible = Object.values(layerVisibility).every((visible) => visible);
    const newVisibility: Record<number, boolean> = {};
    cellsDataState.cellAnnotationsCats.forEach((_, idx) => {
      newVisibility[idx] = !allVisible;
    });
    setLayerVisibility(newVisibility);
  }, [layerVisibility, cellsDataState, setLayerVisibility]);

  const handleCellsMenuTypeChange = (
    _event: React.MouseEvent<HTMLElement>,
    newAlignment: string,
  ) => {
    if (newAlignment !== null) setCellsMenuAlignment(newAlignment);
  };

  const handleCellAnnotationsChange = async (_event: React.SyntheticEvent, selectedKey: string) => {
    setIsLoadingPolygonAnnotations(true);
    setCategoryLimitAlert(null);
    try {
      let cats: string[] = [];
      let codeData: Uint8Array = new Uint8Array();

      if (selectedKey !== 'None') {
        // The loader module decides categorical vs numeric from the stored
        // encoding; how to color it is decided here.
        const column = await annotationLoaders.column(selectedDatasetUUID!, selectedKey);
        const isCategorical = column.kind === 'categorical';

        // String columns past the limit (per-cell ids, free text) aren't
        // plotted: the current coloring and selection stay as they were. The
        // SpatialData reader stops counting one past the limit, so the exact
        // number isn't always known.
        if (isCategorical && column.categories.length > MAX_PLOTTABLE_CATEGORIES) {
          setCategoryLimitAlert(
            `"${selectedKey}" has too many categories to plot (current limit is ${MAX_PLOTTABLE_CATEGORIES} unique categories).`,
          );
          setIsLoadingPolygonAnnotations(false);
          return;
        }

        // Cluster annotations are cluster IDs, not measurements: even when the
        // data are stored as a plain numeric array (no `categories`), any option
        // whose name contains "cluster" (clusters, clustering, leiden_clusters,
        // …) must be colored as discrete categories, never as a continuous scale.
        const isClusterName = /cluster/i.test(selectedKey);

        // The manifest's customColors may force a column's coloring mode:
        // continuous:false forces categorical (even for numeric columns, e.g.
        // tls_index); continuous:true forces a continuous gradient.
        const entry = customEntry(selectedKey);
        const forceCategorical = entry?.continuous === false;
        const forceContinuous = entry?.continuous === true;

        const useContinuous =
          forceContinuous || (!forceCategorical && !isCategorical && !isClusterName);

        if (useContinuous) {
          // --- CONTINUOUS PATH ---
          if (column.kind !== 'numeric') {
            throw new Error(`${selectedKey} is categorical and can't be colored continuously`);
          }
          const values = new Float32Array(column.values);

          let min = Infinity;
          let max = -Infinity;
          for (let i = 0; i < values.length; i++) {
            const v = values[i];
            if (Number.isFinite(v)) {
              if (v < min) min = v;
              if (v > max) max = v;
            }
          }

          setCellsDataState({
            cellAnnotationsSelection: { label: selectedKey, value: selectedKey },
            // No per-cell index array: the worker builds continuous annotations
            // from the 'all' sentinel, which covers every cell in one group.
            cellAnnotationsCodes: {},
            cellAnnotationsCats: [selectedKey],
            annotationType: 'continuous',
            continuousValues: values,
            continuousRange: [min, max],
          });
          // Continuous geometry is annotation-agnostic, so switching from one
          // continuous column to another queues no rebuild (the worker's group
          // sentinel is unchanged) — nothing else would clear this flag.
          setIsLoadingPolygonAnnotations(false);
          return;
        }

        if (column.kind === 'numeric') {
          // --- NUMERIC → SYNTHESIZED CATEGORICAL ---
          // Reached for numeric columns colored categorically (cluster names, or
          // a manifest continuous:false override like tls_index). No stored
          // `categories`, so build them from the distinct integer values (sorted
          // ascending) and remap each cell to that category's index, mirroring
          // the shape of a real categorical column.
          const synthesized = numericToCategoricalCodes(column.values as ArrayLike<number>);
          // Past the limit the one-byte codes would wrap and mislabel cells.
          if (synthesized.cats.length > MAX_PLOTTABLE_CATEGORIES) {
            setCategoryLimitAlert(
              `"${selectedKey}" has too many categories to plot (current limit is ${MAX_PLOTTABLE_CATEGORIES} unique categories).`,
            );
            setIsLoadingPolygonAnnotations(false);
            return;
          }
          cats = synthesized.cats;
          codeData = synthesized.codes;
        } else {
          cats = column.categories;
          // The allen loader passes stored codes through, -1 for a missing value.
          codeData = toCellCodes(column.codes, cats.length);
        }
      } else {
        cats = ['All cells'];
        codeData = new Uint8Array(await annotationLoaders.cellCount(selectedDatasetUUID!));
      }

      const separatedCellAnnotationsCodes = separateGroups(codeData);

      setCellsDataState({
        cellAnnotationsSelection: { label: selectedKey, value: selectedKey },
        cellAnnotationsCodes: separatedCellAnnotationsCodes,
        cellAnnotationsCats: cats,
        annotationType: 'categorical',
        continuousValues: null,
        continuousRange: null,
      });

      const cellColorMap = {} as Record<string, [number, number, number]>;
      const cellKeys = Object.keys(separatedCellAnnotationsCodes) as string[];
      // Optional per-category overrides for this obs column from the manifest
      // (customColors[col].colors when the column is categorical).
      const entryForColors = customEntry(selectedKey);
      const columnCustomColors =
        entryForColors?.continuous === false ? asCategoryMap(entryForColors.colors) : null;
      cellKeys.forEach((_key, i) => {
        const category = cats[i];
        // Use a valid manifest color for this category if present; otherwise
        // fall back to the default ANNOTATION_COLORS assignment.
        const custom = columnCustomColors ? asRgb(columnCustomColors[category]) : null;
        cellColorMap[category] = custom ?? ANNOTATION_COLORS[i];
      });
      setCellAnnotationsColorMap(cellColorMap);
    } catch (error) {
      console.error('Failed to fetch cell annotation data:', error);
      setIsLoadingPolygonAnnotations(false);
    }
  };

  // ---- Secondary annotation ----
  // A second categorical column, counted within each primary group and shown under
  // the primary legend rows. It never colors the polygons: only the primary does.

  // The column's categories and per-cell codes, or why it can't be used. Categorical
  // is decided as for the primary annotation (see handleCellAnnotationsChange).
  const loadSecondaryColumn = async (
    uuid: string,
    key: string,
  ): Promise<{ cats: string[]; codes: Uint8Array } | { error: string }> => {
    const column = await annotationLoaders.column(uuid, key);
    const entry = customEntry(key);
    const forceCategorical = entry?.continuous === false;
    const forceContinuous = entry?.continuous === true;
    const isCategorical = column.kind === 'categorical';
    const continuous =
      forceContinuous || (!forceCategorical && !isCategorical && !/cluster/i.test(key));
    if (continuous) {
      return { error: `"${key}" is continuous; the secondary annotation must be categorical.` };
    }
    const tooMany = {
      error: `"${key}" has too many categories (current limit is ${MAX_PLOTTABLE_CATEGORIES} unique categories).`,
    };
    if (column.kind === 'numeric') {
      // Past the limit the one-byte codes would wrap and count cells in the wrong category.
      const synthesized = numericToCategoricalCodes(column.values as ArrayLike<number>);
      return synthesized.cats.length > MAX_PLOTTABLE_CATEGORIES ? tooMany : synthesized;
    }
    if (column.categories.length > MAX_PLOTTABLE_CATEGORIES) return tooMany;
    return {
      cats: column.categories,
      codes: toCellCodes(column.codes, column.categories.length),
    };
  };

  const handleSecondaryAnnotationChange = async (selectedKey: string | null) => {
    setSecondaryAlert(null);
    if (!selectedKey) {
      secondaryCodesRef.current = null;
      setSecondaryState(EMPTY_SECONDARY);
      return;
    }
    const uuid = selectedDatasetUUID;
    if (!uuid) return;
    setIsLoadingSecondary(true);
    try {
      const loaded = await loadSecondaryColumn(uuid, selectedKey);
      if (currentUuidRef.current !== uuid) return;
      if ('error' in loaded) {
        setSecondaryAlert(loaded.error);
        return;
      }
      secondaryCodesRef.current = { uuid, key: selectedKey, codes: loaded.codes };
      // crossKey/counts are filled in by the effect below, which also re-runs them
      // when the primary annotation changes.
      setSecondaryState({
        selection: { label: selectedKey, value: selectedKey },
        cats: loaded.cats,
        crossKey: null,
        counts: null,
      });
    } catch (error) {
      console.error('Failed to fetch secondary annotation data:', error);
      setSecondaryAlert(`Couldn't load "${selectedKey}".`);
    } finally {
      if (currentUuidRef.current === uuid) setIsLoadingSecondary(false);
    }
  };

  const primaryKey = cellsDataState.cellAnnotationsSelection?.value;
  // "None" is a single "All cells" group: nothing to break down.
  const secondaryAvailable =
    !!primaryKey && primaryKey !== 'None' && cellsDataState.annotationType !== 'continuous';
  const secondaryKey = secondaryState.selection?.value;

  // Count the secondary categories within each primary group, whenever either
  // annotation changes. Only the counts are kept (a few KB), not per-cell arrays.
  useEffect(() => {
    const uuid = selectedDatasetUUID;
    if (!uuid || !secondaryAvailable || !primaryKey || !secondaryKey) return;
    const crossKey = `${primaryKey}|${secondaryKey}`;
    if (secondaryState.crossKey === crossKey && secondaryState.counts) return;
    let cancelled = false;
    (async () => {
      try {
        let held = secondaryCodesRef.current;
        if (!held || held.uuid !== uuid || held.key !== secondaryKey) {
          const loaded = await loadSecondaryColumn(uuid, secondaryKey);
          if (cancelled || 'error' in loaded) return;
          held = { uuid, key: secondaryKey, codes: loaded.codes };
          secondaryCodesRef.current = held;
        }
        if (cancelled) return;
        const counts = crossTabulate(
          cellsDataState.cellAnnotationsCodes,
          held.codes,
          cellsDataState.cellAnnotationsCats.length,
          secondaryState.cats.length,
        );
        setSecondaryState((prev) =>
          prev.selection?.value === secondaryKey ? { ...prev, crossKey, counts } : prev,
        );
      } catch (error) {
        console.error('Failed to count the secondary annotation:', error);
      }
    })();
    return () => {
      cancelled = true;
    };
    // loadSecondaryColumn is rebuilt every render; what it reads from is listed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    selectedDatasetUUID,
    secondaryAvailable,
    primaryKey,
    secondaryKey,
    secondaryState.crossKey,
    secondaryState.counts,
    secondaryState.cats.length,
    cellsDataState.cellAnnotationsCodes,
    cellsDataState.cellAnnotationsCats.length,
    rootUrl,
  ]);

  // Legend colors of the secondary categories: the manifest's colors for the column,
  // else the default palette by position.
  const secondaryColorMap = useMemo(() => {
    const entry = customEntry(secondaryKey);
    const custom = entry?.continuous === false ? asCategoryMap(entry.colors) : null;
    const map: Record<string, [number, number, number]> = {};
    secondaryState.cats.forEach((cat, i) => {
      map[cat] =
        (custom ? asRgb(custom[cat]) : null) ?? ANNOTATION_COLORS[i % ANNOTATION_COLORS.length];
    });
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [secondaryKey, secondaryState.cats, customColors]);

  // Each primary group's secondary categories, largest first, with the group's total.
  // Computed here, not per row on every render of the legend.
  const secondaryBreakdown = useMemo(() => {
    const counts = secondaryState.counts;
    if (
      !secondaryAvailable ||
      !counts ||
      secondaryState.crossKey !== `${primaryKey}|${secondaryKey}`
    )
      return null;
    const { cats } = secondaryState;
    const rows: { cat: string; count: number }[][] = [];
    const totals: number[] = [];
    for (let p = 0; p < cellsDataState.cellAnnotationsCats.length; p++) {
      const row: { cat: string; count: number }[] = [];
      let total = 0;
      for (let k = 0; k < cats.length; k++) {
        const count = counts[p * cats.length + k] ?? 0;
        if (count > 0) {
          row.push({ cat: cats[k], count });
          total += count;
        }
      }
      rows.push(row.sort((a, b) => b.count - a.count));
      totals.push(total);
    }
    return {
      label: secondaryState.selection?.label ?? '',
      rows,
      totals,
      colors: secondaryColorMap,
    };
  }, [
    secondaryAvailable,
    secondaryState,
    primaryKey,
    secondaryKey,
    cellsDataState.cellAnnotationsCats,
    secondaryColorMap,
  ]);

  // The heatmap's inputs are built only while its pane is open.
  const heatmapActive = heatmapOpen && !!secondaryBreakdown;
  const legendPrimaryOrder = useMemo(
    () =>
      heatmapActive
        ? legendGroups(
            cellsDataState.cellAnnotationsCats,
            cellsDataState.cellAnnotationsCodes,
            celltypeHierarchy,
            cellsDataState.cellAnnotationsSelection?.value,
          ).groups.flatMap((g) => g.items.map((item) => item.idx))
        : NO_INDICES,
    [
      heatmapActive,
      cellsDataState.cellAnnotationsCats,
      cellsDataState.cellAnnotationsCodes,
      cellsDataState.cellAnnotationsSelection,
      celltypeHierarchy,
    ],
  );
  const primaryCounts = useMemo(
    () =>
      heatmapActive
        ? cellsDataState.cellAnnotationsCats.map(
            (_, i) => cellsDataState.cellAnnotationsCodes[i]?.length || 0,
          )
        : NO_INDICES,
    [heatmapActive, cellsDataState.cellAnnotationsCats, cellsDataState.cellAnnotationsCodes],
  );
  const primaryColors = useMemo(
    () =>
      heatmapActive
        ? cellsDataState.cellAnnotationsCats.map(
            (cat) =>
              cellColorOverrides[cat] ||
              cellAnnotationsColorMap[cat] ||
              ([128, 128, 128] as [number, number, number]),
          )
        : NO_COLORS,
    [
      heatmapActive,
      cellsDataState.cellAnnotationsCats,
      cellColorOverrides,
      cellAnnotationsColorMap,
    ],
  );

  // Re-apply the color map when the manifest's customColors arrive (or change)
  // after an annotation is already selected — the fetch is async, so the user
  // may have picked a column before customColors loaded. Manual per-category
  // overrides (cellColorOverrides) still win at render time.
  useEffect(() => {
    const selectedKey = cellsDataState.cellAnnotationsSelection?.value;
    const cats = cellsDataState.cellAnnotationsCats;
    if (!selectedKey || cellsDataState.annotationType !== 'categorical' || !cats?.length) return;

    const entryForColors = customEntry(selectedKey);
    const columnCustomColors =
      entryForColors?.continuous === false ? asCategoryMap(entryForColors.colors) : null;
    const cellColorMap = {} as Record<string, [number, number, number]>;
    cats.forEach((category, i) => {
      const custom = columnCustomColors ? asRgb(columnCustomColors[category]) : null;
      cellColorMap[category] = custom ?? ANNOTATION_COLORS[i];
    });
    setCellAnnotationsColorMap(cellColorMap);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customColors]);

  const [binaryPolygonData, setBinaryPolygonData] = useState<binaryPolygonDataType | null>(null);

  // Base polygon geometry: every cell in the view window, in cell-index order and
  // independent of any cell annotation, so it can back any coloring source — the
  // "view as counts" per-cell expression overlay, or gene scores driven by the
  // transcripts layer. Kept built so those modes render the instant they activate.
  const [baseBinaryPolygonData, setBaseBinaryPolygonData] = useState<binaryPolygonDataType | null>(
    null,
  );

  // One worker serves both slots. It caches this dataset's vertex array, so a
  // rebuild (pan, zoom, resolution or annotation change) is a small parameter
  // message instead of another structured clone of the whole array.
  const polygonWorkerRef = useRef<Worker | null>(null);
  // Set from the worker's INIT_DONE once its geometry cache is populated — no
  // build can be requested before that, and cellSizeWorld (the mean polygon
  // extent in world units) is what maps zoom to an on-screen cell size.
  const [geomInfo, setGeomInfo] = useState<{
    uuid: string;
    nCells: number;
    cellSizeWorld: number;
    polygonOffset: number;
  } | null>(null);

  // Readiness is a SEPARATE signal from the measured cell size: gating the build
  // effects on the measurement itself means a degenerate or non-finite extent
  // (0, NaN) silently renders no cells at all — no error, no spinner, nothing to
  // diagnose. A bad measurement only costs a conservative auto level.
  const geomReady = geomInfo?.uuid === geomKey;
  // Reported by the worker's INIT_DONE, so the main thread doesn't keep the whole
  // vertex array alive just to count cells.
  const nCells = geomReady ? geomInfo!.nCells : 0;
  const measuredCellSize = geomReady ? geomInfo!.cellSizeWorld : 0;
  const cellSizeWorld =
    Number.isFinite(measuredCellSize) && measuredCellSize > 0
      ? measuredCellSize
      : POLYGON_NOMINAL_CELL_EXTENT;

  // [floats, step] per level, sized to the ACTIVE geometry's polygon_offset — it
  // is 50 on most runs and 26 on others, and a pair that disagrees with it either
  // reads past the end of each polygon or reads x and y out of phase. Taken from
  // the worker, not the loader: a geometry re-activated from its cache never
  // passes through a loader.
  const activePolygonOffset = geomReady ? geomInfo!.polygonOffset : 0;
  const resolutionLevels = useMemo(
    () =>
      polygonResolutionLevels(
        activePolygonOffset,
        POLYGON_RESOLUTION_STRIDES,
        MIN_POLYGON_DISTINCT_VERTICES,
      ),
    [activePolygonOffset],
  );

  // Cells can't be drawn yet, but the tissue is already interactive. Covers the
  // whole background pipeline — the vertex download AND the worker's indexing
  // pass — so the UI reports one honest state instead of a gap between them.
  // An outright failure (no cells/ group, CORS) ends it rather than spinning.
  const cellsGeometryLoading = !!selectedDatasetUUID && imageReady && !geomReady && !polygonError;

  // Which cells to build, and at what vertex count — the parameters actually in
  // force, recomputed on a debounce after the camera settles (see below).
  const [cullState, setCullState] = useState<PolygonCullStateType | null>(null);
  // The level the auto path last settled on, so its thresholds can be sticky.
  // Cleared while pinned, and on dataset switch, so neither a pinned level nor
  // another tissue's level becomes auto's starting point.
  const autoLevelRef = useRef<PolygonResolutionLevelType | null>(null);

  useEffect(() => {
    if (cellsDataState.cellAnnotationsCats.length > 0) {
      setLayerVisibility((prev) => {
        const next = { ...prev };
        let hasChanges = false;

        cellsDataState.cellAnnotationsCats.forEach((_, index) => {
          if (next[index] === undefined) {
            next[index] = true;
            hasChanges = true;
          }
        });

        return hasChanges ? next : prev;
      });
    }
  }, [cellsDataState.cellAnnotationsCats, setLayerVisibility]);

  // --- Shared-view restore (see utils/shareState.ts contract) ---
  // Two phases: (1) trigger the annotation load for the shared dropdown value
  // once the dropdown options exist; (2) once that annotation's categories load,
  // hide the shared categories by name. Names no longer present are recorded as
  // dropped. Both guards flip synchronously so StrictMode's double-effect can't
  // double-load. NOTE: phase 2 must keep running AFTER the all-true seed effect
  // above so its explicit `false`s win — there is no integration test for this.
  const [shareDropped, setShareDropped] = useState<string[]>([]);
  const parsedCellsShare = useMemo(() => parseCellsSlice(sharedValue), [sharedValue]);
  const annotationTriggeredRef = useRef(false);
  const hiddenAppliedRef = useRef(false);

  useEffect(() => {
    if (!parsedCellsShare || annotationTriggeredRef.current) return;
    const annotation = parsedCellsShare.annotation;
    if (annotation == null) return; // "None"/all-cells: nothing to restore
    if (cellAnnotationDropdownOptions.length === 0) return; // wait for options to load
    annotationTriggeredRef.current = true;
    if (!cellAnnotationDropdownOptions.some((o) => o.value === annotation)) {
      // annotation column is gone from this dataset
      setShareDropped((prev) => (prev.includes(annotation) ? prev : [...prev, annotation]));
      return;
    }
    handleCellAnnotationsChange({} as React.SyntheticEvent, annotation);
    // handleCellAnnotationsChange is intentionally omitted: it is recreated each
    // render and the once-flag already guards against re-firing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parsedCellsShare, cellAnnotationDropdownOptions]);

  // The shared secondary annotation, once the column list is known. Independent of the
  // primary: it is counted when the primary lands, and shown only if that is categorical.
  const secondaryTriggeredRef = useRef(false);
  useEffect(() => {
    const secondary = parsedCellsShare?.secondary;
    if (!secondary || secondaryTriggeredRef.current) return;
    if (cellAnnotationDropdownOptions.length === 0) return; // wait for options to load
    secondaryTriggeredRef.current = true;
    if (!cellAnnotationDropdownOptions.some((o) => o.value === secondary)) {
      setShareDropped((prev) => (prev.includes(secondary) ? prev : [...prev, secondary]));
      return;
    }
    handleSecondaryAnnotationChange(secondary);
    // handleSecondaryAnnotationChange is recreated each render; the once-flag guards it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parsedCellsShare, cellAnnotationDropdownOptions]);

  useEffect(() => {
    if (!parsedCellsShare || hiddenAppliedRef.current) return;
    const annotation = parsedCellsShare.annotation;
    if (annotation == null) return;
    const cats = cellsDataState.cellAnnotationsCats;
    if (cats.length === 0) return; // wait for categories
    if (cellsDataState.cellAnnotationsSelection?.value !== annotation) return; // wait for the right annotation
    hiddenAppliedRef.current = true;
    if (parsedCellsShare.hidden.length === 0) return;

    const nameToIndex = new Map<string, number>();
    cats.forEach((c, i) => {
      nameToIndex.set(c, i);
    });
    const hiddenIndices: number[] = [];
    const dropped: string[] = [];
    parsedCellsShare.hidden.forEach((name) => {
      const idx = nameToIndex.get(name);
      if (idx === undefined) dropped.push(name);
      else hiddenIndices.push(idx);
    });
    if (hiddenIndices.length > 0) {
      setLayerVisibility((prev) => {
        const next = { ...prev };
        hiddenIndices.forEach((i) => {
          next[i] = false;
        });
        return next;
      });
    }
    if (dropped.length > 0) {
      setShareDropped((prev) => [...prev, ...dropped.filter((d) => !prev.includes(d))]);
    }
  }, [
    parsedCellsShare,
    cellsDataState.cellAnnotationsCats,
    cellsDataState.cellAnnotationsSelection,
    setLayerVisibility,
  ]);

  // Shared-view restore: cell display settings (opacity, solid/outline, resolution,
  // color overrides). Independent of data loading, applied once. Links written
  // before the zoom-driven mode existed carry a pinned low/medium/high, which
  // restores as a pinned level. See utils/shareState.ts contract.
  const cellsSettingsRestoredRef = useRef(false);
  useEffect(() => {
    if (!parsedCellsShare || cellsSettingsRestoredRef.current || !selectedDatasetUUID) return;
    cellsSettingsRestoredRef.current = true;
    if (parsedCellsShare.opacity !== undefined) setPolygonOpacity(parsedCellsShare.opacity);
    if (parsedCellsShare.lineWidth !== undefined) setPolygonLineWidth(parsedCellsShare.lineWidth);
    if (parsedCellsShare.pointSize !== undefined) setCellPointSize(parsedCellsShare.pointSize);
    if (parsedCellsShare.renderAs !== undefined) setCellsMenuAlignment(parsedCellsShare.renderAs);
    if (parsedCellsShare.resolution !== undefined)
      setPolygonResolutionMode(parsedCellsShare.resolution);
    if (parsedCellsShare.colors) setCellColorOverrides(parsedCellsShare.colors);
  }, [
    parsedCellsShare,
    selectedDatasetUUID,
    setPolygonOpacity,
    setPolygonLineWidth,
    setCellPointSize,
    setCellsMenuAlignment,
    setPolygonResolutionMode,
    setCellColorOverrides,
  ]);

  // Shared-view restore: the selected segmentation. Set as soon as the tissue is
  // known, before the manifest's list arrives, so the first geometry fetch is
  // already the shared one; a path the manifest no longer lists is dropped. A link with
  // no segmentation predates the manifest's segmentations being the default, when no
  // choice meant the Xenium outlines, so it restores as Xenium.
  const segmentationRestoredRef = useRef(false);
  const segmentationCheckedRef = useRef(false);
  useEffect(() => {
    if (!parsedCellsShare || segmentationRestoredRef.current || !selectedDatasetUUID) return;
    segmentationRestoredRef.current = true;
    setSegmentationPath(parsedCellsShare.segmentation ?? XENIUM_SEGMENTATION);
  }, [parsedCellsShare, selectedDatasetUUID, setSegmentationPath]);
  useEffect(() => {
    const path = parsedCellsShare?.segmentation;
    if (!path || path === XENIUM_SEGMENTATION) return;
    if (segmentationCheckedRef.current || !segmentationsResolved) return;
    segmentationCheckedRef.current = true;
    if (segmentations.some((s) => s.path === path)) return;
    setSegmentationPath(null);
    setShareDropped((prev) => (prev.includes(path) ? prev : [...prev, path]));
  }, [parsedCellsShare, segmentationsResolved, segmentations, setSegmentationPath]);

  // Serializes the annotation dropdown value, the categories toggled off (by name),
  // and the cell display settings. Color overrides are omitted when none are set.
  const serializeCellsShare = useCallback(
    () => ({
      annotation: cellsDataState.cellAnnotationsSelection?.value ?? null,
      ...(secondaryState.selection ? { secondary: secondaryState.selection.value } : {}),
      hidden: cellsDataState.cellAnnotationsCats.filter((_, i) => layerVisibility[i] === false),
      opacity: polygonOpacity,
      lineWidth: polygonLineWidth,
      pointSize: cellPointSize,
      renderAs: cellsMenuAlignment,
      resolution: polygonResolutionMode,
      ...(Object.keys(cellColorOverrides).length ? { colors: cellColorOverrides } : {}),
      // Recorded whenever the manifest lists segmentations (Xenium included), because
      // then an absent value would be ambiguous; with none listed it is left out.
      ...(segmentations.length > 0
        ? { segmentation: selectedSegmentation?.path ?? XENIUM_SEGMENTATION }
        : {}),
    }),
    [
      cellsDataState.cellAnnotationsSelection,
      secondaryState.selection,
      cellsDataState.cellAnnotationsCats,
      layerVisibility,
      polygonOpacity,
      polygonLineWidth,
      cellPointSize,
      cellsMenuAlignment,
      polygonResolutionMode,
      cellColorOverrides,
      selectedSegmentation,
      segmentations,
    ],
  );
  const shareSlice: ShareSlice = useMemo(
    () => ({ key: 'cells', serialize: serializeCellsShare, dropped: shareDropped }),
    [serializeCellsShare, shareDropped],
  );

  // --- Polygon worker: lifecycle ---
  // Created per mount (NOT a module singleton: a terminate() in cleanup would
  // leave a StrictMode remount, or any remount, with a dead worker).
  const uuidRef = useRef<string | null>(geomKey);
  uuidRef.current = geomKey;
  const requestCounterRef = useRef(0);
  const latestRequestRef = useRef<{ groups: number; base: number }>({ groups: 0, base: 0 });
  // Which group mapping the worker currently holds per slot, so a rebuild driven
  // only by pan/zoom doesn't re-post the (large) index arrays.
  // undefined = nothing sent for this geometry yet (null is a real payload).
  const groupsSentRef = useRef<unknown>(undefined);
  const baseGroupsSentRef = useRef(false);
  // Lasso queries in flight, settled by the worker's SELECT_DONE. A geometry
  // switch or unmount rejects them: their cell indices belong to the old geometry.
  // Payload: lasso hits (Uint32Array) or an expression gradient's { indices, distances }.
  const pendingSelectsRef = useRef(
    new Map<number, { resolve: (hits: any) => void; reject: (err: Error) => void }>(),
  );
  const rejectPendingSelects = useCallback((reason: string) => {
    for (const { reject } of pendingSelectsRef.current.values()) reject(new Error(reason));
    pendingSelectsRef.current.clear();
  }, []);

  useEffect(() => {
    const worker = new Worker(new URL('../workers/polygons.worker.ts', import.meta.url), {
      type: 'module',
    });
    polygonWorkerRef.current = worker;

    worker.onmessage = (event) => {
      const { type, payload, slot, requestId, uuid } = event.data;
      if (type === 'SELECT_DONE') {
        const pending = pendingSelectsRef.current.get(requestId);
        pendingSelectsRef.current.delete(requestId);
        if (payload) pending?.resolve(payload);
        else pending?.reject(new Error('Cell outlines are not loaded yet'));
        return;
      }
      if (uuid !== uuidRef.current) return; // result for a tissue/segmentation we've left

      if (type === 'INIT_DONE') {
        setGeomInfo({
          uuid,
          nCells: payload.nCells,
          cellSizeWorld: payload.cellSizeWorld,
          polygonOffset: payload.polygonOffset,
        });
        setFetchKey((k) => (k === uuid ? null : k));
        return;
      }
      if (type === 'NOT_CACHED') {
        setFetchKey(uuid);
        return;
      }
      if (type === 'SUCCESS') {
        // Drop out-of-order results: a fast pan can queue several builds.
        if (requestId !== latestRequestRef.current[slot as 'groups' | 'base']) return;
        if (slot === 'groups') {
          setBinaryPolygonData(payload);
          setIsLoadingPolygonAnnotations(false);
        } else {
          setBaseBinaryPolygonData(payload);
        }
        return;
      }
      if (type === 'ERROR') {
        console.error('Polygon Worker Error:', payload);
        if (slot !== 'base') setIsLoadingPolygonAnnotations(false);
      }
    };

    worker.onerror = (err) => {
      console.error('Polygon Worker encountered an error:', err);
      setIsLoadingPolygonAnnotations(false);
    };

    return () => {
      worker.terminate();
      polygonWorkerRef.current = null;
      rejectPendingSelects('Cell outlines were unloaded');
    };
  }, [rejectPendingSelects]);

  // Cell indices of the cells whose center is inside a lasso (flat world-space
  // [x, y, ...] ring), ascending = obs-table order. Runs in the polygon worker,
  // which already holds every cell's center and a spatial grid.
  const selectCellsInPolygon = useCallback((ring: number[]) => {
    const worker = polygonWorkerRef.current;
    if (!worker || !uuidRef.current) return Promise.reject(new Error('No cell outlines loaded'));
    const requestId = ++requestCounterRef.current;
    return new Promise<Uint32Array>((resolve, reject) => {
      pendingSelectsRef.current.set(requestId, { resolve, reject });
      worker.postMessage({ type: 'SELECT', uuid: uuidRef.current, requestId, ring });
    });
  }, []);

  // Drawn cells whose center is within halfWidth of a path (flat world-space
  // [x, y, ...]), with each one's distance along it, for an expression gradient.
  const selectCellsAlongPath = useCallback((path: number[], halfWidth: number) => {
    const worker = polygonWorkerRef.current;
    if (!worker || !uuidRef.current) return Promise.reject(new Error('No cell outlines loaded'));
    const requestId = ++requestCounterRef.current;
    return new Promise<{ indices: Uint32Array; distances: Float32Array }>((resolve, reject) => {
      pendingSelectsRef.current.set(requestId, { resolve, reject });
      worker.postMessage({
        type: 'SELECT_PATH',
        uuid: uuidRef.current,
        requestId,
        path,
        halfWidth,
      });
    });
  }, []);

  // --- Drop the previous tissue's geometry the moment the selection changes ---
  // Keyed on the uuid alone, NOT on the arrival of new vertices: the new tissue's
  // polygons now load behind its image, so anything gated on them would leave the
  // old tissue's cell layers drawn over the new image for the whole download.
  useEffect(() => {
    rejectPendingSelects('The cell outlines changed');
    setBinaryPolygonData(null);
    setBaseBinaryPolygonData(null);
    setGeomInfo(null);
    setCullState(null);
    autoLevelRef.current = null;
    groupsSentRef.current = undefined;
    baseGroupsSentRef.current = false;
  }, [geomKey, rejectPendingSelects]);

  // --- Polygon worker: reuse the geometry if it is still cached ---
  // INIT_DONE (cached) or NOT_CACHED (download it; see fetchKey) comes back.
  useEffect(() => {
    const worker = polygonWorkerRef.current;
    if (!worker || !geomKey) return;
    worker.postMessage({ type: 'ACTIVATE', uuid: geomKey });
  }, [geomKey]);

  // --- Polygon worker: hand it this dataset's geometry, once ---
  // All vertices for all cells are still downloaded and sent in full; what
  // changes per rebuild is only which of them get turned into GPU buffers.
  // Ownership then moves to the worker: this side releases its reference so the
  // array isn't resident twice (see releasePolygonCoords). Not a transfer list —
  // StrictMode double-invokes this effect, and the second run would post an
  // already-detached buffer, silently yielding zero cells.
  useEffect(() => {
    const worker = polygonWorkerRef.current;
    if (!worker || !geomKey || !polygonOffset || !polygonCoords?.length) return;

    worker.postMessage({
      type: 'INIT',
      uuid: geomKey,
      polygonCoords,
      polygonOffset,
    });
    releasePolygonCoords();
  }, [geomKey, polygonCoords, polygonOffset, releasePolygonCoords]);

  // The deck canvas follows the window, so the world-space view rect depends on the
  // window size as well as the camera. Resizing doesn't necessarily emit a
  // viewState change, so it needs its own trigger.
  const [resizeTick, setResizeTick] = useState(0);
  useEffect(() => {
    const onResize = () => setResizeTick((t) => t + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // --- Which cells to build, and at what vertex count ---
  // A pinned level is STATIC: every cell, at that level, built once and left
  // alone — pan and zoom change nothing. Only "auto" tracks the camera, and only
  // there is the view-window cull applied. The built rect is padded, so a rebuild
  // is only needed when the level changes or the viewport leaves the rect already
  // built — panning within the padding reuses the geometry already on the GPU.
  useEffect(() => {
    if (!selectedDatasetUUID || !geomReady) return;

    if (polygonResolutionMode !== 'auto') {
      autoLevelRef.current = null;
      setCullState((prev) =>
        prev && prev.level === polygonResolutionMode && !prev.bounds
          ? prev
          : { level: polygonResolutionMode, bounds: null },
      );
      return;
    }

    const apply = () => {
      const zoom = viewZoomScalar(viewStateDetail);
      const level =
        zoom === null
          ? 'low'
          : autoPolygonResolution(
              cellSizeWorld,
              zoom,
              POLYGON_AUTO_RESOLUTION_PX,
              autoLevelRef.current,
              POLYGON_AUTO_RESOLUTION_HYSTERESIS,
            );
      autoLevelRef.current = level;

      const viewBounds = viewportWorldBounds(
        viewStateDetail,
        window.innerWidth,
        window.innerHeight,
      );
      // Low resolution is cheap enough to draw the whole tissue, and it is what
      // "zoomed out" looks like anyway — culling there would only cause churn.
      // No camera yet (image still loading) also falls back to no culling.
      const bounds =
        level === 'low' || !viewBounds
          ? null
          : padBounds(viewBounds, POLYGON_CULL_PADDING, cellSizeWorld);

      setCullState((prev) => {
        if (prev && prev.level === level) {
          if (!bounds && !prev.bounds) return prev;
          if (bounds && prev.bounds && viewBounds && boundsContain(prev.bounds, viewBounds))
            return prev;
        }
        return { level, bounds };
      });
    };

    const timer = window.setTimeout(apply, POLYGON_CULL_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [
    viewStateDetail,
    polygonResolutionMode,
    cellSizeWorld,
    geomReady,
    selectedDatasetUUID,
    resizeTick,
  ]);

  // The annotation grouping to build: one index array per category, or the
  // sentinel 'all' for continuous annotations (a single group over every cell —
  // sending 1M explicit indices for that would be pure waste).
  // An alternative segmentation whose polygon count differs from the annotation's
  // gives no cell order to color by, so it is one group drawn in a single color.
  // The default outlines are never checked: they color by index exactly as they
  // always have, so legacy data renders unchanged.
  const flatPolygonsMismatch =
    !!selectedSegmentation && geomReady && annotationLength !== null && nCells !== annotationLength;
  const groupsPayload = useMemo<Record<number, number[]> | 'all' | null>(() => {
    if (flatPolygonsMismatch || cellsDataState.annotationType === 'continuous') return 'all';
    const codes = cellsDataState.cellAnnotationsCodes;
    return codes && Object.keys(codes).length > 0 ? codes : null;
  }, [flatPolygonsMismatch, cellsDataState.annotationType, cellsDataState.cellAnnotationsCodes]);

  // At the "low" auto level a cell covers only a couple of screen pixels, where its
  // outline and its fill are the same handful of pixels — but PathLayer expands
  // every segment into a lineWidth-wide quad, so outline mode costs ~2.4x the
  // triangles and ~6x the alpha-blended fill of SolidPolygonLayer for an identical
  // picture. Drawing outlines as fills at that zoom is the cheap half of an
  // indistinguishable pair. Only in auto mode: a pinned level stays literal.
  // Filled builds come with triangles from the worker (see polygonsProcessing).
  const flattenOutlineToFill = polygonResolutionMode === 'auto' && cullState?.level === 'low';
  const drawPoints = cellsMenuAlignment === 'points';
  const drawFilled = !drawPoints && (cellsMenuAlignment === 'solid' || flattenOutlineToFill);
  // Points are two floats per cell, so the whole tissue is built once with no
  // view cull: pan/zoom then rebuilds nothing. Resolution doesn't apply to them.
  const buildCull = useMemo(
    () => (drawPoints ? (cullState ? POINTS_CULL : null) : cullState),
    [drawPoints, cullState],
  );

  // The grouping actually drawn. The expression overlay draws every cell from the
  // base geometry instead, so a kept annotation builds nothing until it ends: no
  // second full geometry set rebuilt on every pan/zoom, and the lasso counts every
  // cell, as it sees them. A mismatched segmentation keeps its single group, which
  // is what draws in that case.
  const drawnGroups = expressionActive && !flatPolygonsMismatch ? null : groupsPayload;

  // --- Tell the worker which cells are drawn ---
  // Not gated on cullState like the build below: the lasso selects only cells in
  // these groups, and its SELECT waits in the worker until they arrive. Effects
  // run in order, so this posts before any lasso re-run for the same change.
  // With no annotation chosen no cells are drawn, but the lasso still selects
  // every outline (for barcodes), so the worker gets 'all'.
  useEffect(() => {
    const worker = polygonWorkerRef.current;
    if (!worker || !geomKey || !geomReady) return;
    if (groupsSentRef.current === drawnGroups) return;
    groupsSentRef.current = drawnGroups;
    worker.postMessage({
      type: 'SET_GROUPS',
      uuid: geomKey,
      slot: 'groups',
      groups: drawnGroups ?? 'all',
    });
    // Only an annotation change gets the sidebar spinner; a pan/zoom rebuild
    // would otherwise flash it on every gesture.
    if (drawnGroups) setIsLoadingPolygonAnnotations(true);
  }, [drawnGroups, geomKey, geomReady]);

  // --- Build the annotation-grouped geometry ---
  useEffect(() => {
    const worker = polygonWorkerRef.current;
    if (!worker || !geomKey || !geomReady || !buildCull) return;

    if (!drawnGroups) {
      // Drop a build still in flight too, so it can't land after this; its
      // spinner goes with it when the overlay is why nothing is built.
      latestRequestRef.current.groups = ++requestCounterRef.current;
      setBinaryPolygonData(null);
      if (expressionActive) setIsLoadingPolygonAnnotations(false);
      return;
    }

    const requestId = ++requestCounterRef.current;
    latestRequestRef.current.groups = requestId;
    worker.postMessage({
      type: 'BUILD',
      uuid: geomKey,
      slot: 'groups',
      requestId,
      resolutionLevel: resolutionLevels[buildCull.level],
      viewBounds: buildCull.bounds,
      triangulate: drawFilled,
      points: drawPoints,
    });
  }, [
    drawnGroups,
    expressionActive,
    buildCull,
    geomKey,
    geomReady,
    resolutionLevels,
    drawFilled,
    drawPoints,
  ]);

  // --- Build the base (annotation-agnostic) geometry ---
  // Only while the counts/gene-score overlay is actually drawing from it. It is
  // the same full writePolygon pass as the grouped build, so keeping it warm
  // would double the work of every pan/zoom rebuild and allocate a second
  // complete geometry set that no layer uploads. Re-arming on activation costs
  // one build, dwarfed by the per-gene expression fetch that mode already awaits.
  useEffect(() => {
    const worker = polygonWorkerRef.current;
    if (!expressionActive) {
      setBaseBinaryPolygonData(null);
      baseGroupsSentRef.current = false;
      return;
    }
    if (!worker || !geomKey || !geomReady || !buildCull) return;

    if (!baseGroupsSentRef.current) {
      baseGroupsSentRef.current = true;
      worker.postMessage({
        type: 'SET_GROUPS',
        uuid: geomKey,
        slot: 'base',
        groups: 'all',
      });
    }

    const requestId = ++requestCounterRef.current;
    latestRequestRef.current.base = requestId;
    worker.postMessage({
      type: 'BUILD',
      uuid: geomKey,
      slot: 'base',
      requestId,
      resolutionLevel: resolutionLevels[buildCull.level],
      viewBounds: buildCull.bounds,
      triangulate: drawFilled,
      points: drawPoints,
    });
  }, [expressionActive, buildCull, geomKey, geomReady, resolutionLevels, drawFilled, drawPoints]);

  // Continuous color gradient for the CURRENTLY selected continuous annotation:
  // the manifest's per-column gradient if one is provided and valid, else viridis.
  const continuousScale = useMemo<[number, number, number][]>(() => {
    const selectedKey = cellsDataState.cellAnnotationsSelection?.value;
    if (cellsDataState.annotationType !== 'continuous' || !selectedKey) return VIRIDIS_STOPS;
    const entry = customEntry(selectedKey);
    return (entry?.continuous === true ? asGradient(entry.colors) : null) ?? VIRIDIS_STOPS;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customColors, cellsDataState.cellAnnotationsSelection?.value, cellsDataState.annotationType]);

  // Per-cell RGB lookup (packed) for continuous annotations, using the optional
  // custom continuous gradient (viridis by default).
  const continuousCellColors = useMemo(() => {
    if (
      cellsDataState.annotationType !== 'continuous' ||
      !cellsDataState.continuousValues ||
      !cellsDataState.continuousRange
    ) {
      return null;
    }
    const vals = cellsDataState.continuousValues;
    const [min, max] = cellsDataState.continuousRange;
    const out = new Uint8Array(vals.length * 3);
    for (let i = 0; i < vals.length; i++) {
      const [r, g, b] = valueToScale(vals[i], min, max, continuousScale);
      out[i * 3] = r;
      out[i * 3 + 1] = g;
      out[i * 3 + 2] = b;
    }
    return out;
  }, [
    cellsDataState.annotationType,
    cellsDataState.continuousValues,
    cellsDataState.continuousRange,
    continuousScale,
  ]);

  // Per-cell viridis colors for the expression overlay ("view as counts").
  // The previous gene's colors stay up until the next gene's values arrive, so
  // clicking through genes doesn't flash grey (here and in the UMAP). Held per
  // dataset: another tissue's per-cell array has the wrong length.
  const lastExpressionColorsRef = useRef<{
    uuid: string | null;
    colors: Uint8Array;
  } | null>(null);
  const expressionColors = useMemo(() => {
    if (!expressionActive) {
      lastExpressionColorsRef.current = null;
      return null;
    }
    const colors = computeExpressionColors(
      expressionOverride?.values ?? null,
      expressionOverride?.range ?? null,
    );
    if (colors) {
      lastExpressionColorsRef.current = { uuid: selectedDatasetUUID, colors };
      return colors;
    }
    const held = lastExpressionColorsRef.current;
    return held && held.uuid === selectedDatasetUUID ? held.colors : null;
  }, [
    expressionActive,
    expressionOverride?.values,
    expressionOverride?.range,
    selectedDatasetUUID,
  ]);

  // The selected segmentation's load problems, for the menu.
  const segmentationName = selectedSegmentation
    ? `segmentation "${selectedSegmentation.label}"`
    : 'the Xenium segmentations';
  const segmentationAlert: { severity: 'error' | 'warning'; message: string } | null =
    selectedSegmentation && polygonError
      ? {
          severity: 'error',
          message: `Could not load segmentation "${selectedSegmentation.label}": ${polygonError}`,
        }
      : flatPolygonsMismatch
        ? {
            severity: 'warning',
            message:
              `The cell labels (obs) have ${annotationLength?.toLocaleString()} rows, but ` +
              `${segmentationName} has ${nCells.toLocaleString()} polygons. ` +
              'Labels can only be matched to polygons when both have the same length and ' +
              'order, so the cells are shown in a single color. Correct the data so the ' +
              'labels and polygons line up.',
          }
        : null;

  const polygonLayers = useMemo(() => {
    // Points are drawn by what the worker built, not by the toggle, so the
    // previous geometry stays up until the next build lands instead of being
    // misread (or blanked) in between.
    const pointsLayer = (
      id: string,
      group: PolygonGroup,
      getFillColor: [number, number, number] | ((_: unknown, info: { index: number }) => number[]),
      extra: Record<string, unknown>,
    ) =>
      new ScatterplotLayer({
        id: `${id}-points`,
        data: pointsData(group),
        visible: cellsLayerVisible,
        //@ts-expect-error a constant or an (object, info) accessor, both valid
        getFillColor,
        radiusUnits: 'pixels',
        getRadius: cellPointSize,
        opacity: polygonOpacity,
        filled: true,
        stroked: false,
        ...extra,
      });

    // --- MISMATCHED SEGMENTATION: the polygons can't be matched to table rows,
    // so every annotation/expression coloring is off; one group, one color. ---
    if (flatPolygonsMismatch) {
      const all = binaryPolygonData?.['0'];
      if (!all) return [];
      return [
        all.points
          ? pointsLayer('cells-unmatched', all, SINGLE_SEGMENTATION_COLOR, {})
          : drawFilled
            ? new SolidPolygonLayer({
                id: 'cells-unmatched',
                data: polygonData(all),
                visible: cellsLayerVisible,
                getFillColor: SINGLE_SEGMENTATION_COLOR,
                opacity: polygonOpacity,
                filled: true,
                positionFormat: 'XY',
                _normalize: false,
                useDevicePixels: false,
              })
            : new PathLayer({
                id: 'cells-unmatched-outline',
                data: pathData(all),
                _pathType: 'open',
                visible: cellsLayerVisible,
                getColor: SINGLE_SEGMENTATION_COLOR,
                widthUnits: 'pixels',
                widthMinPixels: 0.5,
                widthMaxPixels: 20,
                getWidth: polygonLineWidth,
                opacity: polygonOpacity,
                jointRounded: false,
                miterLimit: 0,
              }),
      ];
    }

    // --- EXPRESSION OVERLAY ("view as counts"): one layer over all cells in
    // cell-index order, colored by the focused gene's expression. Overrides the
    // annotation coloring entirely; still hidden when the cells layer is hidden. ---
    if (expressionActive && baseBinaryPolygonData?.['0']) {
      // Colors may still be loading (e.g. right after a shared/saved view opens in
      // counts or scores mode); render the base geometry in neutral grey until the
      // per-cell values arrive so polygons are visible immediately.
      const colors = expressionColors;
      const { cellIndices } = baseBinaryPolygonData['0'];
      // Polygon index is a position in THIS buffer, not a cell index — the view
      // cull drops cells — so every per-cell lookup goes through cellIndices.
      const getExpressionColor = (
        _: unknown,
        info: { index: number },
      ): [number, number, number] => {
        if (!colors) return [128, 128, 128];
        const o = cellIndices[info.index] * 3;
        if (o + 2 >= colors.length) return [128, 128, 128];
        return [colors[o], colors[o + 1], colors[o + 2]];
      };
      const values = expressionOverride?.values ?? null;
      const geneLabel = expressionOverride?.gene ?? '';
      const getExpressionTooltipText = (info: { index: number }): string => {
        const v = values ? values[cellIndices[info.index]] : NaN;
        return `${geneLabel}: ${formatContinuousValue(v)}`;
      };

      if (baseBinaryPolygonData['0'].points) {
        return [
          pointsLayer('cells-expression', baseBinaryPolygonData['0'], getExpressionColor, {
            ...revealProps({ signature: colors }),
            pickable: true,
            autoHighlight: true,
            onHover: (info: PolygonPickingInfo) =>
              getPolygonTooltip(info, getExpressionTooltipText(info)),
            updateTriggers: { getFillColor: [colors, cellIndices] },
          }),
        ];
      }
      if (drawFilled) {
        return [
          new SolidPolygonLayer({
            id: 'cells-expression',
            ...revealProps({ signature: colors }),
            data: polygonData(baseBinaryPolygonData['0']),
            visible: cellsLayerVisible,
            getLineColor: getExpressionColor,
            getFillColor: getExpressionColor,
            opacity: polygonOpacity,
            filled: true,
            positionFormat: 'XY',
            pickable: true,
            _normalize: false,
            autoHighlight: true,
            useDevicePixels: false,
            //@ts-expect-error
            onHover: (info: PolygonPickingInfo) =>
              getPolygonTooltip(info, getExpressionTooltipText(info)),
            updateTriggers: {
              getFillColor: [colors, cellIndices],
              getLineColor: [colors, cellIndices],
            },
          }),
        ];
      }
      return [
        new PathLayer({
          id: 'cells-expression-outline',
          ...revealProps({ signature: colors }),
          data: pathData(baseBinaryPolygonData['0']),
          _pathType: 'open',
          visible: cellsLayerVisible,
          getColor: getExpressionColor,
          widthUnits: 'pixels',
          widthMinPixels: 0.5,
          widthMaxPixels: 20,
          getWidth: polygonLineWidth,
          opacity: polygonOpacity,
          jointRounded: false,
          miterLimit: 0,
          pickable: true,
          autoHighlight: true,
          //@ts-expect-error
          onHover: (info: PolygonPickingInfo) =>
            getPolygonTooltip(info, getExpressionTooltipText(info)),
          updateTriggers: { getColor: [colors, cellIndices] },
        }),
      ];
    }

    if (!binaryPolygonData || !cellsDataState?.cellAnnotationsSelection) return [];

    const { cellAnnotationsCats } = cellsDataState;
    const layers = [];

    // --- CONTINUOUS PATH: one layer over all cells, per-cell viridis color ---
    if (
      cellsDataState.annotationType === 'continuous' &&
      continuousCellColors &&
      binaryPolygonData['0']
    ) {
      const colors = continuousCellColors;
      const { cellIndices } = binaryPolygonData['0'];
      // See the expression path above: polygon index -> cell index via cellIndices.
      const getContinuousColor = (
        _: unknown,
        info: { index: number },
      ): [number, number, number] => {
        const o = cellIndices[info.index] * 3;
        if (o + 2 >= colors.length) return [128, 128, 128];
        return [colors[o], colors[o + 1], colors[o + 2]];
      };

      const continuousValues = cellsDataState.continuousValues;
      const continuousLabel = cellsDataState.cellAnnotationsSelection?.label ?? '';
      const getContinuousTooltipText = (info: { index: number }): string => {
        const v = continuousValues ? continuousValues[cellIndices[info.index]] : NaN;
        return `${continuousLabel}: ${formatContinuousValue(v)}`;
      };

      if (binaryPolygonData['0'].points) {
        layers.push(
          pointsLayer('cells-continuous', binaryPolygonData['0'], getContinuousColor, {
            ...revealProps({ signature: colors }),
            pickable: true,
            autoHighlight: true,
            onHover: (info: PolygonPickingInfo) =>
              getPolygonTooltip(info, getContinuousTooltipText(info)),
            updateTriggers: { getFillColor: [colors, cellIndices] },
          }),
        );
      } else if (drawFilled) {
        layers.push(
          new SolidPolygonLayer({
            id: 'cells-continuous',
            ...revealProps({ signature: colors }),
            data: polygonData(binaryPolygonData['0']),
            visible: cellsLayerVisible,
            getLineColor: getContinuousColor,
            getFillColor: getContinuousColor,
            opacity: polygonOpacity,
            filled: true,
            positionFormat: 'XY',
            pickable: true,
            _normalize: false,
            autoHighlight: true,
            useDevicePixels: false,
            //@ts-expect-error
            onHover: (info: PolygonPickingInfo) =>
              getPolygonTooltip(info, getContinuousTooltipText(info)),
            updateTriggers: {
              getFillColor: [colors, cellIndices],
              getLineColor: [colors, cellIndices],
            },
          }),
        );
      } else {
        layers.push(
          new PathLayer({
            id: 'cells-continuous-outline',
            ...revealProps({ signature: colors }),
            data: pathData(binaryPolygonData['0']),
            _pathType: 'open',
            visible: cellsLayerVisible,
            getColor: getContinuousColor,
            widthUnits: 'pixels',
            widthMinPixels: 0.5,
            widthMaxPixels: 20,
            getWidth: polygonLineWidth,
            opacity: polygonOpacity,
            jointRounded: false,
            miterLimit: 0,
            pickable: true,
            autoHighlight: true,
            //@ts-expect-error
            onHover: (info: PolygonPickingInfo) =>
              getPolygonTooltip(info, getContinuousTooltipText(info)),
            updateTriggers: { getColor: [colors, cellIndices] },
          }),
        );
      }
      return layers;
    }

    for (const key in binaryPolygonData) {
      const keyInt = parseInt(key, 10);
      if (layerVisibility[keyInt] === false) continue;

      const annotationValue = cellAnnotationsCats[keyInt];
      const fillColor = cellColorOverrides[annotationValue] ||
        cellAnnotationsColorMap[annotationValue] || [128, 128, 128];
      const dataKey = key as keyof typeof binaryPolygonData;

      if (binaryPolygonData[dataKey].points) {
        layers.push(
          pointsLayer(annotationValue, binaryPolygonData[dataKey], fillColor, {
            ...revealProps({ signature: cellsDataState.cellAnnotationsSelection?.value }),
            pickable: true,
            autoHighlight: true,
            onHover: (info: PolygonPickingInfo) => getPolygonTooltip(info),
            updateTriggers: { getFillColor: [fillColor] },
          }),
        );
      } else if (drawFilled) {
        layers.push(
          new SolidPolygonLayer({
            id: annotationValue,
            ...revealProps({ signature: cellsDataState.cellAnnotationsSelection?.value }),
            data: polygonData(binaryPolygonData[dataKey]),
            visible: cellsLayerVisible,
            getLineColor: fillColor,
            getFillColor: fillColor,
            opacity: polygonOpacity,
            filled: true,
            positionFormat: 'XY',
            pickable: true,
            _normalize: false,
            autoHighlight: true,
            useDevicePixels: false,
            //@ts-expect-error
            onHover: (info: PolygonPickingInfo) => getPolygonTooltip(info),
            updateTriggers: { getColor: [fillColor] },
          }),
        );
      } else {
        layers.push(
          new PathLayer({
            id: `${annotationValue}-outline`,
            ...revealProps({ signature: cellsDataState.cellAnnotationsSelection?.value }),
            data: pathData(binaryPolygonData[dataKey]),
            _pathType: 'open',
            visible: cellsLayerVisible,
            getColor: fillColor,
            widthUnits: 'pixels',
            widthMinPixels: 0.5,
            widthMaxPixels: 20,
            getWidth: polygonLineWidth,
            opacity: polygonOpacity,
            jointRounded: false,
            miterLimit: 0,
            pickable: true,
            autoHighlight: true,
            //@ts-expect-error
            onHover: (info: PolygonPickingInfo) => getPolygonTooltip(info),
            updateTriggers: { getColor: [fillColor] },
          }),
        );
      }
    }

    return layers;
  }, [
    flatPolygonsMismatch,
    binaryPolygonData,
    baseBinaryPolygonData,
    layerVisibility,
    polygonOpacity,
    polygonLineWidth,
    cellPointSize,
    cellsMenuAlignment,
    drawFilled,
    cellsLayerVisible,
    cellAnnotationsColorMap,
    cellColorOverrides,
    continuousCellColors,
    cellsDataState.annotationType,
    cellsDataState.cellAnnotationsSelection,
    expressionActive,
    expressionColors,
    expressionOverride?.values,
    expressionOverride?.gene,
  ]);

  // Parent-level accordion grouping, hoisted so the legend header can offer
  // collapse/expand-all controls (only meaningful when groups are present).
  const cellGroupParentKeys = useMemo<string[]>(() => {
    const hierarchyLevels: any = celltypeHierarchy.celltype_hierarchy_levels || [];
    const hierarchyKeys = celltypeHierarchy.keys || {};
    const l1Keys = Object.keys(hierarchyKeys);

    const selectionValue = cellsDataState.cellAnnotationsSelection?.value;
    const isHierarchyLevelSelected = selectionValue
      ? hierarchyLevels.includes(selectionValue)
      : false;
    const isPlottingLevel1 = cellsDataState.cellAnnotationsCats.every((cat: string) =>
      l1Keys.includes(cat),
    );
    const shouldGroup = isHierarchyLevelSelected && !isPlottingLevel1;
    const breakdownKeys = secondaryBreakdown
      ? cellsDataState.cellAnnotationsCats.map((cat: string) => BREAKDOWN_KEY_PREFIX + cat)
      : [];
    if (!shouldGroup) return breakdownKeys;

    const getParentL1 = (catName: string) => {
      for (const [l1, levels] of Object.entries(
        hierarchyKeys as Record<string, Record<string, string[]>>,
      )) {
        for (const values of Object.values(levels)) {
          if (Array.isArray(values) && values.includes(catName)) {
            return l1;
          }
        }
      }
      return catName;
    };

    const parents: string[] = [];
    cellsDataState.cellAnnotationsCats.forEach((celltype: string) => {
      const parent = getParentL1(celltype);
      if (!parents.includes(parent)) parents.push(parent);
    });
    return [...parents, ...breakdownKeys];
  }, [
    secondaryBreakdown,
    celltypeHierarchy,
    cellsDataState.cellAnnotationsSelection,
    cellsDataState.cellAnnotationsCats,
  ]);

  const hasCellGroups = cellGroupParentKeys.length > 0;

  // Hierarchy groups start expanded; a secondary breakdown starts collapsed (it is open
  // only once set to false).
  const isGroupCollapsed = (collapsed: Record<string, boolean>, key: string) =>
    key.startsWith(BREAKDOWN_KEY_PREFIX) ? collapsed[key] !== false : !!collapsed[key];

  const allCellGroupsCollapsed =
    cellGroupParentKeys.length > 0 &&
    cellGroupParentKeys.every((key) => isGroupCollapsed(collapsedCellGroups, key));

  const handleToggleAllCellGroups = useCallback(() => {
    setCollapsedCellGroups((prev) => {
      const collapse = !cellGroupParentKeys.every((key) => isGroupCollapsed(prev, key));
      const next = { ...prev };
      cellGroupParentKeys.forEach((key) => {
        next[key] = collapse;
      });
      return next;
    });
  }, [cellGroupParentKeys]);

  // ---- Cells sidebar panel (see ui/CellsLayerMenu) ----
  const renderControls = () => (
    <CellsLayerMenu
      cellsMenuAlignment={cellsMenuAlignment}
      handleCellsMenuTypeChange={handleCellsMenuTypeChange}
      cellAnnotationDropdownOptions={cellAnnotationDropdownOptions}
      isLoadingAnnotations={isLoadingAnnotations}
      cellsDataState={cellsDataState}
      setCellsDataState={setCellsDataState}
      onCellAnnotationSelected={onCellAnnotationSelected}
      expressionOverlay={
        expressionActive && expressionOverride
          ? { kind: expressionOverride.kind, gene: expressionOverride.gene }
          : null
      }
      handleCellAnnotationsChange={handleCellAnnotationsChange}
      setBinaryPolygonData={setBinaryPolygonData}
      setIsLoadingPolygonAnnotations={setIsLoadingPolygonAnnotations}
      cellsGeometryLoading={cellsGeometryLoading}
      segmentations={segmentations}
      selectedSegmentationPath={selectedSegmentation?.path ?? null}
      onSegmentationChange={handleSegmentationChange}
      segmentationAlert={segmentationAlert}
      isLoadingPolygonAnnotations={isLoadingPolygonAnnotations}
      continuousScale={continuousScale}
      layerVisibility={layerVisibility}
      handleCellLayerVisibilityChange={handleCellLayerVisibilityChange}
      handleToggleAllCellLayers={handleToggleAllCellLayers}
      hasCellGroups={hasCellGroups}
      allCellGroupsCollapsed={allCellGroupsCollapsed}
      handleToggleAllCellGroups={handleToggleAllCellGroups}
      collapsedCellGroups={collapsedCellGroups}
      setCollapsedCellGroups={setCollapsedCellGroups}
      celltypeHierarchy={celltypeHierarchy}
      cellAnnotationsColorMap={cellAnnotationsColorMap}
      cellColorOverrides={cellColorOverrides}
      setCellColorOverrides={setCellColorOverrides}
      categoryLimitAlert={categoryLimitAlert}
      onDismissCategoryLimitAlert={() => setCategoryLimitAlert(null)}
      secondaryAnnotation={{
        selection: secondaryState.selection,
        available: secondaryAvailable,
        loading: isLoadingSecondary,
        alert: secondaryAlert,
        onDismissAlert: () => setSecondaryAlert(null),
        onChange: handleSecondaryAnnotationChange,
        breakdown: secondaryBreakdown,
        breakdownKeyPrefix: BREAKDOWN_KEY_PREFIX,
        heatmapOpen,
        onToggleHeatmap: () => setHeatmapOpen((open) => !open),
      }}
    />
  );

  const renderHeatmap = () =>
    secondaryBreakdown && cellsDataState.cellAnnotationsSelection ? (
      <SecondaryHeatmap
        primaryLabel={cellsDataState.cellAnnotationsSelection.label}
        secondaryLabel={secondaryBreakdown.label}
        primaryCats={cellsDataState.cellAnnotationsCats}
        breakdown={secondaryBreakdown}
        primaryOrder={legendPrimaryOrder}
        primaryCounts={primaryCounts}
        primaryColors={primaryColors}
      />
    ) : null;

  // ---- Cells settings panel (see ui/CellsLayerMenu) ----
  const renderSettings = () => (
    <CellsLayerSettings
      polygonOpacity={polygonOpacity}
      handleOpacityChange={handleOpacityChange}
      cellsMenuAlignment={cellsMenuAlignment}
      polygonLineWidth={polygonLineWidth}
      setPolygonLineWidth={setPolygonLineWidth}
      cellPointSize={cellPointSize}
      setCellPointSize={setCellPointSize}
      polygonResolutionMode={polygonResolutionMode}
      handlePolygonResolutionChange={handlePolygonResolutionChange}
      nCells={nCells}
    />
  );

  return {
    layers: polygonLayers,
    renderControls,
    renderSettings,
    renderHeatmap,
    heatmapOpen: heatmapActive,
    setHeatmapOpen,
    // Background progress, NOT a gate: the tissue page renders without waiting on
    // it. Drives the on-canvas indicator so cells appearing late is legible.
    cellsGeometryLoading,
    // Cell outlines are indexed in the worker: lasso selection can run, over nCells cells.
    cellsReady: geomReady,
    nCells,
    // Mean cell extent in world units, for widths given in cells.
    cellSizeWorld,
    selectCellsInPolygon,
    selectCellsAlongPath,
    // Which cells are drawn; a new value means a lasso should be re-run.
    drawnCellGroups: drawnGroups,
    polygonFetching,
    // Set when the cell-polygon vertex fetch fails; used above to stop
    // cellsGeometryLoading from spinning forever. Not itself alarming — many
    // tissues legitimately have no cells group at all — so it isn't surfaced
    // as an alert (see App's tissueLoadError, gated on the image only).
    polygonError,
    // exposed for the image export + cells badge in deckLayers
    cellsDataState,
    cellAnnotationsColorMap,
    cellColorOverrides,
    layerVisibility,
    celltypeHierarchy,
    // continuous gradient for the selected annotation (viridis unless overridden)
    continuousScale,
    // per-cell colors (packed RGB), for the UMAP pane to mirror
    continuousCellColors,
    expressionColors,
    expressionActive,
    expressionOverride,
    flatPolygonsMismatch,
    shareSlice,
  };
};
