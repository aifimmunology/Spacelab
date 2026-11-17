import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { ScatterplotLayer, SolidPolygonLayer } from '@deck.gl/layers';

import type { DataSource, TranscriptsDropdownSelectionType } from '../config/types';

import { TRANSCRIPT_COLORS } from '../config/constants';

import {
  allenTranscriptsSource,
  useTranscriptsData,
  useCellExpressionData,
  loadCellScores,
} from './dataLoaders';
import {
  useSpatialDataCellExpression,
  useSpatialDataSidecars,
  useSpatialDataTranscriptNames,
  useSpatialDataTranscriptsData,
} from './spatialDataLoaders';
import {
  makeBlendedHeatmapPolygons,
  generateBlendedHeatmapColors,
  getTranscriptCounts,
} from './BlendedHeatmap';
import { affineModelMatrix, useHlodTranscripts } from './hlodTranscripts';
import { revealProps } from './revealLayers';
import { FADE_IN } from './fadeInPoints';
import { THIN } from './thinPoints';
import {
  type GeneSort,
  TranscriptsLayerMenu,
  TranscriptsLayerSettings,
  TranscriptsLegend,
} from '../ui/TranscriptsLayerMenu';
import { parseTranscriptsSlice, type ShareSlice } from '../utils/shareState';
import { useStoredState } from '../utils/useStoredState';
import {
  type CustomGeneGroup,
  type GeneGroup,
  MAX_CUSTOM_GROUPS,
  cleanGroupName,
  customGroupsFromShare,
  customGroupsToShare,
  customToGeneGroups,
  newGroupId,
  parseGeneGroups,
  resolveGeneGroups,
} from '../utils/geneGroups';

const NO_GROUPS: GeneGroup[] = [];
const NO_CUSTOM_GROUPS: CustomGeneGroup[] = [];

// The cells layer, as Expression and Scores (which color it) need it in this menu.
export interface CellsLink {
  visible: boolean;
  show: () => void;
  // The cells layer's own settings panel: one set of polygon opacity/outline state.
  renderSettings: () => React.ReactNode;
}

// Hilbert-path point radius in world units (image pixels), so points grow as the
// view zooms in, clamped to [floor, MAX] screen pixels; all of it scales with the
// point-size slider. The clamp is applied on the GPU; zooming only changes
// uniforms (via the floor below), never attributes.
const HLOD_POINT_RADIUS = 5; // ~1 µm in Xenium image pixels; the other paths use 5 too
const HLOD_POINT_MAX_PX = 3;
// The floor is HLOD_POINT_MIN_PX at the zoom that fits the whole store on screen
// (and further out) and grows geometrically to MAX over the next RAMP zoom
// levels. The world radius alone stays sub-pixel until a few levels past the
// fit, which left points too small at intermediate zooms. Keyed to the fit zoom
// rather than a fixed zoom so it behaves the same whatever the image's pixel size.
const HLOD_POINT_MIN_PX = 0.45;
const HLOD_POINT_FLOOR_RAMP = 5;

const LEGACY_POINT_MIN_PX = 1;

// deck.gl treats a new `data` object as new data and re-uploads its buffers, so
// each level's positions array maps to one data object for as long as it lives.
type HlodLayerData = {
  length: number;
  attributes: {
    getPosition: { value: Float32Array; size: number };
    getFadeBirth?: { value: Float32Array; size: number };
  };
};
const hlodDataCache = new WeakMap<Float32Array, HlodLayerData>();
// Same for the per-gene paths, whose accessors read positions by index.
const legacyDataCache = new WeakMap<ArrayLike<number>, { length: number }>();
const legacyLayerData = (positions: ArrayLike<number>, length: number) => {
  let d = legacyDataCache.get(positions);
  if (!d || d.length !== length) {
    d = { length };
    legacyDataCache.set(positions, d);
  }
  return d;
};
const hlodLayerData = (positions: Float32Array, births: Float32Array | null): HlodLayerData => {
  let data = hlodDataCache.get(positions);
  if (!data) {
    data = {
      length: positions.length / 2,
      attributes: {
        getPosition: { value: positions, size: 2 },
        // Built alongside the positions, so one cache entry covers both.
        ...(births ? { getFadeBirth: { value: births, size: 1 } } : {}),
      },
    };
    hlodDataCache.set(positions, data);
  }
  return data;
};

