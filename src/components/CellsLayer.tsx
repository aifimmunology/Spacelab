import type React from 'react';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { SolidPolygonLayer, PathLayer, GeoJsonLayer } from '@deck.gl/layers';

import type {
  CellAnnotationsColorMapType,
  CellsDataStateType,
  PolygonResolutionModeType,
  PolygonResolutionLevelType,
  PolygonCullStateType,
  binaryPolygonDataType,
  CellAnnotationOptionType,
  DataSource,
  PolygonPickingInfo,
  SegmentationOption,
  ZarrGroupSource,
} from '../config/types';
import type { Affine2D } from '../utils/affine';
import { invert, unitScale } from '../spatialdata/transforms';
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
  separateGroups,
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
import { getPolygonTooltip } from '../utils/tooltips';
import { CellsLayerMenu, CellsLayerSettings } from '../ui/CellsLayerMenu';
import { parseCellsSlice, type ShareSlice } from '../utils/shareState';

// On-screen cell size (px) at which a GeoJSON segmentation switches to in-view
// polygons with outlines — the standard layer's full-resolution threshold.
// GeoJSON is always drawn this way; the "View cells as" setting doesn't apply.
const GEOJSON_ZOOMED_IN_PX = POLYGON_AUTO_RESOLUTION_PX.high;

// Color of a segmentation drawn without annotations: nothing selected, or its
// polygon count doesn't match the cell table. Same as the "All cells" category.
const SINGLE_SEGMENTATION_COLOR = ANNOTATION_COLORS[0];

// Element -> image-pixel affine as a deck.gl modelMatrix (column-major 4x4).
const affineToModelMatrix = (t: Affine2D) =>
  // biome-ignore format: column-major 4x4
  [
    t.a, t.c, 0, 0,
    t.b, t.d, 0, 0,
    0, 0, 1, 0,
    t.tx, t.ty, 0, 1,
  ];

// World-space rect -> the bbox of its corners in the element's own coordinates.
const boundsToElement = (
  b: [number, number, number, number],
  toWorld: Affine2D,
): [number, number, number, number] => {
  const inv = invert(toWorld);
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [x, y] of [
    [b[0], b[1]],
    [b[2], b[1]],
    [b[0], b[3]],
    [b[2], b[3]],
  ]) {
    xs.push(inv.a * x + inv.b * y + inv.tx);
    ys.push(inv.c * x + inv.d * y + inv.ty);
  }
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};

// How many GeoJSON segmentations stay loaded, the active one included. At 1M
// polygons each costs ~250 MB of binary plus the worker's parsed features.
const GEOJSON_CACHE_ENTRIES = 2;

interface GeojsonFull {
  binary: any; // loaders.gl BinaryFeatureCollection, every polygon
  nPolygons: number;
  meanExtent: number; // mean bbox extent, in the GeoJSON's own units
}

const isGeoJsonPath = (path: string) => /\.geojson$/i.test(path);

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

