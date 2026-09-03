import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import * as zarr from 'zarrita';
import {
  Box,
  Typography,
  Slider,
  CircularProgress,
  Alert,
  Autocomplete,
  TextField,
  Checkbox,
  Button,
  IconButton,
  ToggleButtonGroup,
  ToggleButton,
} from '@mui/material';
import { Icon } from '@iconify/react';

import { SolidPolygonLayer, PathLayer } from '@deck.gl/layers';

import type {
  CellAnnotationsColorMapType,
  CellsDataStateType,
  PolygonResolutionModeType,
  PolygonResolutionLevelType,
  PolygonCullStateType,
  binaryPolygonDataType,
  CellAnnotationOptionType,
  PolygonPickingInfo,
} from '../config/types';
import { usePolygonData } from './dataLoaders';
import {
  ROOT_URL,
  ANNOTATION_COLORS,
  polygonResolutionOptions,
  HIDDEN_CELL_ANNOTATION_FIELDS,
  POLYGON_AUTO_RESOLUTION_PX,
  POLYGON_AUTO_RESOLUTION_HYSTERESIS,
  POLYGON_NOMINAL_CELL_EXTENT,
  POLYGON_CULL_PADDING,
  POLYGON_CULL_DEBOUNCE_MS,
} from '../config/constants';
import {
  separateGroups,
  sumCellCountsOfVisibleGroups,
  valueToViridis,
  valueToScale,
  VIRIDIS_STOPS,
  formatContinuousValue,
  viewportWorldBounds,
  viewZoomScalar,
  padBounds,
  boundsContain,
  autoPolygonResolution,
} from '../utils/functions';
import { getPolygonTooltip } from '../utils/tooltips';
import CustomLoadingCircle from '../ui/Loading';
import ContinuousColorBar from '../ui/ContinuousColorBar';
import ValueHistogram from '../ui/ValueHistogram';
import ViewCellPolygonsAsToggle from '../ui/CellsLayerMenu';
import { ColorSwatchPicker } from './ColorSwatchPicker';
import { parseCellsSlice, type ShareSlice } from '../utils/shareState';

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
  sharedValue?: unknown,
  expressionOverride?: CellExpressionOverride,
  // Called when the user actively changes the cell annotation, so the caller can
  // exit the transcripts "counts" expression overlay — the most recent of the two
  // is what colors the polygons.
  onCellAnnotationSelected?: () => void,
  // The detail view's orthographic view state ({ target, zoom }). Drives the
  // zoom-based resolution level and the view-window cull. Sampled on a debounce,
  // so a pan/zoom gesture does NOT rebuild geometry per frame.
  viewStateDetail?: { target?: number[]; zoom?: number | number[] } | null,
) => {
  const expressionActive = !!expressionOverride?.active;
  const [collapsedCellGroups, setCollapsedCellGroups] = useState<Record<string, boolean>>({});
  const [isLoadingPolygonAnnotations, setIsLoadingPolygonAnnotations] = useState(false);
  const [celltypeHierarchy, setCelltypeHierarchy] = useState<Record<string, string>>({});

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

  const {
    polygonOffset,
    polygonCoords,
    releasePolygonCoords,
    loading: polygonFetching,
    error: polygonError,
  } = usePolygonData(ROOT_URL, selectedDatasetUUID, imageReady);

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
      return;
    }
    let cancelled = false;
    fetch(`${ROOT_URL}/tissue-set-manifest.json`)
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
      })
      .catch(() => {
        if (!cancelled) {
          setCustomColors({});
          setObsColumnsToKeep(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedDatasetUUID]);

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
        const store = new zarr.FetchStore(
          `${ROOT_URL}/${selectedDatasetUUID}-spatial-viz.zarr/cell_info.zarr/`,
        );
        const obsAttrs = await zarr.open(store, { kind: 'group' });
        const attrs = obsAttrs.attrs as Record<string, any>;
        const options = attrs.annotation_dropdown_options || [];
        const hierarchy = attrs.celltype_hierarchy || {};

        if (isMounted) {
          let visibleOptions = options.filter(
            (cat: string) => !HIDDEN_CELL_ANNOTATION_FIELDS.includes(cat),
          );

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
  }, [selectedDatasetUUID, obsColumnsToKeep]);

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
    try {
      let cats: string[] = [];
      let codeData: Uint8Array = new Uint8Array();

      if (selectedKey !== 'None') {
        // Detect categorical vs continuous: categorical obs columns are zarr
        // groups whose attrs contain `categories`; continuous columns are plain
        // numeric arrays (group-open throws / no categories).
        let attrs: Record<string, any> = {};
        let isCategorical = false;
        try {
          const obsStore = new zarr.FetchStore(
            `${ROOT_URL}/${selectedDatasetUUID}-spatial-viz.zarr/cell_info.zarr/obs/${selectedKey}/`,
          );
          const obsAttrs = await zarr.open(obsStore, { kind: 'group' });
          attrs = obsAttrs.attrs as Record<string, any>;
          isCategorical = Array.isArray(attrs.categories);
        } catch {
          isCategorical = false;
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
          const valStore = new zarr.FetchStore(
            `${ROOT_URL}/${selectedDatasetUUID}-spatial-viz.zarr/cell_info.zarr/obs/${selectedKey}/`,
          );
          const valArr = await zarr.open(valStore, { kind: 'array' });
          const valChunk = await zarr.get(valArr);
          const values = new Float32Array(valChunk.data as ArrayLike<number>);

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

        if (!isCategorical) {
          // --- NUMERIC → SYNTHESIZED CATEGORICAL ---
          // Reached for numeric columns colored categorically (cluster names, or
          // a manifest continuous:false override like tls_index). No stored
          // `categories`, so build them from the distinct integer values (sorted
          // ascending) and remap each cell to that category's index, mirroring
          // the shape of a real categorical column.
          const valStore = new zarr.FetchStore(
            `${ROOT_URL}/${selectedDatasetUUID}-spatial-viz.zarr/cell_info.zarr/obs/${selectedKey}/`,
          );
          const valArr = await zarr.open(valStore, { kind: 'array' });
          const valChunk = await zarr.get(valArr);
          const raw = valChunk.data as ArrayLike<number>;

          const uniqueSorted = Array.from(new Set(Array.from(raw as ArrayLike<number>)))
            .filter((v) => Number.isFinite(v))
            .sort((a, b) => a - b);
          const codeOf = new Map<number, number>(uniqueSorted.map((v, i) => [v, i]));

          cats = uniqueSorted.map((v) => String(v));
          codeData = new Uint8Array(raw.length);
          for (let i = 0; i < raw.length; i++) codeData[i] = codeOf.get(raw[i]) ?? 0;
        } else {
          cats = attrs.categories;

          const codeStore = new zarr.FetchStore(
            `${ROOT_URL}/${selectedDatasetUUID}-spatial-viz.zarr/cell_info.zarr/obs/${selectedKey}/codes/`,
          );
          const codeArrZarr = await zarr.open(codeStore, { kind: 'array' });
          const codes = await zarr.get(codeArrZarr);
          codeData = codes.data as Uint8Array;
        }
      } else {
        const obsStore = new zarr.FetchStore(
          `${ROOT_URL}/${selectedDatasetUUID}-spatial-viz.zarr/cell_info.zarr/`,
        );
        const obsAttrs = await zarr.open(obsStore, { kind: 'group' });
        const attrs = obsAttrs.attrs as Record<string, any>;
        cats = ['All cells'];
        codeData = new Uint8Array(attrs.number_cells);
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
  } | null>(null);

  // Readiness is a SEPARATE signal from the measured cell size: gating the build
  // effects on the measurement itself means a degenerate or non-finite extent
  // (0, NaN) silently renders no cells at all — no error, no spinner, nothing to
  // diagnose. A bad measurement only costs a conservative auto level.
  const geomReady = geomInfo?.uuid === selectedDatasetUUID;
  // Reported by the worker's INIT_DONE, so the main thread doesn't keep the whole
  // vertex array alive just to count cells.
  const nCells = geomReady ? geomInfo!.nCells : 0;
  const measuredCellSize = geomReady ? geomInfo!.cellSizeWorld : 0;
  const cellSizeWorld =
    Number.isFinite(measuredCellSize) && measuredCellSize > 0
      ? measuredCellSize
      : POLYGON_NOMINAL_CELL_EXTENT;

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
  const uuidRef = useRef<string | null>(selectedDatasetUUID);
  uuidRef.current = selectedDatasetUUID;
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
      if (uuid !== uuidRef.current) return; // result for a tissue we've left

      if (type === 'INIT_DONE') {
        setGeomInfo({ uuid, nCells: payload.nCells, cellSizeWorld: payload.cellSizeWorld });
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
  }, [selectedDatasetUUID]);

  // --- Polygon worker: hand it this dataset's geometry, once ---
  // All vertices for all cells are still downloaded and sent in full; what
  // changes per rebuild is only which of them get turned into GPU buffers.
  // Ownership then moves to the worker: this side releases its reference so the
  // array isn't resident twice (see releasePolygonCoords). Not a transfer list —
  // StrictMode double-invokes this effect, and the second run would post an
  // already-detached buffer, silently yielding zero cells.
  useEffect(() => {
    const worker = polygonWorkerRef.current;
    if (!worker || !selectedDatasetUUID || !polygonOffset || !polygonCoords?.length) return;

    worker.postMessage({
      type: 'INIT',
      uuid: selectedDatasetUUID,
      polygonCoords,
      polygonOffset,
    });
    releasePolygonCoords();
  }, [selectedDatasetUUID, polygonCoords, polygonOffset, releasePolygonCoords]);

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
  const groupsPayload = useMemo<Record<number, number[]> | 'all' | null>(() => {
    if (cellsDataState.annotationType === 'continuous') return 'all';
    const codes = cellsDataState.cellAnnotationsCodes;
    return codes && Object.keys(codes).length > 0 ? codes : null;
  }, [cellsDataState.annotationType, cellsDataState.cellAnnotationsCodes]);

  // --- Build the annotation-grouped geometry ---
  useEffect(() => {
    const worker = polygonWorkerRef.current;
    if (!worker || !selectedDatasetUUID || !geomReady || !cullState) return;

    if (!groupsPayload) {
      setBinaryPolygonData(null);
      groupsSentRef.current = null;
      return;
    }

    if (groupsSentRef.current !== groupsPayload) {
      groupsSentRef.current = groupsPayload;
      worker.postMessage({
        type: 'SET_GROUPS',
        uuid: selectedDatasetUUID,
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
      uuid: selectedDatasetUUID,
      slot: 'groups',
      requestId,
      resolutionLevel: polygonResolutionOptions[cullState.level],
      viewBounds: cullState.bounds,
    });
  }, [groupsPayload, cullState, selectedDatasetUUID, geomReady]);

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
    if (!worker || !selectedDatasetUUID || !geomReady || !cullState) return;

    if (!baseGroupsSentRef.current) {
      baseGroupsSentRef.current = true;
      worker.postMessage({
        type: 'SET_GROUPS',
        uuid: selectedDatasetUUID,
        slot: 'base',
        groups: 'all',
      });
    }

    const requestId = ++requestCounterRef.current;
    latestRequestRef.current.base = requestId;
    worker.postMessage({
      type: 'BUILD',
      uuid: selectedDatasetUUID,
      slot: 'base',
      requestId,
      resolutionLevel: polygonResolutionOptions[cullState.level],
      viewBounds: cullState.bounds,
    });
  }, [expressionActive, cullState, selectedDatasetUUID, geomReady]);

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

  const polygonLayers = useMemo(() => {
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

  // Polygons currently uploaded to the GPU, for the settings readout. Counts only
  // the groups whose layer is actually visible, matching what's on screen.
  const renderedPolygonCount = useMemo(() => {
    const data = expressionActive ? baseBinaryPolygonData : binaryPolygonData;
    if (!data) return 0;
    const perCategory = !expressionActive && cellsDataState.annotationType !== 'continuous';
    let total = 0;
    for (const key in data) {
      if (perCategory && layerVisibility[parseInt(key)] === false) continue;
      total += data[key].length;
    }
    return total;
  }, [
    expressionActive,
    baseBinaryPolygonData,
    binaryPolygonData,
    cellsDataState.annotationType,
    layerVisibility,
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

  // ---- Cells sidebar panel (annotation dropdown, legend, proportion bars) ----
  const renderControls = () => (
    <Box sx={{ p: 1, flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <Box sx={{ mb: 2, flexShrink: 0 }}>
        <Autocomplete<CellAnnotationOptionType, false, false, false>
          options={cellAnnotationDropdownOptions}
          loading={isLoadingAnnotations}
          value={cellsDataState.cellAnnotationsSelection}
          onChange={(_event: React.SyntheticEvent, newValue: CellAnnotationOptionType | null) => {
            // A user annotation change is the "most recent" coloring action — exit
            // the counts/expression overlay so the annotation is what's plotted.
            onCellAnnotationSelected?.();
            if (!newValue) {
              setCellsDataState((prev) => ({
                ...prev,
                cellAnnotationsSelection: null,
                cellAnnotationsCodes: {},
                cellAnnotationsCats: [],
                annotationType: 'categorical',
                continuousValues: null,
                continuousRange: null,
              }));
              setBinaryPolygonData(null);
              setIsLoadingPolygonAnnotations(false);
              return;
            }
            handleCellAnnotationsChange(_event, newValue.value);
          }}
          renderInput={(params) => {
            // Safely extract MUI's internal Autocomplete bindings, bypassing the strict TS deprecation
            const inputBindings = (params as any).slotProps?.input ?? (params as any).InputProps;

            return (
              <TextField
                {...params}
                label="Cell annotations"
                variant="outlined"
                placeholder="Select annotations"
                slotProps={{
                  // Ensure we spread any top-level slotProps Autocomplete might be passing
                  ...(params as any).slotProps,
                  input: {
                    ...inputBindings,
                    endAdornment: (
                      <React.Fragment>
                        {isLoadingAnnotations ? (
                          <CircularProgress color="inherit" size={20} />
                        ) : null}
                        {inputBindings?.endAdornment}
                      </React.Fragment>
                    ),
                  },
                }}
              />
            );
          }}
          fullWidth
          size="small"
          isOptionEqualToValue={(option, value) => option.value === value.value}
        />
        {/* The geometry download is the outer wait: while it runs, an annotation
            can already be picked and will draw the moment the vertices land. */}
        {cellsGeometryLoading ? (
          <Box sx={{ mt: 1, mb: 1 }}>
            <CustomLoadingCircle size={24} text={'Loading cell polygons...'} />
          </Box>
        ) : (
          isLoadingPolygonAnnotations && (
            <Box sx={{ mt: 1, mb: 1 }}>
              <CustomLoadingCircle size={24} text={'Loading cells...'} />
            </Box>
          )
        )}
      </Box>

      {!cellsDataState.cellAnnotationsSelection &&
        !isLoadingPolygonAnnotations &&
        !cellsGeometryLoading && (
          <Box
            sx={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              py: 4,
              opacity: 0.6,
            }}
          >
            <Icon icon="material-symbols-light:scatter-plot-outline" width={40} height={40} />
            <Typography variant="body2" sx={{ mt: 1 }}>
              Select cell annotations to begin
            </Typography>
          </Box>
        )}

      {cellsDataState.annotationType === 'continuous' && cellsDataState.continuousRange && (
        <Box sx={{ mb: 2, flexShrink: 0 }}>
          {cellsDataState.cellAnnotationsSelection?.label && (
            <Typography variant="body2" sx={{ mb: 1 }}>
              {cellsDataState.cellAnnotationsSelection.label}
            </Typography>
          )}
          {/* distribution of values, viridis-colored to match the scale bar */}
          {cellsDataState.continuousValues && (
            <ValueHistogram
              values={cellsDataState.continuousValues}
              range={cellsDataState.continuousRange}
              stops={continuousScale}
            />
          )}
          <ContinuousColorBar range={cellsDataState.continuousRange} stops={continuousScale} />
        </Box>
      )}

      {cellsDataState.annotationType !== 'continuous' &&
        cellsDataState.cellAnnotationsCats.length > 0 && (
          <Box sx={{ mb: 2, flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
            <Box
              sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 1,
                mb: 2,
                flexShrink: 0,
                flexWrap: 'wrap',
              }}
            >
              <Button
                variant="outlined"
                size="small"
                sx={{ cursor: 'pointer' }}
                onClick={handleToggleAllCellLayers}
                startIcon={
                  <Icon
                    icon={
                      Object.values(layerVisibility).every((v) => v)
                        ? 'material-symbols-light:visibility-off-outline'
                        : 'material-symbols-light:visibility-outline'
                    }
                    width={20}
                    height={20}
                  />
                }
              >
                {Object.values(layerVisibility).every((v) => v) ? 'Hide all' : 'Show all'}
              </Button>
              {hasCellGroups && (
                <Button
                  variant="outlined"
                  size="small"
                  sx={{ cursor: 'pointer' }}
                  onClick={handleToggleAllCellGroups}
                  startIcon={
                    <Icon
                      icon={
                        allCellGroupsCollapsed
                          ? 'material-symbols-light:unfold-more'
                          : 'material-symbols-light:unfold-less'
                      }
                      width={20}
                      height={20}
                    />
                  }
                >
                  {allCellGroupsCollapsed ? 'Expand all' : 'Collapse all'}
                </Button>
              )}
            </Box>

            {/* total cell count*/}
            <Box sx={{ display: 'flex', alignItems: 'center', mt: 1, mb: 1, flexShrink: 0 }}>
              <Typography variant="body2" sx={{ fontWeight: 'bold' }}>
                Total cell polygons:{' '}
                {sumCellCountsOfVisibleGroups(
                  cellsDataState.cellAnnotationsCodes,
                  layerVisibility,
                ).toLocaleString()}
              </Typography>
            </Box>

            <Box
              sx={{
                flex: 1,
                minHeight: 0,
                overflowY: 'auto',
                paddingRight: '8px',
              }}
            >
              {(() => {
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

                // total across all cell types, for per-row proportion bars
                const totalCells = cellsDataState.cellAnnotationsCats.reduce(
                  (sum: number, _cat: string, i: number) =>
                    sum + (cellsDataState.cellAnnotationsCodes[i]?.length || 0),
                  0,
                );

                const renderLegendItem = (celltype: string, idx: number) => {
                  const color = cellColorOverrides[celltype] ||
                    cellAnnotationsColorMap[celltype] || [128, 128, 128];
                  const positions = cellsDataState.cellAnnotationsCodes[idx];
                  const count = positions ? positions.length : 0;
                  const isVisible = layerVisibility[idx] !== false;
                  const pct = totalCells > 0 ? (count / totalCells) * 100 : 0;
                  const [r, g, b] = color;

                  return (
                    <Box
                      key={celltype}
                      title={`${celltype} (${count.toLocaleString()} | ${pct.toFixed(1)}%)`}
                      sx={{
                        height: 22,
                        mb: 0.25,
                        display: 'flex',
                        alignItems: 'center',
                      }}
                    >
                      {/* controls — kept to the left of the bar */}
                      <Checkbox
                        checked={isVisible}
                        onChange={(e) => handleCellLayerVisibilityChange(idx, e.target.checked)}
                        size="small"
                        sx={{ p: 0.25, mr: 0.25, flexShrink: 0 }}
                      />
                      <ColorSwatchPicker
                        color={color}
                        disabled={!isVisible}
                        iconOnly
                        onColorChange={(newRgb) => {
                          setCellColorOverrides((prev) => ({
                            ...prev,
                            [celltype]: newRgb,
                          }));
                        }}
                      />

                      {/* proportion bar — fills the remaining width to the right */}
                      <Box
                        sx={{
                          position: 'relative',
                          flexGrow: 1,
                          height: '100%',
                          ml: 0.5,
                          borderRadius: 1,
                          overflow: 'hidden',
                          display: 'flex',
                          alignItems: 'center',
                        }}
                      >
                        {/* full-width transparent grey track */}
                        <Box
                          sx={{
                            position: 'absolute',
                            inset: 0,
                            backgroundColor: 'rgba(128,128,128,0.15)',
                          }}
                        />
                        {/* proportion bar growing from the left */}
                        <Box
                          sx={{
                            position: 'absolute',
                            left: 0,
                            top: 0,
                            bottom: 0,
                            width: `${pct}%`,
                            border: `2px solid rgba(${r}, ${g}, ${b}, ${isVisible ? 0.6 : 0.2})`,
                            backgroundColor: `rgba(${r}, ${g}, ${b}, ${isVisible ? 0.6 : 0.2})`,
                          }}
                        />

                        {/* right-justified label overlaid on the bar */}
                        <Typography
                          variant="body2"
                          sx={{
                            position: 'relative',
                            width: '100%',
                            opacity: isVisible ? 1 : 0.5,
                            textAlign: 'right',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            px: 0.75,
                            fontSize: '0.75rem',
                            lineHeight: 1.2,
                          }}
                        >
                          <Box component="span" sx={{ fontWeight: 'bold' }}>
                            {celltype}
                          </Box>{' '}
                          <Box component="span" sx={{ fontSize: '0.9em' }}>
                            ({count.toLocaleString()}) ({pct.toFixed(1)}%)
                          </Box>
                        </Typography>
                      </Box>
                    </Box>
                  );
                };

                const countForIdx = (i: number) =>
                  cellsDataState.cellAnnotationsCodes[i]?.length || 0;

                if (!shouldGroup) {
                  return cellsDataState.cellAnnotationsCats
                    .map((celltype: string, idx: number) => ({ celltype, idx }))
                    .sort((a, b) => countForIdx(b.idx) - countForIdx(a.idx))
                    .map(({ celltype, idx }) => renderLegendItem(celltype, idx));
                }

                const groupedItems: Record<string, { celltype: string; idx: number }[]> = {};

                // Level names vary per dataset (e.g. label_L2/label_L3 or
                // label_coarse/label_medium/label_fine), so match catName against
                // any child-level array under each top-level parent.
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

                cellsDataState.cellAnnotationsCats.forEach((celltype: string, idx: number) => {
                  const parent = getParentL1(celltype);
                  if (!groupedItems[parent]) {
                    groupedItems[parent] = [];
                  }
                  groupedItems[parent].push({ celltype, idx });
                });

                return Object.keys(groupedItems)
                  .sort((a, b) => {
                    const aIdx = l1Keys.indexOf(a);
                    const bIdx = l1Keys.indexOf(b);
                    if (aIdx !== -1 && bIdx !== -1) return aIdx - bIdx;
                    if (aIdx !== -1) return -1;
                    if (bIdx !== -1) return 1;
                    return a.localeCompare(b);
                  })
                  .map((parentKey) => (
                    <Box key={parentKey} sx={{ mb: 1.5 }}>
                      <Box
                        role="button"
                        tabIndex={0}
                        aria-expanded={!collapsedCellGroups[parentKey]}
                        aria-label={`${collapsedCellGroups[parentKey] ? 'Expand' : 'Collapse'} ${parentKey}`}
                        onClick={() =>
                          setCollapsedCellGroups((prev) => ({
                            ...prev,
                            [parentKey]: !prev[parentKey],
                          }))
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setCollapsedCellGroups((prev) => ({
                              ...prev,
                              [parentKey]: !prev[parentKey],
                            }));
                          }
                        }}
                        sx={{ display: 'flex', alignItems: 'center', cursor: 'pointer', mt: 1 }}
                      >
                        {/* Decorative chevron — the row above is the real toggle control. */}
                        <IconButton size="small" tabIndex={-1} aria-hidden sx={{ p: 0, mr: 0.5 }}>
                          <Icon
                            icon={
                              collapsedCellGroups[parentKey]
                                ? 'material-symbols-light:chevron-right'
                                : 'material-symbols-light:keyboard-arrow-down'
                            }
                            width={20}
                            height={20}
                          />
                        </IconButton>
                        <Typography variant="subtitle2" sx={{ fontWeight: 'bold' }}>
                          {parentKey}{' '}
                          <Box component="span" sx={{ fontWeight: 'normal', opacity: 0.7 }}>
                            ({groupedItems[parentKey].length})
                          </Box>
                        </Typography>
                      </Box>
                      <Box sx={{ borderBottom: 1, borderColor: 'divider', mb: 1 }} />

                      {!collapsedCellGroups[parentKey] &&
                        groupedItems[parentKey]
                          .slice()
                          .sort((a, b) => countForIdx(b.idx) - countForIdx(a.idx))
                          .map(({ celltype, idx }) => renderLegendItem(celltype, idx))}
                    </Box>
                  ));
              })()}
            </Box>
          </Box>
        )}
    </Box>
  );

  // ---- Cells settings panel (opacity, solid/outline, resolution) ----
  const renderSettings = () => (
    <Box sx={{ p: 1 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', mt: 2 }}>
        <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>Opacity</Typography>
        <Slider
          value={polygonOpacity}
          onChange={handleOpacityChange}
          aria-label="Polygon opacity"
          valueLabelDisplay="auto"
          step={0.01}
          min={0}
          max={1}
          sx={{ flexGrow: 1 }}
        />
      </Box>

      <ViewCellPolygonsAsToggle
        cellsMenuAlignment={cellsMenuAlignment}
        setCellsMenuAlignment={setCellsMenuAlignment}
        handleCellsMenuTypeChange={handleCellsMenuTypeChange}
      />

      {cellsMenuAlignment === 'outline' && (
        <Box sx={{ display: 'flex', alignItems: 'center', mt: 2 }}>
          <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>Line width</Typography>
          <Slider
            value={polygonLineWidth}
            onChange={(_, value) => setPolygonLineWidth(value as number)}
            aria-label="Outline line width"
            valueLabelDisplay="auto"
            step={0.5}
            min={0.5}
            max={10}
            sx={{ flexGrow: 1 }}
          />
        </Box>
      )}

      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mt: 2 }}>
        <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>Resolution</Typography>
        <ToggleButtonGroup
          color="primary"
          value={polygonResolutionMode as PolygonResolutionModeType}
          exclusive
          onChange={handlePolygonResolutionChange}
          size="small"
        >
          <ToggleButton value="auto">Auto</ToggleButton>
          <ToggleButton value="low">Low</ToggleButton>
          <ToggleButton value="medium">Medium</ToggleButton>
          <ToggleButton value="high">High</ToggleButton>
        </ToggleButtonGroup>
      </Box>

      <Typography variant="caption" sx={{ display: 'block', mt: 1, opacity: 0.7 }}>
        {polygonResolutionMode === 'auto'
          ? `Vertex detail follows the zoom level — currently ${cullState?.level ?? '…'}. ` +
            (cullState?.bounds
              ? `Only cells in view are drawn (${renderedPolygonCount.toLocaleString()} of ${nCells.toLocaleString()}).`
              : `All ${nCells.toLocaleString()} cells are drawn.`) +
            (flattenOutlineToFill && cellsMenuAlignment === 'outline'
              ? ' Outlines are drawn filled at this zoom, where a cell is only a few pixels wide.'
              : '')
          : `Pinned: all ${nCells.toLocaleString()} cells are drawn at this detail, unchanged by zoom.`}
      </Typography>

      {polygonResolutionMode === 'high' && nCells > 500_000 && (
        <Alert severity="warning" sx={{ mt: 2 }}>
          High resolution pinned over 500,000 cells renders every vertex at once and will incur
          significant performance costs. Auto keeps the same detail when zoomed in while drawing
          only the cells in view.
        </Alert>
      )}
    </Box>
  );

  return {
    layers: polygonLayers,
    renderControls,
    renderSettings,
    // Background progress, NOT a gate: the tissue page renders without waiting on
    // it. Drives the on-canvas indicator so cells appearing late is legible.
    cellsGeometryLoading,
    polygonFetching,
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