// --- CUSTOM HOOK: Persists state automatically by dataset UUID ---
function usePerDatasetState<T>(uuid: string | null, initialValue: T) {
  const [stateMap, setStateMap] = useState<Record<string, T>>({});
  const initRef = useRef(initialValue); // Cache initial value to prevent reference loops

  // Get current value from map, or fallback to the initial value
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

// --- Helper: Persistent Colors ---
const usePersistentTranscriptColors = (
  selection: TranscriptsDropdownSelectionType,
  palette: number[][],
) => {
  const colorMapRef = useRef<Record<string, number[]>>({});
  const nextColorIndexRef = useRef(0);

  return useMemo(() => {
    const newMap = { ...colorMapRef.current };
    selection.forEach((item) => {
      if (!newMap[item.label]) {
        newMap[item.label] = palette[nextColorIndexRef.current % palette.length];
        nextColorIndexRef.current += 1;
      }
    });
    colorMapRef.current = newMap;
    return newMap;
  }, [selection, palette]);
};

// --- Helper: Check Availability & Get Names ---
// `transcriptsUrl`: the allen transcripts/ group or a SpatialData points.zarr.
const useTranscriptAvailability = (
  selectedDatasetUUID: string | null,
  transcriptsUrl: string | null,
) => {
  const [names, setNames] = useState<string[]>([]);
  const [isAvailable, setIsAvailable] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // If no dataset is selected yet, reset and abort
    if (!selectedDatasetUUID || !transcriptsUrl) {
      setIsAvailable(false);
      setNames([]);
      return;
    }

    let isMounted = true;
    setLoading(true);

    const checkAvailability = async () => {
      try {
        const response = await fetch(`${transcriptsUrl}/positions/.zattrs`);

        if (response.status === 404) {
          if (isMounted) {
            setIsAvailable(false);
            setLoading(false);
          }
          return;
        }

        if (!response.ok) throw new Error('Network response was not ok');

        const attrs = await response.json();
        const geneNames = attrs.gene_names || [];

        if (isMounted) {
          setNames(geneNames);
          setIsAvailable(true);
        }
      } catch (err) {
        if (isMounted) {
          console.warn('Transcripts data not reachable:', err);
          setIsAvailable(false);
          setError('Failed to load transcripts');
        }
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    checkAvailability();

    return () => {
      isMounted = false;
    };
  }, [selectedDatasetUUID, transcriptsUrl]);

  return { names, isAvailable, loading, error, selectedDatasetUUID };
};

// main hook for the transcripts layer
export const useTranscriptsLayer = (
  visible: boolean,
  selectedDatasetUUID: string | null,
  sharedValue: unknown,
  rootUrl: string,
  dataSource: DataSource,
  viewDetail?: unknown,
) => {
  // Points come from a SpatialData store's prepped points.zarr Hilbert LOD
  // store (streamed by viewport, see hlodTranscripts), a per-gene zarr group —
  // the allen transcripts/, or a points.zarr from an older prep run — or, for an
  // unprepped SpatialData store, from its points parquet. Every family of hooks
  // is always called (hook order); those not in use get no uuid and stay idle.
  // Cell expression is separate: it follows the format (cells/X vs the table's X).
  const isSpatialData = dataSource.type === 'spatialData';
  const allenUUID = isSpatialData ? null : selectedDatasetUUID;
  const spatialDataUUID = isSpatialData ? selectedDatasetUUID : null;

  const sidecars = useSpatialDataSidecars(rootUrl, spatialDataUUID, dataSource.elements);
  const allenTranscripts = useMemo(
    () => (allenUUID ? allenTranscriptsSource(rootUrl, allenUUID) : null),
    [rootUrl, allenUUID],
  );
  const transcriptsZarr = isSpatialData ? sidecars.transcripts : allenTranscripts;
  const hlodSource = isSpatialData ? sidecars.hlod : null;
  const usesHlod = !!hlodSource;
  const usesPointsParquet =
    isSpatialData && sidecars.resolved && !sidecars.transcripts && !usesHlod;
  const zarrUUID = transcriptsZarr ? selectedDatasetUUID : null;
  const parquetUUID = usesPointsParquet ? selectedDatasetUUID : null;

  const zarrAvailability = useTranscriptAvailability(zarrUUID, transcriptsZarr?.url ?? null);
  const parquetAvailability = useSpatialDataTranscriptNames(
    parquetUUID,
    rootUrl,
    dataSource.elements,
  );

  // The manifest's optional "geneGroups" (see utils/geneGroups.ts), shown as toggleable groups.
  // Tagged with its tissue so a slow fetch or a tissue switch never applies the wrong groups.
  const [geneGroupsState, setGeneGroups] = useState<{ uuid: string; groups: GeneGroup[] } | null>(
    null,
  );
  const manifestGroups = useMemo(
    () => (geneGroupsState?.uuid === selectedDatasetUUID ? geneGroupsState.groups : NO_GROUPS),
    [geneGroupsState, selectedDatasetUUID],
  );
  // The user's own groups, per tissue like the other settings. Shared links, saved
  // views and presets carry them (transcripts slice `groups`); nothing else stores them.
  const [customGroups, setCustomGroups] = usePerDatasetState<CustomGeneGroup[]>(
    selectedDatasetUUID,
    NO_CUSTOM_GROUPS,
  );
  // What the menus list: the manifest's groups, then the user's. Rebuilt only when a
  // group is added, edited or removed (not on pan/zoom), so folded sections stay memoized.
  const geneGroups = useMemo(
    () =>
      customGroups.length === 0
        ? manifestGroups
        : [...manifestGroups, ...customToGeneGroups(customGroups)],
    [manifestGroups, customGroups],
  );
  // Read by the save below, which stays stable for the memoized menu and still needs to
  // know whether the cap is hit before it hands out an id.
  const customGroupsRef = useRef(customGroups);
  customGroupsRef.current = customGroups;
  // Saves a group under `id`, or as a new one when `id` is null; returns the saved group's
  // id, or null when nothing was saved (bad input, or the group cap is reached).
  const saveCustomGroup = useCallback(
    (id: string | null, name: string, genes: string[]): string | null => {
      const clean = cleanGroupName(name);
      if (!clean || genes.length === 0) return null;
      if (id === null && customGroupsRef.current.length >= MAX_CUSTOM_GROUPS) return null;
      const savedId = id ?? newGroupId();
      setCustomGroups((prev) =>
        id === null
          ? // Checked again on the latest list, in case two saves land together.
            prev.length >= MAX_CUSTOM_GROUPS
            ? prev
            : [...prev, { id: savedId, name: clean, genes }]
          : prev.map((g) => (g.id === id ? { ...g, name: clean, genes } : g)),
      );
      return savedId;
    },
    [setCustomGroups],
  );
  const deleteCustomGroup = useCallback(
    (id: string) => setCustomGroups((prev) => prev.filter((g) => g.id !== id)),
    [setCustomGroups],
  );
  useEffect(() => {
    if (!selectedDatasetUUID) return;
    let cancelled = false;
    fetch(`${rootUrl}/tissue-set-manifest.json`)
      .then((res) => res.json())
      .then((data) => {
        if (cancelled) return;
        const groups = parseGeneGroups(data?.[selectedDatasetUUID]?.geneGroups);
        setGeneGroups({ uuid: selectedDatasetUUID, groups });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [selectedDatasetUUID, rootUrl]);

  // --- CHANGED: Apply the per-dataset state hook ---
  const [selection, setSelection] = usePerDatasetState<TranscriptsDropdownSelectionType>(
    selectedDatasetUUID,
    [],
  );
  // Genes in no gene group that were turned off, kept so the menu's "Other genes"
  // group can turn them back on, like a manifest group's genes.
  // Which gene groups the menu has folded. Kept here, not in the menu, so it
  // survives switching to another layer's menu (which unmounts this one).
  const [geneGroupOpen, setGeneGroupOpen] = usePerDatasetState<Record<string, boolean>>(
    selectedDatasetUUID,
    {},
  );
  const [otherGenesOff, setOtherGenesOff] = usePerDatasetState<TranscriptsDropdownSelectionType>(
    selectedDatasetUUID,
    [],
  );
  const [pointSize, setPointSize] = usePerDatasetState<number>(selectedDatasetUUID, 0.5);
  const [pointOpacity, setPointOpacity] = usePerDatasetState<number>(selectedDatasetUUID, 0.75);
  const [maxPoints, setMaxPoints] = usePerDatasetState<number>(selectedDatasetUUID, 100000);
  // Streamed (hlod) points only: share the budget by each gene's abundance in
  // view instead of evenly. Off by default, so a rare gene keeps its density.
  // A user preference: one value for every tissue, kept across sessions.
  const [proportionalDensity, setProportionalDensity] = useStoredState(
    'spacelab:transcripts:proportionalDensity',
    false,
  );
  // Order of the genes dropdown, a user preference like the one above. Abundance
  // needs per-gene totals, which only the streamed store has for free.
  const [geneSort, setGeneSort] = useStoredState<GeneSort>(
    'spacelab:transcripts:geneSort',
    'alphabetical',
  );
  const [viewType, setViewType] = usePerDatasetState<string>(selectedDatasetUUID, 'points');
  const [heatmapOpacity, setHeatmapOpacity] = usePerDatasetState<number>(selectedDatasetUUID, 0.8);
  const [heatmapGridSize, setHeatmapGridSize] = usePerDatasetState<number>(selectedDatasetUUID, 30);
  const [qScoreThreshold, setQScoreThreshold] = usePerDatasetState<number>(selectedDatasetUUID, 30);
  const [menuAlignment, setMenuAlignment] = usePerDatasetState<string>(
    selectedDatasetUUID,
    'points',
  );
  const [focusedTranscript, setFocusedTranscript] = usePerDatasetState<string | null>(
    selectedDatasetUUID,
    null,
  );
  // Points view: the one transcript left showing (the rest are hidden); null shows all.
  const [isolatedTranscript, setIsolatedTranscript] = usePerDatasetState<string | null>(
    selectedDatasetUUID,
    null,
  );

  const [transcriptColorOverrides, setTranscriptColorOverrides] = usePerDatasetState<
    Record<string, [number, number, number]>
  >(selectedDatasetUUID, {});

  // --- "VIEW AS SCORES" state: weighted-average expression across selected genes ---
  // geneWeights is per-dataset; a selected gene with no entry uses weight 1.0.
  // The score itself is computed only on the "Calculate" click (or once on share
  // restore), so it lives in component state, not derived from selection/weights.
  const [geneWeights, setGeneWeights] = usePerDatasetState<Record<string, number>>(
    selectedDatasetUUID,
    {},
  );
  // When true, each gene's expression is standardized (z-scored across cells)
  // before the weighted average, so genes on different scales contribute equally.
  const [useZScore, setUseZScore] = usePerDatasetState<boolean>(selectedDatasetUUID, false);
  const [scoreValues, setScoreValues] = useState<Float32Array | null>(null);
  const [scoreRange, setScoreRange] = useState<[number, number] | null>(null);
  const [scoreCalculating, setScoreCalculating] = useState(false);
  const [scoreMissing, setScoreMissing] = useState<string[]>([]);
  // Free-text buffer for the paste-weights input; applied only on Confirm.
  const [pasteWeightsText, setPasteWeightsText] = useState('');
  // Whether the bulk paste-weights input is revealed (kept collapsed by default
  // to reduce clutter — most users just tweak the per-gene fields).
  const [showBulkWeights, setShowBulkWeights] = useState(false);
  // Per-gene raw text drafts for the inline weight fields, so a field can be
  // emptied/retyped freely; only valid numbers commit to geneWeights, and the
  // draft is dropped on blur (falling back to the committed/default value).
  const [weightDrafts, setWeightDrafts] = useState<Record<string, string>>({});

  // Genes from a pasted list that didn't match the panel — surfaced as an alert
  // below the gene picker that persists until the user dismisses it (or the next
  // paste replaces it). Not per-dataset, so clear it when the tissue changes.
  const [pasteNotFound, setPasteNotFound] = useState<string[]>([]);
  useEffect(() => {
    setPasteNotFound([]);
  }, [selectedDatasetUUID]);

  // Dismissible mode-specific notices. Keyed by a short id; reset whenever the
  // view type changes so a re-entered mode shows its notice again.
  const [dismissedAlerts, setDismissedAlerts] = useState<Record<string, boolean>>({});
  const dismissAlert = useCallback((key: string) => {
    setDismissedAlerts((prev) => ({ ...prev, [key]: true }));
  }, []);
  useEffect(() => {
    setDismissedAlerts({});
  }, [viewType]);

  // Whether the mode-specific help notice (paired / counts / scores) is revealed.
  // Hidden by default behind the info button next to the view-mode toggle, and
  // collapsed again whenever the view type changes.
  const [showModeHelp, setShowModeHelp] = useState(false);
  useEffect(() => {
    setShowModeHelp(false);
  }, [viewType]);

  const zarrTranscripts = useTranscriptsData(
    transcriptsZarr,
    selection,
    qScoreThreshold,
    maxPoints,
    zarrUUID,
  );
  const parquetTranscripts = useSpatialDataTranscriptsData(
    rootUrl,
    selection,
    qScoreThreshold,
    maxPoints,
    parquetUUID,
    dataSource.elements,
  );
  const hlodTranscripts = useHlodTranscripts(
    hlodSource,
    usesHlod ? selectedDatasetUUID : null,
    selection,
    maxPoints,
    viewDetail,
    proportionalDensity,
  );
  const {
    names: transcriptNames,
    isAvailable,
    loading: namesLoading,
  } = usesHlod ? hlodTranscripts : usesPointsParquet ? parquetAvailability : zarrAvailability;
  const geneTotals = usesHlod ? hlodTranscripts.geneTotals : null;
  const { transcriptsData, loading: dataLoading } = usesHlod
    ? { transcriptsData: hlodTranscripts.transcriptsData, loading: false }
    : usesPointsParquet
      ? parquetTranscripts
      : zarrTranscripts;

  // Paired Mode State
  const [pairedTranscripts, setPairedTranscripts] = usePerDatasetState<string[]>(
    selectedDatasetUUID,
    [],
  );
  const [blendedHeatmapUpperBound, setBlendedHeatmapUpperBound] = usePerDatasetState<number>(
    selectedDatasetUUID,
    100,
  );

  // Combined state to hold both polygons and counts (Cached specifically per dataset!)
  const [pairedData, setPairedData] = usePerDatasetState<
    Record<string, { polygons: Uint32Array; counts: Uint8Array }>
  >(selectedDatasetUUID, {});
  const [fetchingData, setFetchingData] = usePerDatasetState<Record<string, boolean>>(
    selectedDatasetUUID,
    {},
  );

  const [blendedHeatmapColors, setBlendedHeatmapColors] = useState<Uint8Array>(new Uint8Array());

  // generate the blended paired-view colors
  useEffect(() => {
    setBlendedHeatmapColors(generateBlendedHeatmapColors(25, 25));
  }, []);

  // Update focusedTranscript when selection changes
  useEffect(() => {
    if (
      selection.length > 0 &&
      (!focusedTranscript || !selection.find((s) => s.label === focusedTranscript))
    ) {
      setFocusedTranscript(selection[0].label);
    }
  }, [selection, focusedTranscript, setFocusedTranscript]);

  // A deselected transcript can't stay isolated.
  useEffect(() => {
    if (isolatedTranscript && !selection.some((s) => s.label === isolatedTranscript)) {
      setIsolatedTranscript(null);
    }
  }, [selection, isolatedTranscript, setIsolatedTranscript]);

  // Keep pairedTranscripts in sync with selection, and clean up cached data
  useEffect(() => {
    const currentSelectionNames = new Set(selection.map((s) => s.label));

    setPairedTranscripts((prev) => {
      const validPaired = prev.filter((name) => currentSelectionNames.has(name));
      if (validPaired.length !== prev.length) return validPaired;
      return prev;
    });

    // Cleanup unselected paired data to save memory
    setPairedData((prev) => {
      const next = { ...prev };
      let changed = false;
      Object.keys(next).forEach((k) => {
        if (!currentSelectionNames.has(k)) {
          delete next[k];
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  }, [selection, setPairedTranscripts, setPairedData]);

  // clear paired-view cache
  // When grid size or upper bound changes, clear the paired data cache
  // so the background fetch effect is forced to re-run and recalculate.
  useEffect(() => {
    setPairedData({});
    setFetchingData({});
  }, [heatmapGridSize, blendedHeatmapUpperBound, setPairedData, setFetchingData]);

  // --- BACKGROUND FETCH EFFECT FOR POLYGONS & COUNTS ---
  useEffect(() => {
    if (viewType !== 'paired' || !selectedDatasetUUID) return;

    pairedTranscripts.forEach((geneName) => {
      if (!pairedData[geneName] && !fetchingData[geneName]) {
        setFetchingData((prev) => ({ ...prev, [geneName]: true }));

        // A zarr group carries a precomputed density CSR (polygon math and
        // counts fetched at the same time); parquet points are binned instead.
        const load = usesHlod
          ? hlodTranscripts.loadPairedDensity(
              geneName,
              heatmapGridSize,
              blendedHeatmapUpperBound,
              24,
            )
          : !transcriptsZarr
            ? parquetTranscripts.loadPairedDensity(
                geneName,
                heatmapGridSize,
                blendedHeatmapUpperBound,
                24,
              )
            : Promise.all([
                makeBlendedHeatmapPolygons(
                  transcriptsZarr.url,
                  geneName,
                  heatmapGridSize,
                  transcriptsZarr.toWorld,
                ),
                getTranscriptCounts(
                  transcriptsZarr.url,
                  geneName,
                  blendedHeatmapUpperBound,
                  24,
                  heatmapGridSize,
                ),
              ]).then(([polygons, counts]) => ({ polygons, counts }));
        load
          .then(({ polygons, counts }) => {
            setPairedData((prev) => ({ ...prev, [geneName]: { polygons, counts } }));
          })
          .catch((err) => {
            console.error(`Failed to load CSR data for ${geneName}:`, err);
          })
          .finally(() => {
            setFetchingData((prev) => ({ ...prev, [geneName]: false }));
          });
      }
    });
  }, [
    viewType,
    pairedTranscripts,
    pairedData,
    fetchingData,
    heatmapGridSize,
    blendedHeatmapUpperBound,
    selectedDatasetUUID,
    setFetchingData,
    setPairedData,
    transcriptsZarr,
    parquetTranscripts.loadPairedDensity,
    usesHlod,
    hlodTranscripts.loadPairedDensity,
  ]);

  // --- Shared-view restore (see utils/shareState.ts contract) ---
  // Once the gene names have loaded for THIS dataset, restore the shared gene
  // selection + view type (+ the 2 paired genes when paired), exactly once.
  // selection is set first so the prune effect above keeps the pair, and the
  // paired-data fetch effect above then runs. Genes no longer in the panel are
  // dropped. Guard flips synchronously so StrictMode's double-effect can't re-fire.
  const [shareDropped, setShareDropped] = useState<string[]>([]);
  const parsedTranscriptsShare = useMemo(() => parseTranscriptsSlice(sharedValue), [sharedValue]);
  const transcriptsRestoredRef = useRef(false);
  // One-shot flag: set during share-restore in scores mode, consumed by the
  // auto-Calculate effect once selection + weights have applied.
  const scoreRestorePendingRef = useRef(false);
  useEffect(() => {
    if (!parsedTranscriptsShare || transcriptsRestoredRef.current || !selectedDatasetUUID) return;
    if (!transcriptNames || transcriptNames.length === 0) return; // wait for the gene panel
    transcriptsRestoredRef.current = true;

    const resolved: { label: string; value: number }[] = [];
    const dropped = new Set<string>();
    parsedTranscriptsShare.genes.forEach((name) => {
      const idx = transcriptNames.indexOf(name);
      if (idx === -1) dropped.add(name);
      else resolved.push({ label: name, value: idx });
    });

    // Selection + settings are set together so the data fetch (which depends on
    // selection + qScore + maxPoints) runs once with the final values.
    setSelection(resolved);
    setViewType(parsedTranscriptsShare.viewType);
    setMenuAlignment(parsedTranscriptsShare.viewType);

    if (parsedTranscriptsShare.viewType === 'paired' && parsedTranscriptsShare.paired) {
      const resolvedNames = new Set(resolved.map((r) => r.label));
      const pair = parsedTranscriptsShare.paired.filter((p) => resolvedNames.has(p));
      setPairedTranscripts(pair);
      parsedTranscriptsShare.paired.forEach((p) => {
        if (!resolvedNames.has(p)) dropped.add(p);
      });
    }

    // focused gene — only if it resolved into the selection; otherwise the
    // selection-sync effect above defaults it to the first gene.
    if (
      parsedTranscriptsShare.focused &&
      resolved.some((r) => r.label === parsedTranscriptsShare.focused)
    ) {
      setFocusedTranscript(parsedTranscriptsShare.focused);
    }

    setIsolatedTranscript(
      parsedTranscriptsShare.isolated &&
        resolved.some((r) => r.label === parsedTranscriptsShare.isolated)
        ? parsedTranscriptsShare.isolated
        : null,
    );

    if (parsedTranscriptsShare.pointSize !== undefined)
      setPointSize(parsedTranscriptsShare.pointSize);
    if (parsedTranscriptsShare.pointOpacity !== undefined)
      setPointOpacity(parsedTranscriptsShare.pointOpacity);
    if (parsedTranscriptsShare.maxPoints !== undefined)
      setMaxPoints(parsedTranscriptsShare.maxPoints);
    // Links from before the setting existed leave the user's preference alone.
    if (parsedTranscriptsShare.proportional !== undefined)
      setProportionalDensity(parsedTranscriptsShare.proportional);
    if (parsedTranscriptsShare.qScore !== undefined)
      setQScoreThreshold(parsedTranscriptsShare.qScore);
    if (parsedTranscriptsShare.heatmapOpacity !== undefined)
      setHeatmapOpacity(parsedTranscriptsShare.heatmapOpacity);
    if (parsedTranscriptsShare.gridSize !== undefined)
      setHeatmapGridSize(parsedTranscriptsShare.gridSize);
    if (parsedTranscriptsShare.blendedUpperBound !== undefined)
      setBlendedHeatmapUpperBound(parsedTranscriptsShare.blendedUpperBound);
    if (parsedTranscriptsShare.colors) setTranscriptColorOverrides(parsedTranscriptsShare.colors);
    // Genes the panel lacks stay in their group: it still works in a tissue that has them.
    if (parsedTranscriptsShare.groups)
      setCustomGroups(customGroupsFromShare(parsedTranscriptsShare.groups));

    // Scores mode: restore weights for genes still in the panel, then flag a
    // one-shot auto-Calculate (handled by the effect below once selection/weights
    // have settled) so the overlay appears without a manual click.
    if (parsedTranscriptsShare.viewType === 'scores' && parsedTranscriptsShare.weights) {
      const resolvedNames = new Set(resolved.map((r) => r.label));
      const restoredWeights: Record<string, number> = {};
      Object.entries(parsedTranscriptsShare.weights).forEach(([g, w]) => {
        if (resolvedNames.has(g)) restoredWeights[g] = w;
      });
      setGeneWeights(restoredWeights);
      if (parsedTranscriptsShare.zScore !== undefined) setUseZScore(parsedTranscriptsShare.zScore);
      if (resolved.length >= 2) scoreRestorePendingRef.current = true;
    }

    if (dropped.size > 0) setShareDropped(Array.from(dropped));
  }, [
    parsedTranscriptsShare,
    transcriptNames,
    selectedDatasetUUID,
    setSelection,
    setViewType,
    setMenuAlignment,
    setPairedTranscripts,
    setFocusedTranscript,
    setIsolatedTranscript,
    setPointSize,
    setPointOpacity,
    setMaxPoints,
    setQScoreThreshold,
    setHeatmapOpacity,
    setHeatmapGridSize,
    setBlendedHeatmapUpperBound,
    setTranscriptColorOverrides,
    setCustomGroups,
  ]);

  // Genes of the manifest's "active" gene groups are turned on when a tissue first opens.
  // Once per tissue, so going back to it keeps whatever the user left; a shared link
  // brings its own selection, so it wins.
  const activatedGroupsRef = useRef(new Set<string>());
  useEffect(() => {
    if (!selectedDatasetUUID || activatedGroupsRef.current.has(selectedDatasetUUID)) return;
    if (geneGroupsState?.uuid !== selectedDatasetUUID) return; // manifest not read yet
    if (namesLoading || !transcriptNames || transcriptNames.length === 0) return;
    activatedGroupsRef.current.add(selectedDatasetUUID);
    if (parsedTranscriptsShare) return;
    const initial = resolveGeneGroups(
      geneGroupsState.groups.filter((g) => g.active),
      transcriptNames,
    ).flatMap((g) => g.genes);
    if (initial.length === 0) return;
    setSelection((prev) => {
      const have = new Set(prev.map((g) => g.value));
      return [...prev, ...initial.filter((g) => !have.has(g.value) && have.add(g.value))];
    });
  }, [
    selectedDatasetUUID,
    geneGroupsState,
    namesLoading,
    transcriptNames,
    parsedTranscriptsShare,
    setSelection,
  ]);

  // Serializes the gene selection (by label) + view type + the paired/focused
  // genes + all transcript display settings (point size, max points, Q-score
  // threshold, paired opacity/bin size/upper bound). Paired/focused/
  // color overrides are omitted when not applicable / empty.
  const serializeTranscriptsShare = useCallback(() => {
    const base: {
      genes: string[];
      viewType: string;
      pointSize: number;
      pointOpacity: number;
      maxPoints: number;
      qScore: number;
      heatmapOpacity: number;
      gridSize: number;
      blendedUpperBound: number;
      paired?: string[];
      focused?: string;
      isolated?: string;
      colors?: Record<string, [number, number, number]>;
      weights?: Record<string, number>;
      zScore?: boolean;
      proportional?: boolean;
      groups?: [string, string[]][];
    } = {
      genes: selection.map((s) => s.label),
      viewType,
      pointSize,
      pointOpacity,
      maxPoints,
      qScore: qScoreThreshold,
      heatmapOpacity,
      gridSize: heatmapGridSize,
      blendedUpperBound: blendedHeatmapUpperBound,
    };
    if (viewType === 'paired') base.paired = pairedTranscripts.slice(0, 2);
    if (focusedTranscript) base.focused = focusedTranscript;
    if (isolatedTranscript && viewType === 'points') base.isolated = isolatedTranscript;
    if (Object.keys(transcriptColorOverrides).length) base.colors = transcriptColorOverrides;
    // Scores mode: persist the per-gene weights (not the computed score array — it
    // is recomputed on restore). Restore auto-runs Calculate.
    if (viewType === 'scores' && Object.keys(geneWeights).length) base.weights = geneWeights;
    if (viewType === 'scores' && useZScore) base.zScore = true;
    // Always written, so opening a link with it off turns the receiver's off too.
    base.proportional = proportionalDensity;
    if (customGroups.length) base.groups = customGroupsToShare(customGroups);
    return base;
  }, [
    selection,
    viewType,
    pointSize,
    pointOpacity,
    maxPoints,
    proportionalDensity,
    qScoreThreshold,
    heatmapOpacity,
    heatmapGridSize,
    blendedHeatmapUpperBound,
    pairedTranscripts,
    focusedTranscript,
    isolatedTranscript,
    transcriptColorOverrides,
    geneWeights,
    useZScore,
    customGroups,
  ]);
  const shareSlice: ShareSlice = useMemo(
    () => ({ key: 'transcripts', serialize: serializeTranscriptsShare, dropped: shareDropped }),
    [serializeTranscriptsShare, shareDropped],
  );

  const colorMap = usePersistentTranscriptColors(selection, TRANSCRIPT_COLORS);

  // --- "VIEW AS COUNTS": per-cell expression overlay ---
  // When counts mode is active, fetch the focused gene's per-cell expression
  // (cells.X). App passes these into useCellsLayer, which colors the cell polygons
  // by viridis, overriding the annotation. Cleared when not in counts mode.
  const isCountsMode = viewType === 'counts';
  const countsGene = isCountsMode ? focusedTranscript : null;
  const allenExpression = useCellExpressionData(rootUrl, allenUUID, countsGene);
  const spatialDataExpression = useSpatialDataCellExpression(
    rootUrl,
    spatialDataUUID,
    countsGene,
    dataSource.elements,
  );
  const {
    expressionValues,
    expressionRange,
    loading: expressionLoading,
  } = isSpatialData ? spatialDataExpression : allenExpression;

  // --- "VIEW AS SCORES": per-cell weighted-average expression overlay ---
  // Computed on demand (Calculate click), then fed into the same expression
  // overlay outputs as counts mode.
  const isScoresMode = viewType === 'scores';

  // Keep geneWeights pruned to the current selection (mirrors the paired cleanup
  // above) so stale weights don't linger and don't get serialized.
  useEffect(() => {
    const names = new Set(selection.map((s) => s.label));
    setGeneWeights((prev) => {
      const next: Record<string, number> = {};
      let changed = false;
      Object.keys(prev).forEach((k) => {
        if (names.has(k)) next[k] = prev[k];
        else changed = true;
      });
      return changed ? next : prev;
    });
  }, [selection, setGeneWeights]);

  // Invalidate a computed score whenever its inputs (gene set / weights / dataset)
  // change, so we never show a score that doesn't match them. Deliberately NOT
  // keyed on viewType: toggling away from scores and back preserves the last
  // result. Re-Calculate (or share-restore) recomputes it.
  useEffect(() => {
    setScoreValues(null);
    setScoreRange(null);
    setScoreMissing([]);
  }, [selection, geneWeights, useZScore, selectedDatasetUUID]);

  const handleCalculateScore = useCallback(() => {
    if (!selectedDatasetUUID || selection.length < 2) return;
    const genes = selection.map((s) => s.label);
    setScoreCalculating(true);
    const scores = isSpatialData
      ? spatialDataExpression.loadScores(genes, geneWeights, useZScore)
      : loadCellScores(rootUrl, selectedDatasetUUID, genes, geneWeights, useZScore);
    scores
      .then(({ scoreValues: vals, scoreRange: range, missingGenes }) => {
        setScoreValues(vals.length > 0 ? vals : null);
        setScoreRange(vals.length > 0 ? range : null);
        setScoreMissing(missingGenes);
      })
      .catch((err) => {
        console.error('Failed to compute gene scores:', err);
        setScoreValues(null);
        setScoreRange(null);
      })
      .finally(() => setScoreCalculating(false));
  }, [
    selectedDatasetUUID,
    selection,
    geneWeights,
    useZScore,
    rootUrl,
    isSpatialData,
    spatialDataExpression.loadScores,
  ]);

  // Reset every weight back to the default (1.0 = equal weighting).
  const handleResetWeights = useCallback(() => {
    setGeneWeights({});
    setWeightDrafts({});
  }, [setGeneWeights]);

  // Bulk-set weights from a pasted string. Accepts "gene:weight" / "gene=weight"
  // pairs (case-insensitive gene match), or a plain delimited list of numbers
  // assigned positionally to the current selection order.
  const applyPastedWeights = useCallback(
    (text: string) => {
      const labels = selection.map((s) => s.label);
      const lowerMap = new Map(labels.map((l) => [l.toLowerCase(), l]));
      const tokens = text
        .split(/[\s,;\n]+/)
        .map((t) => t.trim())
        .filter(Boolean);
      const pairRe = /^(.+?)[:=]\s*(-?\d*\.?\d+)$/;
      const next: Record<string, number> = { ...geneWeights };
      let positional = 0;
      let applied = false;
      tokens.forEach((tok) => {
        const m = tok.match(pairRe);
        if (m) {
          const gene = lowerMap.get(m[1].trim().toLowerCase());
          const w = parseFloat(m[2]);
          if (gene && Number.isFinite(w)) {
            next[gene] = w;
            applied = true;
          }
        } else {
          const w = parseFloat(tok);
          if (Number.isFinite(w) && positional < labels.length) {
            next[labels[positional]] = w;
            positional += 1;
            applied = true;
          }
        }
      });
      if (applied) {
        setGeneWeights(next);
        setWeightDrafts({});
      }
    },
    [selection, geneWeights, setGeneWeights],
  );

  // Auto-Calculate once after a share-restore lands us in scores mode (the only
  // time the score computes without a manual click). Waits until selection has
  // applied; the ref guard prevents StrictMode / re-render double-fires.
  useEffect(() => {
    if (!scoreRestorePendingRef.current) return;
    if (!isScoresMode || selection.length < 2) return;
    scoreRestorePendingRef.current = false;
    handleCalculateScore();
  }, [isScoresMode, selection, handleCalculateScore]);

  // --- HANDLERS ---

  const handlePairedTranscriptToggle = useCallback(
    (transcriptName: string) => {
      setPairedTranscripts((prev) => {
        if (prev.includes(transcriptName)) {
          return prev.filter((name) => name !== transcriptName);
        }
        if (prev.length < 2) {
          return [...prev, transcriptName];
        }
        return prev;
      });
    },
    [setPairedTranscripts],
  );

  const handleBlendedHeatmapUpperBoundChange = React.useCallback(
    (_event: Event | React.SyntheticEvent<Element, Event>, value: number | number[]) => {
      setBlendedHeatmapUpperBound(Array.isArray(value) ? value[0] : value);
    },
    [setBlendedHeatmapUpperBound],
  );

  const handleTranscriptClick = useCallback(
    (clickedName: string) => {
      if (viewType === 'paired') {
        handlePairedTranscriptToggle(clickedName);
        return;
      }

      // Counts mode: clicking a gene focuses it (its expression colors the cells).
      if (viewType === 'counts') {
        setFocusedTranscript(clickedName);
        return;
      }

      // Scores mode: gene rows aren't interactive (all selected genes contribute to
      // the score; weights are edited in the "Customize weights" panel).
      if (viewType === 'scores') return;

      // Points view: show only the clicked transcript; clicking it again shows all.
      setIsolatedTranscript((prev) => (prev === clickedName ? null : clickedName));
    },
    [viewType, handlePairedTranscriptToggle, setFocusedTranscript, setIsolatedTranscript],
  );

  const handleMenuChange = useCallback(
    (_event: React.MouseEvent<HTMLElement>, newAlignment: string) => {
      if (newAlignment !== null) {
        setMenuAlignment(newAlignment);
        setViewType(newAlignment);
      }
    },
    [setMenuAlignment, setViewType],
  );

  // Leave an expression-overlay mode (counts or scores), defaulting the transcripts
  // view back to points. Called when the user (re)selects a cell annotation so that
  // the most recent of "overlay" vs "cell annotation" is what's plotted on the
  // polygons. No-op outside an overlay mode.
  const exitCountsMode = useCallback(() => {
    const isOverlay = (v: string) => v === 'counts' || v === 'scores';
    setViewType((prev) => (isOverlay(prev) ? 'points' : prev));
    setMenuAlignment((prev) => (isOverlay(prev) ? 'points' : prev));
  }, [setViewType, setMenuAlignment]);

  const hlodModelMatrix = useMemo(
    () => (hlodSource ? affineModelMatrix(hlodSource.toWorld) : undefined),
    [hlodSource],
  );
  const hlodFitZoom = useMemo(() => {
    const size = hlodSource?.root?.attributes?.extent?.size;
    if (!hlodSource || !size || typeof window === 'undefined') return null;
    const { a, b, c, d } = hlodSource.toWorld;
    const worldSize = size * Math.sqrt(Math.abs(a * d - b * c));
    return Math.log2(Math.min(window.innerWidth, window.innerHeight) / worldSize);
  }, [hlodSource]);
  const rawZoom = (viewDetail as { zoom?: number | number[] } | undefined)?.zoom;
  const zoom = Array.isArray(rawZoom) ? rawZoom[0] : rawZoom;
  // Quantized (~5% steps) so the layers memo reruns a few dozen times across the ramp, not every frame.
  const hlodMinPx = useMemo(() => {
    if (hlodFitZoom == null || zoom == null) return HLOD_POINT_MIN_PX;
    const t = Math.min(1, Math.max(0, (zoom - hlodFitZoom) / HLOD_POINT_FLOOR_RAMP));
    return HLOD_POINT_MIN_PX * (HLOD_POINT_MAX_PX / HLOD_POINT_MIN_PX) ** (Math.round(t * 40) / 40);
  }, [hlodFitZoom, zoom]);

  // --- LAYERS ---
  const layers = useMemo(() => {
    if (!isAvailable || !visible) return [];

    // Counts and scores modes draw nothing on the transcript canvas — the cell
    // polygons are colored by expression on the cells layer instead.
    if (viewType === 'counts' || viewType === 'scores') return [];

    if (viewType === 'paired') {
      // Must have exactly 2 transcripts selected to blend
      if (pairedTranscripts.length !== 2) return [];

      const sortedNames = [...pairedTranscripts].sort();
      const name1 = sortedNames[0];
      const name2 = sortedNames[1];

      const data1 = pairedData[name1];
      const data2 = pairedData[name2];

      if (!data1 || !data2) return [];

      const count1 = data1.counts;
      const count2 = data2.counts;
      const poly1 = data1.polygons;
      const poly2 = data2.polygons;

      const opacity = Math.round(255 * heatmapOpacity);

      const mergedPolygons = [];
      const instanceColors: any[] = [];

      let p1 = 0;
      let p2 = 0;
      let mergedIndex = 0;

      // Iterate through the dense grid arrays at the same time
      for (let i = 0; i < count1.length; i++) {
        const rawC1 = count1[i];
        const rawC2 = count2[i];

        // 0 means no polygon. Anything > 0 means a polygon exists!
        if (rawC1 > 0 || rawC2 > 0) {
          // Advance pointers safely
          let polyChunk: Uint32Array;
          if (rawC1 > 0) {
            polyChunk = poly1.slice(p1 * 10, p1 * 10 + 10);
            p1++;
            // If feature 2 also shares this tile, we must advance its pointer too
            if (rawC2 > 0) p2++;
          } else {
            polyChunk = poly2.slice(p2 * 10, p2 * 10 + 10);
            p2++;
          }

          mergedPolygons.push(...Array.from(polyChunk));

          // Subtract 1 to get the true normalized count for your color lookup
          const c1 = rawC1 > 0 ? rawC1 - 1 : 0;
          const c2 = rawC2 > 0 ? rawC2 - 1 : 0;

          const clampedX = Math.min(24, Math.max(0, c1));
          const clampedY = Math.min(24, Math.max(0, c2));
          const colorIdx = (clampedY * 25 + clampedX) * 3;

          instanceColors.push([
            blendedHeatmapColors[colorIdx],
            blendedHeatmapColors[colorIdx + 1],
            blendedHeatmapColors[colorIdx + 2],
            opacity,
          ]);
          mergedIndex++;
        }
      }

      const numPolygons = mergedIndex;
      const startIndices = new Uint32Array(numPolygons);
      for (let i = 0; i < numPolygons; i++) {
        startIndices[i] = i * 5;
      }

      return [
        new SolidPolygonLayer({
          id: `paired-polygon-blended`,
          data: {
            length: numPolygons,
            startIndices: startIndices,
            attributes: {
              getPolygon: { value: new Float32Array(mergedPolygons), size: 2 },
            },
          },
          getFillColor: (_, { index }) => instanceColors[index],
          _normalize: false,
          extruded: false,
          filled: true,
          pickable: false,
          updateTriggers: {
            getFillColor: [heatmapOpacity, pairedTranscripts],
          },
        }),
      ];
    } else {
      // POINTS LAYER
      if (usesHlod) {
        // One layer per gene and level, drawn coarse to fine. Positions stay in
        // the points' units (modelMatrix maps them to world) and each level's
        // array only changes when its fetches land, so deck re-uploads nothing
        // while panning; deeper levels fade out, then hide (not drop), on zoom-out.
        const modelMatrix = hlodModelMatrix;
        return hlodTranscripts.levels
          .filter(({ gene }) => !isolatedTranscript || gene === isolatedTranscript)
          .map(({ gene, level, positions, visible: shown, keep, births, ...fade }) => {
            const color = transcriptColorOverrides[gene] || colorMap[gene] || [128, 128, 128];
            return new ScatterplotLayer({
              id: `transcripts-${gene}-L${level}`,
              ...revealProps({ group: `transcripts-${gene}` }),
              data: hlodLayerData(positions, births),
              visible: visible && shown,
              // Points streamed in on zoom/pan fade up instead of popping in;
              // THIN draws the gene's share of the shared point budget.
              extensions: [FADE_IN, THIN],
              thinKeep: keep,
              fadeShownAt: fade.shownAt,
              fadeHiddenAt: fade.hiddenAt,
              fadeUntil: fade.fadeUntil,
              opacity: pointOpacity,
              modelMatrix,
              getFillColor: color as [number, number, number],
              radiusUnits: 'common',
              getRadius: HLOD_POINT_RADIUS,
              radiusScale: pointSize,
              radiusMinPixels: hlodMinPx * pointSize,
              radiusMaxPixels: HLOD_POINT_MAX_PX * pointSize,
              filled: true,
              pickable: false,
              updateTriggers: { getFillColor: [color] },
            });
          });
      }
      if (!transcriptsData || Object.keys(transcriptsData).length === 0) return [];

      return selection
        .filter((item) => !isolatedTranscript || item.label === isolatedTranscript)
        .map((item) => {
          const name = item.label;
          const info = transcriptsData[name];
          if (!info || info.transcriptPositions.length === 0) return null;

          const { transcriptPositions } = info;
          const pointCount = transcriptPositions.length / 2;

          // --- CHANGED: Check override first, fallback to colorMap ---
          const color = transcriptColorOverrides[name] || colorMap[name] || [128, 128, 128];

          return new ScatterplotLayer({
            id: `scatterplot-${name}`,
            data: legacyLayerData(transcriptPositions, pointCount),
            visible: visible,
            opacity: pointOpacity,
            getPosition: (_: any, { index }: { index: number }) => [
              transcriptPositions[index * 2],
              transcriptPositions[index * 2 + 1],
            ],
            getFillColor: color as [number, number, number],
            filled: true,
            radiusScale: pointSize,
            // Floor so far-zoomed-out points stay visible; zoomed in they are well above it.
            radiusMinPixels: LEGACY_POINT_MIN_PX,
            getRadius: 5,
            lineWidthMinPixels: 0,
            pickable: false,
            updateTriggers: {
              radiusScale: [pointSize],
              getFillColor: [color], // Deck.gl will efficiently repaint when this changes
              getPosition: [transcriptPositions],
            },
          });
        })
        .filter(Boolean);
    }
  }, [
    isAvailable,
    visible,
    transcriptsData,
    selection,
    viewType,
    heatmapGridSize,
    heatmapOpacity,
    pointSize,
    pointOpacity,
    colorMap,
    isolatedTranscript,
    pairedTranscripts,
    pairedData,
    blendedHeatmapUpperBound,
    blendedHeatmapColors,
    transcriptColorOverrides,
    usesHlod,
    hlodTranscripts.levels,
    hlodModelMatrix,
    hlodMinPx,
  ]);

  // --- Transcripts sidebar panel (see ui/TranscriptsLayerMenu) ---
  // `cells` comes from App at render time: the cells hook is built after this one.
  const renderControls = (cells?: CellsLink) => (
    <TranscriptsLayerMenu
      cellsHidden={!!cells && !cells.visible}
      onShowCells={cells?.show}
      isAvailable={isAvailable}
      viewType={viewType}
      isCountsMode={isCountsMode}
      isScoresMode={isScoresMode}
      transcriptNames={transcriptNames}
      geneTotals={geneTotals}
      geneSort={geneSort}
      geneGroups={geneGroups}
      onSaveGroup={saveCustomGroup}
      onDeleteGroup={deleteCustomGroup}
      otherGenesOff={otherGenesOff}
      setOtherGenesOff={setOtherGenesOff}
      groupOpen={geneGroupOpen}
      setGroupOpen={setGeneGroupOpen}
      namesLoading={namesLoading}
      selection={selection}
      setSelection={setSelection}
      pasteNotFound={pasteNotFound}
      setPasteNotFound={setPasteNotFound}
      showModeHelp={showModeHelp}
      setShowModeHelp={setShowModeHelp}
      menuAlignment={menuAlignment}
      handleMenuChange={handleMenuChange}
      dismissedAlerts={dismissedAlerts}
      dismissAlert={dismissAlert}
      transcriptsData={transcriptsData}
      viewportStreaming={usesHlod}
      pairedTranscripts={pairedTranscripts}
      pairedData={pairedData}
      handlePairedTranscriptToggle={handlePairedTranscriptToggle}
      focusedTranscript={focusedTranscript}
      isolatedTranscript={isolatedTranscript}
      handleTranscriptClick={handleTranscriptClick}
      colorMap={colorMap}
      transcriptColorOverrides={transcriptColorOverrides}
      setTranscriptColorOverrides={setTranscriptColorOverrides}
      useZScore={useZScore}
      setUseZScore={setUseZScore}
      geneWeights={geneWeights}
      setGeneWeights={setGeneWeights}
      weightDrafts={weightDrafts}
      setWeightDrafts={setWeightDrafts}
      expressionLoading={expressionLoading}
      expressionRange={expressionRange}
      scoreCalculating={scoreCalculating}
      scoreMissing={scoreMissing}
      setScoreMissing={setScoreMissing}
      handleCalculateScore={handleCalculateScore}
      handleResetWeights={handleResetWeights}
      showBulkWeights={showBulkWeights}
      setShowBulkWeights={setShowBulkWeights}
      pasteWeightsText={pasteWeightsText}
      setPasteWeightsText={setPasteWeightsText}
      applyPastedWeights={applyPastedWeights}
    />
  );

  // --- Transcripts settings panel (see ui/TranscriptsLayerMenu) ---
  const renderSettings = (cells?: CellsLink) => (
    <TranscriptsLayerSettings
      renderCellsSettings={cells?.renderSettings}
      isAvailable={isAvailable}
      isCountsMode={isCountsMode}
      isScoresMode={isScoresMode}
      setViewType={setViewType}
      heatmapOpacity={heatmapOpacity}
      setHeatmapOpacity={setHeatmapOpacity}
      heatmapGridSize={heatmapGridSize}
      setHeatmapGridSize={setHeatmapGridSize}
      pointSize={pointSize}
      setPointSize={setPointSize}
      pointOpacity={pointOpacity}
      setPointOpacity={setPointOpacity}
      maxPoints={maxPoints}
      setMaxPoints={setMaxPoints}
      proportionalDensity={proportionalDensity}
      setProportionalDensity={setProportionalDensity}
      menuAlignment={menuAlignment}
      handleMenuChange={handleMenuChange}
      qScoreThreshold={qScoreThreshold}
      setQScoreThreshold={setQScoreThreshold}
      blendedHeatmapUpperBound={blendedHeatmapUpperBound}
      handleBlendedHeatmapUpperBoundChange={handleBlendedHeatmapUpperBoundChange}
      pairedTranscripts={pairedTranscripts}
      viewportStreaming={usesHlod}
      geneSort={geneSort}
      setGeneSort={setGeneSort}
      canSortByAbundance={!!geneTotals}
    />
  );

  const hasLegend =
    (viewType === 'paired' && pairedTranscripts.length === 2) ||
    (viewType === 'counts' && !!focusedTranscript && (expressionLoading || !!expressionRange)) ||
    (viewType === 'scores' && (scoreCalculating || !!scoreRange));
  const renderLegend = () =>
    hasLegend ? (
      <TranscriptsLegend
        viewType={viewType}
        pairedTranscripts={pairedTranscripts}
        focusedTranscript={focusedTranscript}
        expressionLoading={expressionLoading}
        expressionRange={expressionRange}
        scoreCalculating={scoreCalculating}
        scoreRange={scoreRange}
      />
    ) : null;

  return {
    layers,
    renderControls,
    renderSettings,
    renderLegend,
    isAvailable,
    selection,
    // The manifest's gene groups and the user's own, for menus that list genes by group.
    geneGroups,
    // Loaded points per selected gene (world-space, quality-filtered, possibly
    // downsampled) — the lasso panel counts genes inside its region from these.
    transcriptsData,
    isolatedTranscript,
    viewType,
    colorMap,
    // What each gene is actually drawn with (user override, else persistent palette
    // color) — the image-saver legend must use this, not the palette by index.
    transcriptColors: useMemo(
      () => ({ ...colorMap, ...transcriptColorOverrides }),
      [colorMap, transcriptColorOverrides],
    ),
    isLoading: namesLoading || dataLoading,
    // Pan/zoom end: fetch for the settled view now instead of after the debounce.
    flushViewport: hlodTranscripts.flush,
    // Set for a Hilbert LOD store, whose drawn points are a sample: the lasso reads
    // its region's transcripts from the store instead.
    loadTranscriptsInBox: usesHlod ? hlodTranscripts.loadRegion : undefined,
    pairedTranscripts,
    shareSlice,
    // Expression overlay, consumed by App → useCellsLayer to color the cell
    // polygons. Sourced from "counts" (single focused gene) or "scores" (computed
    // weighted-average across selected genes); both feed the same viridis overlay.
    expressionActive: isCountsMode || (isScoresMode && scoreValues != null),
    expressionKind: (isScoresMode ? 'scores' : 'expression') as 'expression' | 'scores',
    expressionGene: isScoresMode ? 'Gene score' : focusedTranscript,
    expressionValues: isScoresMode ? scoreValues : expressionValues,
    expressionRange: isScoresMode ? scoreRange : expressionRange,
    exitCountsMode,
  };
};