// Per-cell viridis RGB lookup (packed) for expression values over [min, max].
const computeExpressionColors = (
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
// Expression override (driven by the transcripts layer's "view as counts" mode):
// when active, the cell polygons are colored by the focused gene's per-cell
// expression (viridis), overriding the selected annotation. Hiding the cells
// layer still hides them (the layer honors cellsLayerVisible).
export interface CellExpressionOverride {
  active: boolean;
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
  const [celltypeHierarchy, setCelltypeHierarchy] = useState<Record<string, string>>({});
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

  const [polygonOpacity, setPolygonOpacity] = usePerDatasetState<number>(selectedDatasetUUID, 0.75);
  // Outline line width (pixels), used when cells are shown as outlines.
  const [polygonLineWidth, setPolygonLineWidth] = usePerDatasetState<number>(
    selectedDatasetUUID,
    2,
  );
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
  // The manifest's "segmentations" (set by the manifest read below) are
  // alternatives to the default outlines: a flat vertex array, drawn through the
  // same polygon worker, or a GeoJSON file, drawn by GeoJsonLayer. null = default.
  const [segmentations, setSegmentations] = useState<SegmentationOption[]>([]);
  const [segmentationPath, setSegmentationPath] = usePerDatasetState<string | null>(
    selectedDatasetUUID,
    null,
  );
  const selectedSegmentation = segmentations.find((s) => s.path === segmentationPath) ?? null;
  const segmentationKind: 'Xenium segmentations' | 'flat' | 'geojson' = !selectedSegmentation
    ? 'Xenium segmentations'
    : isGeoJsonPath(selectedSegmentation.path)
      ? 'geojson'
      : 'flat';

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
  // Keyed on GeoJSON choices too, though the worker never draws them: coming back
  // to the default re-activates it, which drops the worker's groups, and only a
  // key change makes this side resend them.
  const geomKey = selectedDatasetUUID
    ? `${selectedDatasetUUID}|${selectedSegmentation?.path ?? ''}`
    : null;

  // The polygon worker keeps recently used geometries (see polygons.worker.ts).
  // On every key change this side asks it to ACTIVATE the cached one first; only
  // a NOT_CACHED reply sets fetchKey, and only then does a loader download.
  // Cleared again once that geometry is INIT'd, so a later switch back to it
  // asks the cache instead of re-enabling (and so refetching from) its loader.
  const [fetchKey, setFetchKey] = useState<string | null>(null);
  const shouldFetch = imageReady && !!geomKey && fetchKey === geomKey;

  // Only the selected segmentation's loader runs.
  const zarrPolygons = usePolygonData(
    cellsZarr,
    cellsZarr ? selectedDatasetUUID : null,
    shouldFetch && segmentationKind === 'Xenium segmentations',
  );
  const parquetPolygons = useSpatialDataPolygonData(
    rootUrl,
    usesShapesParquet && sidecars.resolved ? selectedDatasetUUID : null,
    shouldFetch && segmentationKind === 'Xenium segmentations',
    spatialDataElements,
  );
  const flatSegmentationPolygons = usePolygonData(
    segmentationKind === 'flat' ? segmentationSource : null,
    selectedDatasetUUID,
    shouldFetch && segmentationKind === 'flat',
    'polygon_vertices',
  );
  const {
    polygonOffset,
    polygonCoords,
    releasePolygonCoords,
    loading: polygonFetching,
    error: polygonError,
  } = segmentationKind === 'flat'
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

  useEffect(() => {
    if (!selectedDatasetUUID) {
      setCustomColors({});
      setObsColumnsToKeep(null);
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
        setSegmentations(parseSegmentations(entry?.segmentations));
      })
      .catch(() => {
        if (!cancelled) {
          setCustomColors({});
          setObsColumnsToKeep(null);
          setSegmentations([]);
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
        const { options, hierarchy } = await annotationLoaders.options(selectedDatasetUUID);

        if (isMounted) {
          // Every obs column the data has; the manifest's obsColumnsToKeep (below)
          // is the only filter.
          let visibleOptions = options;

          // If the dataset declares a celltype hierarchy, surface those levels
          // first (in their declared order), then the remaining options as-is.
          const hierarchyLevels = hierarchy?.celltype_hierarchy_levels;
          if (Array.isArray(hierarchyLevels)) {
            const ordered = hierarchyLevels.filter(
              (lvl: unknown): lvl is string =>
                typeof lvl === 'string' && visibleOptions.includes(lvl),
            );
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
          setCelltypeHierarchy(hierarchy);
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
  }, [selectedDatasetUUID, obsColumnsToKeep, rootUrl, isSpatialData, spatialDataElements]);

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
          const raw = column.values;

          const uniqueSorted = Array.from(new Set(Array.from(raw as ArrayLike<number>)))
            .filter((v) => Number.isFinite(v))
            .sort((a, b) => a - b);
          const codeOf = new Map<number, number>(uniqueSorted.map((v, i) => [v, i]));

          cats = uniqueSorted.map((v) => String(v));
          // Missing (NaN) values get their own trailing category rather than
          // being lumped into the first one.
          let hasMissing = false;
          for (let i = 0; i < raw.length; i++) {
            if (!Number.isFinite(raw[i])) {
              hasMissing = true;
              break;
            }
          }
          if (hasMissing) cats.push('NA');
          const missingCode = cats.length - 1;
          codeData = new Uint8Array(raw.length);
          for (let i = 0; i < raw.length; i++) {
            codeData[i] = Number.isFinite(raw[i]) ? (codeOf.get(raw[i]) ?? 0) : missingCode;
          }
        } else {
          cats = column.categories;
          codeData = column.codes as Uint8Array;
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
    if (parsedCellsShare.renderAs !== undefined) setCellsMenuAlignment(parsedCellsShare.renderAs);
    if (parsedCellsShare.resolution !== undefined)
      setPolygonResolutionMode(parsedCellsShare.resolution);
    if (parsedCellsShare.colors) setCellColorOverrides(parsedCellsShare.colors);
  }, [
    parsedCellsShare,
    selectedDatasetUUID,
    setPolygonOpacity,
    setPolygonLineWidth,
    setCellsMenuAlignment,
    setPolygonResolutionMode,
    setCellColorOverrides,
  ]);

  // Resets the active cell-annotation coloring back to "None" (all cells).
  const clearCellAnnotations = useCallback(() => {
    setCellsDataState((prev) => ({
      ...prev,
      cellAnnotationsSelection: null,
      cellAnnotationsCodes: {},
      cellAnnotationsCats: [],
      annotationType: 'categorical',
      continuousValues: null,
      continuousRange: null,
    }));
    setCellAnnotationsColorMap({});
    setBinaryPolygonData(null);
    setIsLoadingPolygonAnnotations(false);
  }, [setCellsDataState, setCellAnnotationsColorMap]);

  // When polygons start being colored by transcript counts or gene scores, clear
  // any active cell labels. Otherwise a shared/saved view keeps the annotation
  // selection alongside the expression state and reopens defaulting to the
  // annotation instead of the gene scores. Edge-triggered (false -> true) so that
  // switching back to an annotation (which turns expression off) is not clobbered.
  const prevExpressionActiveRef = useRef(expressionActive);
  useEffect(() => {
    if (expressionActive && !prevExpressionActiveRef.current) {
      clearCellAnnotations();
    }
    prevExpressionActiveRef.current = expressionActive;
  }, [expressionActive, clearCellAnnotations]);

  // Serializes the annotation dropdown value, the categories toggled off (by name),
  // and the cell display settings. Color overrides are omitted when none are set.
  const serializeCellsShare = useCallback(
    () => ({
      annotation: cellsDataState.cellAnnotationsSelection?.value ?? null,
      hidden: cellsDataState.cellAnnotationsCats.filter((_, i) => layerVisibility[i] === false),
      opacity: polygonOpacity,
      lineWidth: polygonLineWidth,
      renderAs: cellsMenuAlignment,
      resolution: polygonResolutionMode,
      ...(Object.keys(cellColorOverrides).length ? { colors: cellColorOverrides } : {}),
    }),
    [
      cellsDataState.cellAnnotationsSelection,
      cellsDataState.cellAnnotationsCats,
      layerVisibility,
      polygonOpacity,
      polygonLineWidth,
      cellsMenuAlignment,
      polygonResolutionMode,
      cellColorOverrides,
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
  const groupsSentRef = useRef<unknown>(null);
  const baseGroupsSentRef = useRef(false);

  useEffect(() => {
    const worker = new Worker(new URL('../workers/polygons.worker.ts', import.meta.url), {
      type: 'module',
    });
    polygonWorkerRef.current = worker;

    worker.onmessage = (event) => {
      const { type, payload, slot, requestId, uuid } = event.data;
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
    };
  }, []);

  // --- Drop the previous tissue's geometry the moment the selection changes ---
  // Keyed on the uuid alone, NOT on the arrival of new vertices: the new tissue's
  // polygons now load behind its image, so anything gated on them would leave the
  // old tissue's cell layers drawn over the new image for the whole download.
  useEffect(() => {
    setBinaryPolygonData(null);
    setBaseBinaryPolygonData(null);
    setGeomInfo(null);
    setCullState(null);
    autoLevelRef.current = null;
    groupsSentRef.current = null;
    baseGroupsSentRef.current = false;
  }, [geomKey]);

  // --- Polygon worker: reuse the geometry if it is still cached ---
  // INIT_DONE (cached) or NOT_CACHED (download it; see fetchKey) comes back.
  // GeoJSON segmentations never go through this worker.
  useEffect(() => {
    const worker = polygonWorkerRef.current;
    if (!worker || !geomKey || segmentationKind === 'geojson') return;
    worker.postMessage({ type: 'ACTIVATE', uuid: geomKey });
  }, [geomKey, segmentationKind]);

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

  // The deck canvas is 100vw x 100vh, so the world-space view rect depends on the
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
    segmentationKind === 'flat' &&
    geomReady &&
    annotationLength !== null &&
    nCells !== annotationLength;
  const groupsPayload = useMemo<Record<number, number[]> | 'all' | null>(() => {
    if (flatPolygonsMismatch || cellsDataState.annotationType === 'continuous') return 'all';
    const codes = cellsDataState.cellAnnotationsCodes;
    return codes && Object.keys(codes).length > 0 ? codes : null;
  }, [flatPolygonsMismatch, cellsDataState.annotationType, cellsDataState.cellAnnotationsCodes]);

  // --- Build the annotation-grouped geometry ---
  useEffect(() => {
    const worker = polygonWorkerRef.current;
    if (!worker || !geomKey || !geomReady || !cullState) return;

    if (!groupsPayload) {
      setBinaryPolygonData(null);
      groupsSentRef.current = null;
      return;
    }

    if (groupsSentRef.current !== groupsPayload) {
      groupsSentRef.current = groupsPayload;
      worker.postMessage({
        type: 'SET_GROUPS',
        uuid: geomKey,
        slot: 'groups',
        groups: groupsPayload,
      });
      // Only an annotation change gets the sidebar spinner; a pan/zoom rebuild
      // would otherwise flash it on every gesture.
      setIsLoadingPolygonAnnotations(true);
    }

    const requestId = ++requestCounterRef.current;
    latestRequestRef.current.groups = requestId;
    worker.postMessage({
      type: 'BUILD',
      uuid: geomKey,
      slot: 'groups',
      requestId,
      resolutionLevel: resolutionLevels[cullState.level],
      viewBounds: cullState.bounds,
    });
  }, [groupsPayload, cullState, geomKey, geomReady, resolutionLevels]);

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
    if (!worker || !geomKey || !geomReady || !cullState) return;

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
      resolutionLevel: resolutionLevels[cullState.level],
      viewBounds: cullState.bounds,
    });
  }, [expressionActive, cullState, geomKey, geomReady, resolutionLevels]);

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
  const expressionColors = useMemo(
    () =>
      expressionActive
        ? computeExpressionColors(
            expressionOverride?.values ?? null,
            expressionOverride?.range ?? null,
          )
        : null,
    [expressionActive, expressionOverride?.values, expressionOverride?.range],
  );

  // At the "low" auto level a cell covers only a couple of screen pixels, where its
  // outline and its fill are the same handful of pixels — but PathLayer expands
  // every segment into a lineWidth-wide quad, so outline mode costs ~2.4x the
  // triangles and ~6x the alpha-blended fill of SolidPolygonLayer for an identical
  // picture. Drawing outlines as fills at that zoom is the cheap half of an
  // indistinguishable pair. Only in auto mode: a pinned level stays literal.
  const flattenOutlineToFill = polygonResolutionMode === 'auto' && cullState?.level === 'low';
  const drawFilled = cellsMenuAlignment === 'solid' || flattenOutlineToFill;

  // --- GeoJSON segmentation ---
  // Converted to binary (loaders.gl geojsonToBinary) in a worker and drawn by
  // GeoJsonLayer instead of the polygon worker's layers. Zoomed out: every
  // polygon, fill only. Zoomed in: only the polygons in the (padded) view,
  // rebuilt by the worker as the camera moves, with outlines.
  const geojsonWorkerRef = useRef<Worker | null>(null);
  const geojsonRequestRef = useRef<{ id: number; bounds: [number, number, number, number] | null }>(
    { id: 0, bounds: null },
  );
  const geojsonZoomedInRef = useRef(false);
  const [geojsonFull, setGeojsonFull] = useState<GeojsonFull | null>(null);
  const [geojsonView, setGeojsonView] = useState<{ binary: any; cellIndex: Uint32Array } | null>(
    null,
  );
  const [geojsonZoomedIn, setGeojsonZoomedIn] = useState(false);
  const [geojsonError, setGeojsonError] = useState<string>();
  const geojsonUrl = segmentationKind === 'geojson' ? segmentationSource?.url : undefined;
  const geojsonToWorld = segmentationKind === 'geojson' ? segmentationSource?.toWorld : undefined;
  // Loaded GeoJSON segmentations outlive a switch away, keyed by URL, so
  // switching back skips the download and parse: the converter worker (which
  // keeps the parsed features for in-view rebuilds) plus the full binary. A
  // worker still loading keeps filling its entry in the background.
  const geojsonCacheRef = useRef(
    new Map<string, { worker: Worker; full: GeojsonFull | null; error?: string }>(),
  );
  const geojsonActiveUrlRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    setGeojsonView(null);
    setGeojsonZoomedIn(false);
    geojsonZoomedInRef.current = false;
    geojsonRequestRef.current = { id: 0, bounds: null };
    geojsonActiveUrlRef.current = geojsonUrl;
    const cache = geojsonCacheRef.current;
    const cached = geojsonUrl ? cache.get(geojsonUrl) : undefined;
    if (!geojsonUrl || !imageReady || cached) {
      setGeojsonFull(cached?.full ?? null);
      setGeojsonError(cached?.error);
      geojsonWorkerRef.current = cached?.worker ?? null;
      if (geojsonUrl && cached) {
        cache.delete(geojsonUrl); // re-insert: Map order doubles as LRU order
        cache.set(geojsonUrl, cached);
      }
      return;
    }

    setGeojsonFull(null);
    setGeojsonError(undefined);
    const url = geojsonUrl;
    const worker = new Worker(new URL('../workers/geojsonBinary.worker.ts', import.meta.url), {
      type: 'module',
    });
    const entry: { worker: Worker; full: GeojsonFull | null; error?: string } = {
      worker,
      full: null,
    };
    worker.onmessage = (e) => {
      const msg = e.data;
      const active = geojsonActiveUrlRef.current === url;
      if (msg.type === 'LOADED') {
        console.info(
          `GeoJSON segmentation: ${msg.nPolygons} polygons -> binary in ${msg.ms.toFixed(0)} ms`,
        );
        entry.full = { binary: msg.binary, nPolygons: msg.nPolygons, meanExtent: msg.meanExtent };
        if (active) setGeojsonFull(entry.full);
      } else if (msg.type === 'VIEW') {
        if (!active || msg.requestId !== geojsonRequestRef.current.id) return; // superseded
        setGeojsonView({ binary: msg.binary, cellIndex: msg.cellIndex });
      } else {
        console.error('GeoJSON segmentation worker:', msg.message);
        if (active) setGeojsonError(msg.message);
        // Not cached: picking it again retries the download.
        worker.terminate();
        if (cache.get(url) === entry) cache.delete(url);
      }
    };
    worker.postMessage({ type: 'LOAD', url });
    cache.set(url, entry);
    geojsonWorkerRef.current = worker;
    for (const [key, old] of cache) {
      if (cache.size <= GEOJSON_CACHE_ENTRIES) break;
      if (key === url) continue;
      old.worker.terminate();
      cache.delete(key);
    }
  }, [geojsonUrl, imageReady]);
  useEffect(() => {
    const cache = geojsonCacheRef.current;
    return () => {
      for (const { worker } of cache.values()) worker.terminate();
      cache.clear();
    };
  }, []);

  // Debounced like the standard cull: on settle, decide zoomed in/out from the
  // on-screen cell size, and when zoomed in request a new in-view binary only
  // once the viewport leaves the padded rect last requested.
  useEffect(() => {
    if (!geojsonFull || !geojsonToWorld) return;
    const timer = window.setTimeout(() => {
      const zoom = viewZoomScalar(viewStateDetail);
      const cellPx =
        zoom === null ? 0 : geojsonFull.meanExtent * unitScale(geojsonToWorld) * 2 ** zoom;
      // Sticky like autoPolygonResolution, so zooming near the threshold doesn't flip-flop.
      const threshold = geojsonZoomedInRef.current
        ? GEOJSON_ZOOMED_IN_PX * POLYGON_AUTO_RESOLUTION_HYSTERESIS
        : GEOJSON_ZOOMED_IN_PX;
      const zoomedIn = cellPx >= threshold;
      geojsonZoomedInRef.current = zoomedIn;
      setGeojsonZoomedIn(zoomedIn);
      if (!zoomedIn) return;

      const view = viewportWorldBounds(viewStateDetail, window.innerWidth, window.innerHeight);
      const worker = geojsonWorkerRef.current;
      if (!view || !worker) return;
      const last = geojsonRequestRef.current.bounds;
      if (last && boundsContain(last, view)) return;
      const bounds = padBounds(view, POLYGON_CULL_PADDING);
      const id = geojsonRequestRef.current.id + 1;
      geojsonRequestRef.current = { id, bounds };
      worker.postMessage({
        type: 'VIEW',
        requestId: id,
        bounds: boundsToElement(bounds, geojsonToWorld),
      });
    }, POLYGON_CULL_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [geojsonFull, geojsonToWorld, viewStateDetail, resizeTick]);

  const geojsonPolygonsMismatch =
    !!geojsonFull && annotationLength !== null && geojsonFull.nPolygons !== annotationLength;

  // RGBA per polygon, by the same rules as the polygon worker's layers: polygon
  // i is cell i of the table. Hidden categories get alpha 0.
  const geojsonCellColors = useMemo(() => {
    if (!geojsonFull) return null;
    const n = geojsonFull.nPolygons;
    const out = new Uint8Array(n * 4);
    const fillAll = ([r, g, b]: readonly number[]) => {
      for (let i = 0; i < n; i++) out.set([r, g, b, 255], i * 4);
    };
    const fromPacked = (rgb: Uint8Array) => {
      for (let i = 0; i < n; i++) {
        const o = i * 3;
        if (o + 2 < rgb.length) out.set([rgb[o], rgb[o + 1], rgb[o + 2], 255], i * 4);
        else out.set([128, 128, 128, 255], i * 4);
      }
    };

    if (geojsonPolygonsMismatch) fillAll(SINGLE_SEGMENTATION_COLOR);
    else if (expressionActive) {
      if (expressionColors) fromPacked(expressionColors);
      else fillAll([128, 128, 128]); // per-cell values still loading
    } else if (
      cellsDataState.cellAnnotationsSelection &&
      cellsDataState.annotationType === 'continuous' &&
      continuousCellColors
    ) {
      fromPacked(continuousCellColors);
    } else if (
      cellsDataState.cellAnnotationsSelection &&
      Object.keys(cellsDataState.cellAnnotationsCodes).length > 0
    ) {
      for (const key in cellsDataState.cellAnnotationsCodes) {
        const ord = parseInt(key, 10);
        const category = cellsDataState.cellAnnotationsCats[ord];
        const [r, g, b] = cellColorOverrides[category] ||
          cellAnnotationsColorMap[category] || [128, 128, 128];
        const a = layerVisibility[ord] === false ? 0 : 255;
        for (const cell of cellsDataState.cellAnnotationsCodes[key]) {
          if (cell < n) out.set([r, g, b, a], cell * 4);
        }
      }
    } else fillAll(SINGLE_SEGMENTATION_COLOR);
    return out;
  }, [
    geojsonFull,
    geojsonPolygonsMismatch,
    expressionActive,
    expressionColors,
    continuousCellColors,
    cellsDataState.cellAnnotationsSelection,
    cellsDataState.annotationType,
    cellsDataState.cellAnnotationsCodes,
    cellsDataState.cellAnnotationsCats,
    cellColorOverrides,
    cellAnnotationsColorMap,
    layerVisibility,
  ]);

  // An annotation change raises the "Loading cells" spinner and the polygon
  // worker's grouped build lowers it, but a GeoJSON segmentation never goes
  // through that worker: its build is done once the per-cell colors exist.
  useEffect(() => {
    if (segmentationKind === 'geojson' && geojsonCellColors) {
      setIsLoadingPolygonAnnotations(false);
    }
  }, [segmentationKind, geojsonCellColors]);

  // Per-vertex color attributes (GeoJsonLayer spreads polygons.attributes into
  // both its fill and outline sublayers). `featureIds` index the binary's own
  // features, so the in-view subset maps back to cells through cellIndex.
  // Outlines are white, faded out with their cell (hidden categories vanish).
  const colorGeojson = useCallback(
    (binary: any, cellIndex: Uint32Array | null, cellColors: Uint8Array) => {
      const p = binary.polygons;
      const fid = p.featureIds.value;
      const fill = new Uint8Array(fid.length * 4);
      const line = new Uint8Array(fid.length * 4);
      for (let v = 0; v < fid.length; v++) {
        const o = (cellIndex ? cellIndex[fid[v]] : fid[v]) * 4;
        const d = v * 4;
        fill[d] = cellColors[o];
        fill[d + 1] = cellColors[o + 1];
        fill[d + 2] = cellColors[o + 2];
        fill[d + 3] = cellColors[o + 3];
        line[d] = 255;
        line[d + 1] = 255;
        line[d + 2] = 255;
        line[d + 3] = cellColors[o + 3];
      }
      return {
        ...binary,
        polygons: {
          ...p,
          attributes: {
            ...p.attributes,
            getFillColor: { value: fill, size: 4, normalized: true },
            getColor: { value: line, size: 4, normalized: true },
          },
        },
      };
    },
    [],
  );
  const geojsonFullColored = useMemo(
    () =>
      geojsonFull && geojsonCellColors
        ? colorGeojson(geojsonFull.binary, null, geojsonCellColors)
        : null,
    [geojsonFull, geojsonCellColors, colorGeojson],
  );
  const geojsonViewColored = useMemo(
    () =>
      geojsonView && geojsonCellColors
        ? colorGeojson(geojsonView.binary, geojsonView.cellIndex, geojsonCellColors)
        : null,
    [geojsonView, geojsonCellColors, colorGeojson],
  );
  const geojsonModelMatrix = useMemo(
    () => (geojsonToWorld ? affineToModelMatrix(geojsonToWorld) : null),
    [geojsonToWorld],
  );

  const geojsonLayers = useMemo(() => {
    if (!geojsonFullColored || !geojsonModelMatrix || !selectedDatasetUUID || !cellsLayerVisible)
      return [];
    const common = {
      // deck.gl's typings want a math.gl Matrix4; a plain 16-array works at runtime.
      modelMatrix: geojsonModelMatrix as any,
      opacity: polygonOpacity,
      lineWidthUnits: 'pixels' as const,
      getLineWidth: polygonLineWidth,
    };
    // Until the first in-view binary lands, the full fill stands in for it.
    const showView = geojsonZoomedIn && !!geojsonViewColored;
    // Two layers rather than swapping data on one, so going back to zoomed out
    // reuses the full set already on the GPU instead of re-uploading it.
    const layers: GeoJsonLayer[] = [
      new GeoJsonLayer({
        ...common,
        id: `geojson-cells-all-${selectedDatasetUUID}`,
        data: geojsonFullColored,
        filled: true,
        stroked: false,
        visible: !showView,
      }),
    ];
    if (geojsonViewColored) {
      layers.push(
        new GeoJsonLayer({
          ...common,
          id: `geojson-cells-view-${selectedDatasetUUID}`,
          data: geojsonViewColored,
          filled: true,
          stroked: true,
          visible: showView,
        }),
      );
    }
    return layers;
  }, [
    geojsonFullColored,
    geojsonViewColored,
    geojsonModelMatrix,
    geojsonZoomedIn,
    selectedDatasetUUID,
    cellsLayerVisible,
    polygonOpacity,
    polygonLineWidth,
  ]);

  // The selected segmentation's load state and problems, for the menu.
  const segmentationLoading =
    segmentationKind === 'geojson'
      ? !!selectedDatasetUUID && imageReady && !geojsonFull && !geojsonError
      : cellsGeometryLoading;
  const segmentationPolygonCount =
    segmentationKind === 'geojson' ? (geojsonFull?.nPolygons ?? 0) : nCells;
  const segmentationName = selectedSegmentation
    ? `segmentation "${selectedSegmentation.label}"`
    : 'the Xenium segmentations';
  const segmentationLoadError = segmentationKind === 'geojson' ? geojsonError : polygonError;
  const segmentationAlert: { severity: 'error' | 'warning'; message: string } | null =
    selectedSegmentation && segmentationLoadError
      ? {
          severity: 'error',
          message: `Could not load segmentation "${selectedSegmentation.label}": ${segmentationLoadError}`,
        }
      : flatPolygonsMismatch || geojsonPolygonsMismatch
        ? {
            severity: 'warning',
            message:
              `The cell labels (obs) have ${annotationLength?.toLocaleString()} rows, but ` +
              `${segmentationName} has ${segmentationPolygonCount.toLocaleString()} polygons. ` +
              'Labels can only be matched to polygons when both have the same length and ' +
              'order, so the cells are shown in a single color. Correct the data so the ' +
              'labels and polygons line up.',
          }
        : null;

  const polygonLayers = useMemo(() => {
    // --- MISMATCHED SEGMENTATION: the polygons can't be matched to table rows,
    // so every annotation/expression coloring is off; one group, one color. ---
    if (flatPolygonsMismatch) {
      const all = binaryPolygonData?.['0'];
      if (!all) return [];
      const { positions, startIndices, length } = all;
      return [
        drawFilled
          ? new SolidPolygonLayer({
              id: 'cells-unmatched',
              data: {
                length,
                startIndices,
                attributes: { getPolygon: { value: positions, size: 2 } },
              },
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
              data: {
                length,
                startIndices,
                attributes: { getPath: { value: positions, size: 2 } },
              },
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
      const { positions, startIndices, cellIndices, length } = baseBinaryPolygonData['0'];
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

      if (drawFilled) {
        return [
          new SolidPolygonLayer({
            id: 'cells-expression',
            data: {
              length,
              startIndices,
              attributes: { getPolygon: { value: positions, size: 2 } },
            },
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
          data: { length, startIndices, attributes: { getPath: { value: positions, size: 2 } } },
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
      const { positions, startIndices, cellIndices, length } = binaryPolygonData['0'];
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

      if (drawFilled) {
        layers.push(
          new SolidPolygonLayer({
            id: 'cells-continuous',
            data: {
              length,
              startIndices,
              attributes: { getPolygon: { value: positions, size: 2 } },
            },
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
            data: { length, startIndices, attributes: { getPath: { value: positions, size: 2 } } },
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
      const { positions, startIndices, length } = binaryPolygonData[dataKey];

      if (drawFilled) {
        layers.push(
          new SolidPolygonLayer({
            id: annotationValue,
            data: {
              length: length,
              startIndices: startIndices,
              attributes: { getPolygon: { value: positions, size: 2 } },
            },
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
            data: {
              length: length,
              startIndices: startIndices,
              attributes: { getPath: { value: positions, size: 2 } },
            },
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
    if (!shouldGroup) return [];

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
    return parents;
  }, [
    celltypeHierarchy,
    cellsDataState.cellAnnotationsSelection,
    cellsDataState.cellAnnotationsCats,
  ]);

  const hasCellGroups = cellGroupParentKeys.length > 0;

  const allCellGroupsCollapsed =
    cellGroupParentKeys.length > 0 && cellGroupParentKeys.every((key) => collapsedCellGroups[key]);

  const handleToggleAllCellGroups = useCallback(() => {
    setCollapsedCellGroups((prev) => {
      const collapse = !cellGroupParentKeys.every((key) => prev[key]);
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
      cellAnnotationDropdownOptions={cellAnnotationDropdownOptions}
      isLoadingAnnotations={isLoadingAnnotations}
      cellsDataState={cellsDataState}
      setCellsDataState={setCellsDataState}
      onCellAnnotationSelected={onCellAnnotationSelected}
      handleCellAnnotationsChange={handleCellAnnotationsChange}
      setBinaryPolygonData={setBinaryPolygonData}
      setIsLoadingPolygonAnnotations={setIsLoadingPolygonAnnotations}
      cellsGeometryLoading={segmentationLoading}
      segmentations={segmentations}
      selectedSegmentationPath={selectedSegmentation?.path ?? null}
      onSegmentationChange={setSegmentationPath}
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
    />
  );

  // ---- Cells settings panel (see ui/CellsLayerMenu) ----
  const renderSettings = () => (
    <CellsLayerSettings
      polygonOpacity={polygonOpacity}
      handleOpacityChange={handleOpacityChange}
      cellsMenuAlignment={cellsMenuAlignment}
      setCellsMenuAlignment={setCellsMenuAlignment}
      handleCellsMenuTypeChange={handleCellsMenuTypeChange}
      polygonLineWidth={polygonLineWidth}
      setPolygonLineWidth={setPolygonLineWidth}
      polygonResolutionMode={polygonResolutionMode}
      handlePolygonResolutionChange={handlePolygonResolutionChange}
      nCells={segmentationPolygonCount}
      geojsonActive={segmentationKind === 'geojson'}
    />
  );

  return {
    layers: segmentationKind === 'geojson' ? geojsonLayers : polygonLayers,
    renderControls,
    renderSettings,
    // Background progress, NOT a gate: the tissue page renders without waiting on
    // it. Drives the on-canvas indicator so cells appearing late is legible.
    cellsGeometryLoading: segmentationLoading,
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
    shareSlice,
  };
};
