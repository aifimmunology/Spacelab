import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { ScatterplotLayer, SolidPolygonLayer } from '@deck.gl/layers';
import { HeatmapLayer } from '@deck.gl/aggregation-layers';

import type { TranscriptsDropdownSelectionType } from '../config/types';

import { ROOT_URL, TRANSCRIPT_COLORS, omeTiffScaleFactor } from '../config/constants';

import { useTranscriptsData, useCellExpressionData } from './dataLoaders';
import {
  makeBlendedHeatmapPolygons,
  generateBlendedHeatmapColors,
  getTranscriptCounts,
} from './BlendedHeatmap';
import { TranscriptsLayerMenu, TranscriptsLayerSettings } from '../ui/TranscriptsLayerMenu';
import { parseTranscriptsSlice, type ShareSlice } from '../utils/shareState';
import { boundedSearch, resolveUniqueName, ViewerInvariantError } from '../viewer/invariants';
import type {
  TranscriptsViewType,
  TranscriptsViewerSnapshot,
  ViewerAction,
  ViewerSliceAdapter,
} from '../viewer/types';
import type { CellScoreResult, CellScoreWorkerResponse } from '../workers/cellScores';

// Assistant-proposed panels are intentionally smaller than the general viewer
// schema limit. The dedicated worker coalesces physical chunks, but scoring
// still visits every cell for every gene, so this bounds interactive CPU time.
export const MAX_ASSISTANT_SCORE_GENES = 20;

export const requireAssistantScoreGeneCount = (genes: readonly string[]) => {
  if (genes.length < 2) {
    throw new ViewerInvariantError(
      'score_requires_genes',
      'Gene scores require at least two selected genes.',
    );
  }
  if (genes.length > MAX_ASSISTANT_SCORE_GENES) {
    throw new ViewerInvariantError(
      'score_gene_limit',
      `Assistant-triggered gene scores are limited to ${MAX_ASSISTANT_SCORE_GENES} genes.`,
      { requestedGeneCount: genes.length, maximumGeneCount: MAX_ASSISTANT_SCORE_GENES },
    );
  }
};

export const scoreConfigurationRequiresCalculation = ({
  requested,
  nextViewType,
  currentViewType,
  hasScore,
  nextInputKey,
  currentInputKey,
}: {
  requested: boolean;
  nextViewType: TranscriptsViewType;
  currentViewType: string;
  hasScore: boolean;
  nextInputKey: string;
  currentInputKey: string;
}) =>
  nextViewType === 'scores' &&
  (requested || currentViewType !== 'scores' || !hasScore || nextInputKey !== currentInputKey);

export const transcriptConfigurationSupportsUndo = ({
  calculatesScore,
  currentViewType,
  nextViewType,
  previousGeneCount,
  previousWeightCount,
}: {
  calculatesScore: boolean;
  currentViewType: TranscriptsViewType;
  nextViewType: TranscriptsViewType;
  previousGeneCount: number;
  previousWeightCount: number;
}) =>
  !calculatesScore &&
  currentViewType !== 'scores' &&
  nextViewType !== 'scores' &&
  (currentViewType === 'counts') === (nextViewType === 'counts') &&
  previousGeneCount <= 100 &&
  previousWeightCount <= 100;

const scoreInputKey = (
  datasetUuid: string | null,
  genes: readonly string[],
  weights: Readonly<Record<string, number>>,
  zScore: boolean,
) =>
  JSON.stringify([
    datasetUuid,
    genes.map((gene) => [gene, Object.hasOwn(weights, gene) ? weights[gene] : 1]),
    zScore,
  ]);

interface PendingScoreWorkerRequest {
  requestId: number;
  resolve: (result: CellScoreResult) => void;
  reject: (error: Error) => void;
}

const scoreAbortError = (message: string) => {
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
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
const useTranscriptAvailability = (selectedDatasetUUID: string | null) => {
  const [names, setNames] = useState<string[]>([]);
  const [isAvailable, setIsAvailable] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // If no dataset is selected yet, reset and abort
    if (!selectedDatasetUUID) {
      setIsAvailable(false);
      setNames([]);
      return;
    }

    let isMounted = true;
    setLoading(true);

    const checkAvailability = async () => {
      try {
        const response = await fetch(
          `${ROOT_URL}/${selectedDatasetUUID}-spatial-viz.zarr/transcripts/positions/.zattrs`,
        );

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
  }, [selectedDatasetUUID]);

  return { names, isAvailable, loading, error, selectedDatasetUUID };
};

// main hook for the transcripts layer
export const useTranscriptsLayer = (
  visible: boolean,
  selectedDatasetUUID: string | null,
  sharedValue?: unknown,
) => {
  const {
    names: transcriptNames,
    isAvailable,
    loading: namesLoading,
  } = useTranscriptAvailability(selectedDatasetUUID);

  // --- CHANGED: Apply the per-dataset state hook ---
  const [selection, setSelection] = usePerDatasetState<TranscriptsDropdownSelectionType>(
    selectedDatasetUUID,
    [],
  );
  const [pointSize, setPointSize] = usePerDatasetState<number>(selectedDatasetUUID, 1);
  const [maxPoints, setMaxPoints] = usePerDatasetState<number>(selectedDatasetUUID, 800000);
  const [viewType, setViewType] = usePerDatasetState<string>(selectedDatasetUUID, 'points');
  const [heatmapOpacity, setHeatmapOpacity] = usePerDatasetState<number>(selectedDatasetUUID, 0.8);
  const [heatmapGridSize, setHeatmapGridSize] = usePerDatasetState<number>(selectedDatasetUUID, 30);
  const [heatmapCountRange, _setHeatmapCountRange] = usePerDatasetState<[number, number]>(
    selectedDatasetUUID,
    [0, 1],
  );
  const [qScoreThreshold, setQScoreThreshold] = usePerDatasetState<number>(selectedDatasetUUID, 30);
  const [menuAlignment, setMenuAlignment] = usePerDatasetState<string>(
    selectedDatasetUUID,
    'points',
  );
  const [focusedTranscript, setFocusedTranscript] = usePerDatasetState<string | null>(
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
  // Only completed values participate in the viewer revision. Loading toggles
  // are intermediate states within one action transaction.
  const [scoreResultRevision, setScoreResultRevision] = useState(0);
  const scoreRequestRef = useRef(0);
  const scoreWorkerRef = useRef<Worker | null>(null);
  const pendingScoreWorkerRequestRef = useRef<PendingScoreWorkerRequest | null>(null);
  // A successful action can atomically commit both new score inputs and their
  // result. The normal input-invalidation effect consumes this exact key once so
  // it does not immediately erase that just-computed result after React commits.
  const scoreCommitInputRef = useRef<string | null>(null);
  // Updated during render, rather than in an effect, so a dataset/input change is
  // visible to an async calculation before it can commit a stale result.
  const currentScoreInputRef = useRef('');
  currentScoreInputRef.current = scoreInputKey(
    selectedDatasetUUID,
    selection.map((item) => item.label),
    geneWeights,
    useZScore,
  );

  const cancelScoreCalculation = useCallback((message: string) => {
    const pending = pendingScoreWorkerRequestRef.current;
    if (!pending) return;
    pendingScoreWorkerRequestRef.current = null;
    try {
      scoreWorkerRef.current?.postMessage({ type: 'CANCEL', requestId: pending.requestId });
    } catch {
      // A terminated worker already cancelled its fetch and computation.
    }
    pending.reject(scoreAbortError(message));
  }, []);

  useEffect(() => {
    const worker = new Worker(new URL('../workers/cellScores.worker.ts', import.meta.url), {
      type: 'module',
    });
    scoreWorkerRef.current = worker;

    worker.onmessage = (event: MessageEvent<CellScoreWorkerResponse>) => {
      const response = event.data;
      const pending = pendingScoreWorkerRequestRef.current;
      if (!pending || pending.requestId !== response.requestId) return;
      pendingScoreWorkerRequestRef.current = null;

      if (response.type === 'SUCCESS') {
        pending.resolve({
          scoreValues: response.scoreValues,
          scoreRange: response.scoreRange,
          missingGenes: response.missingGenes,
        });
        return;
      }
      if (response.type === 'CANCELLED') {
        pending.reject(scoreAbortError('The gene-score calculation was cancelled.'));
        return;
      }
      const error = new Error(response.message);
      error.name = response.name;
      pending.reject(error);
    };

    worker.onerror = (event) => {
      const pending = pendingScoreWorkerRequestRef.current;
      pendingScoreWorkerRequestRef.current = null;
      if (pending) pending.reject(new Error(event.message || 'The gene-score worker failed.'));
      worker.terminate();
      if (scoreWorkerRef.current === worker) scoreWorkerRef.current = null;
    };

    return () => {
      const pending = pendingScoreWorkerRequestRef.current;
      pendingScoreWorkerRequestRef.current = null;
      if (pending) pending.reject(scoreAbortError('The transcript viewer was closed.'));
      worker.terminate();
      if (scoreWorkerRef.current === worker) scoreWorkerRef.current = null;
      scoreRequestRef.current += 1;
    };
  }, []);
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

  // Whether the mode-specific help notice (heatmap / paired / counts) is revealed.
  // Hidden by default behind the info button next to the view-mode toggle, and
  // collapsed again whenever the view type changes.
  const [showModeHelp, setShowModeHelp] = useState(false);
  useEffect(() => {
    setShowModeHelp(false);
  }, [viewType]);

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

  // generate the blended heatmap colors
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

  // clear paired heatmap cache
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

        // Fire both the polygon math AND the counts fetching at the same time
        Promise.all([
          makeBlendedHeatmapPolygons(ROOT_URL, geneName, heatmapGridSize, selectedDatasetUUID),
          getTranscriptCounts(
            ROOT_URL,
            geneName,
            blendedHeatmapUpperBound,
            24,
            heatmapGridSize,
            selectedDatasetUUID,
          ),
        ])
          .then(([polygons, counts]) => {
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

    // focused heatmap gene — only if it resolved into the selection; otherwise the
    // selection-sync effect above defaults it to the first gene.
    if (
      parsedTranscriptsShare.focused &&
      resolved.some((r) => r.label === parsedTranscriptsShare.focused)
    ) {
      setFocusedTranscript(parsedTranscriptsShare.focused);
    }

    if (parsedTranscriptsShare.pointSize !== undefined)
      setPointSize(parsedTranscriptsShare.pointSize);
    if (parsedTranscriptsShare.maxPoints !== undefined)
      setMaxPoints(parsedTranscriptsShare.maxPoints);
    if (parsedTranscriptsShare.qScore !== undefined)
      setQScoreThreshold(parsedTranscriptsShare.qScore);
    if (parsedTranscriptsShare.heatmapOpacity !== undefined)
      setHeatmapOpacity(parsedTranscriptsShare.heatmapOpacity);
    if (parsedTranscriptsShare.gridSize !== undefined)
      setHeatmapGridSize(parsedTranscriptsShare.gridSize);
    if (parsedTranscriptsShare.blendedUpperBound !== undefined)
      setBlendedHeatmapUpperBound(parsedTranscriptsShare.blendedUpperBound);
    if (parsedTranscriptsShare.colors) setTranscriptColorOverrides(parsedTranscriptsShare.colors);

    // Scores mode: restore weights for genes still in the panel, then flag a
    // one-shot auto-Calculate (handled by the effect below once selection/weights
    // have settled) so the overlay appears without a manual click.
    if (parsedTranscriptsShare.viewType === 'scores' && parsedTranscriptsShare.weights) {
      const resolvedNames = new Set(resolved.map((r) => r.label));
      const restoredWeights: Record<string, number> = {};
      Object.entries(parsedTranscriptsShare.weights).forEach(([g, w]) => {
        if (resolvedNames.has(g) && Number.isFinite(w) && w > 0) restoredWeights[g] = w;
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
    setPointSize,
    setMaxPoints,
    setQScoreThreshold,
    setHeatmapOpacity,
    setHeatmapGridSize,
    setBlendedHeatmapUpperBound,
    setTranscriptColorOverrides,
  ]);

  // Serializes the gene selection (by label) + view type + the paired/focused
  // genes + all transcript display settings (point size, max points, Q-score
  // threshold, heatmap opacity/grid size, paired upper bound). Paired/focused/
  // color overrides are omitted when not applicable / empty.
  const serializeTranscriptsShare = useCallback(() => {
    const base: {
      genes: string[];
      viewType: string;
      pointSize: number;
      maxPoints: number;
      qScore: number;
      heatmapOpacity: number;
      gridSize: number;
      blendedUpperBound: number;
      paired?: string[];
      focused?: string;
      colors?: Record<string, [number, number, number]>;
      weights?: Record<string, number>;
      zScore?: boolean;
    } = {
      genes: selection.map((s) => s.label),
      viewType,
      pointSize,
      maxPoints,
      qScore: qScoreThreshold,
      heatmapOpacity,
      gridSize: heatmapGridSize,
      blendedUpperBound: blendedHeatmapUpperBound,
    };
    if (viewType === 'paired') base.paired = pairedTranscripts.slice(0, 2);
    if (focusedTranscript) base.focused = focusedTranscript;
    if (Object.keys(transcriptColorOverrides).length) base.colors = transcriptColorOverrides;
    // Scores mode: persist the per-gene weights (not the computed score array — it
    // is recomputed on restore). Restore auto-runs Calculate.
    if (viewType === 'scores' && Object.keys(geneWeights).length) base.weights = geneWeights;
    if (viewType === 'scores' && useZScore) base.zScore = true;
    return base;
  }, [
    selection,
    viewType,
    pointSize,
    maxPoints,
    qScoreThreshold,
    heatmapOpacity,
    heatmapGridSize,
    blendedHeatmapUpperBound,
    pairedTranscripts,
    focusedTranscript,
    transcriptColorOverrides,
    geneWeights,
    useZScore,
  ]);
  const shareSlice: ShareSlice = useMemo(
    () => ({ key: 'transcripts', serialize: serializeTranscriptsShare, dropped: shareDropped }),
    [serializeTranscriptsShare, shareDropped],
  );

  const { transcriptsData, loading: dataLoading } = useTranscriptsData(
    ROOT_URL,
    selection,
    qScoreThreshold,
    maxPoints,
    omeTiffScaleFactor,
    selectedDatasetUUID,
  );

  const colorMap = usePersistentTranscriptColors(selection, TRANSCRIPT_COLORS);

  // --- "VIEW AS COUNTS": per-cell expression overlay ---
  // When counts mode is active, fetch the focused gene's per-cell expression
  // (cells.X). App passes these into useCellsLayer, which colors the cell polygons
  // by viridis, overriding the annotation. Cleared when not in counts mode.
  const isCountsMode = viewType === 'counts';
  const {
    expressionValues,
    expressionRange,
    loading: expressionLoading,
  } = useCellExpressionData(ROOT_URL, selectedDatasetUUID, isCountsMode ? focusedTranscript : null);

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
    const inputKey = scoreInputKey(
      selectedDatasetUUID,
      selection.map((item) => item.label),
      geneWeights,
      useZScore,
    );
    if (scoreCommitInputRef.current === inputKey) {
      scoreCommitInputRef.current = null;
      return;
    }
    scoreCommitInputRef.current = null;
    cancelScoreCalculation('The gene-score inputs changed.');
    scoreRequestRef.current += 1;
    setScoreValues(null);
    setScoreRange(null);
    setScoreMissing([]);
    setScoreCalculating(false);
  }, [selection, geneWeights, useZScore, selectedDatasetUUID, cancelScoreCalculation]);

  const calculateScore = useCallback(
    async ({
      datasetUuid,
      genes,
      weights,
      zScore,
    }: {
      datasetUuid: string;
      genes: string[];
      weights: Record<string, number>;
      zScore: boolean;
    }): Promise<CellScoreResult> => {
      if (genes.length < 2) {
        throw new ViewerInvariantError(
          'score_requires_genes',
          'Gene scores require at least two selected genes.',
        );
      }
      cancelScoreCalculation('A newer gene-score calculation started.');
      const worker = scoreWorkerRef.current;
      if (!worker) throw new Error('The gene-score worker is not ready.');
      const requestId = ++scoreRequestRef.current;
      const startingViewerInput = currentScoreInputRef.current;
      setScoreCalculating(true);
      try {
        const result = await new Promise<CellScoreResult>((resolve, reject) => {
          pendingScoreWorkerRequestRef.current = { requestId, resolve, reject };
          try {
            worker.postMessage({
              type: 'CALCULATE',
              requestId,
              rootUrl: ROOT_URL,
              datasetUuid,
              genes,
              weights,
              useZScore: zScore,
            });
          } catch (error) {
            pendingScoreWorkerRequestRef.current = null;
            reject(
              error instanceof Error ? error : new Error('Could not start gene-score worker.'),
            );
          }
        });
        if (
          scoreRequestRef.current !== requestId ||
          currentScoreInputRef.current !== startingViewerInput
        ) {
          throw new ViewerInvariantError(
            'score_calculation_superseded',
            'The gene-score inputs changed while the score was being calculated.',
          );
        }
        return result;
      } catch (error) {
        if (
          (error instanceof Error && error.name === 'AbortError') ||
          scoreRequestRef.current !== requestId ||
          currentScoreInputRef.current !== startingViewerInput
        ) {
          throw new ViewerInvariantError(
            'score_calculation_superseded',
            'The gene-score inputs changed while the score was being calculated.',
          );
        }
        throw error;
      } finally {
        if (scoreRequestRef.current === requestId) setScoreCalculating(false);
      }
    },
    [cancelScoreCalculation],
  );

  const commitScore = useCallback((result: CellScoreResult) => {
    setScoreValues(result.scoreValues);
    setScoreRange(result.scoreRange);
    setScoreMissing(result.missingGenes);
    setScoreResultRevision((revision) => revision + 1);
  }, []);

  const handleCalculateScore = useCallback(() => {
    if (!selectedDatasetUUID || selection.length < 2) return;
    const genes = selection.map((item) => item.label);
    setScoreValues(null);
    setScoreRange(null);
    setScoreMissing([]);
    void calculateScore({
      datasetUuid: selectedDatasetUUID,
      genes,
      weights: geneWeights,
      zScore: useZScore,
    })
      .then(commitScore)
      .catch((error) => {
        if (
          error instanceof ViewerInvariantError &&
          error.code === 'score_calculation_superseded'
        ) {
          return;
        }
        console.error('Failed to compute gene scores:', error);
        setScoreValues(null);
        setScoreRange(null);
      });
  }, [calculateScore, commitScore, selectedDatasetUUID, selection, geneWeights, useZScore]);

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
          if (gene && Number.isFinite(w) && w > 0) {
            next[gene] = w;
            applied = true;
          }
        } else {
          const w = parseFloat(tok);
          if (Number.isFinite(w) && w > 0 && positional < labels.length) {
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

      if (focusedTranscript === clickedName && viewType === 'heatmap') {
        setViewType('points');
        setMenuAlignment('points');
      } else {
        setFocusedTranscript(clickedName);
        setViewType('heatmap');
        setMenuAlignment('heatmap');
      }
    },
    [
      focusedTranscript,
      viewType,
      handlePairedTranscriptToggle,
      setViewType,
      setMenuAlignment,
      setFocusedTranscript,
    ],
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

  // --- LAYERS ---
  const layers = useMemo(() => {
    if (!isAvailable || !visible) return [];

    // Counts and scores modes draw nothing on the transcript canvas — the cell
    // polygons are colored by expression on the cells layer instead.
    if (viewType === 'counts' || viewType === 'scores') return [];

    if (viewType === 'heatmap') {
      if (!transcriptsData || Object.keys(transcriptsData).length === 0) return [];
      const primaryGene = focusedTranscript || selection[0]?.label;
      if (!primaryGene || !transcriptsData[primaryGene]) return [];

      const { transcriptPositions } = transcriptsData[primaryGene];
      const pointCount = transcriptPositions.length / 2;

      return [
        new HeatmapLayer({
          id: 'transcript-grid-layer',
          data: { length: pointCount },
          visible: visible,
          getPosition: (_: any, { index }: { index: number }) => [
            transcriptPositions[index * 2],
            transcriptPositions[index * 2 + 1],
          ],
          debounceTimeout: 1000,
          aggregationMode: 'SUM',
          weightsTextureSize: 512,
          radiusPixels: heatmapGridSize,
          colorRange: [
            [68, 1, 84, Math.round(255 * heatmapOpacity)],
            [62, 74, 137, Math.round(255 * heatmapOpacity)],
            [38, 130, 142, Math.round(255 * heatmapOpacity)],
            [39, 176, 105, Math.round(255 * heatmapOpacity)],
            [224, 227, 30, Math.round(255 * heatmapOpacity)],
          ],
          pickable: false,
          updateTriggers: {
            getFillColor: [heatmapOpacity],
            cellSize: [heatmapGridSize],
            getPosition: [transcriptPositions, focusedTranscript],
          },
        }),
      ];
    } else if (viewType === 'paired') {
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
      if (!transcriptsData || Object.keys(transcriptsData).length === 0) return [];

      return selection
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
            data: { length: pointCount },
            visible: visible,
            getPosition: (_: any, { index }: { index: number }) => [
              transcriptPositions[index * 2],
              transcriptPositions[index * 2 + 1],
            ],
            getFillColor: color as [number, number, number],
            filled: true,
            radiusScale: pointSize,
            radiusMinPixels: 0.3,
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
    colorMap,
    focusedTranscript,
    pairedTranscripts,
    pairedData,
    blendedHeatmapUpperBound,
    blendedHeatmapColors,
    transcriptColorOverrides,
  ]);

  // --- Transcripts sidebar panel (see ui/TranscriptsLayerMenu) ---
  const renderControls = () => (
    <TranscriptsLayerMenu
      isAvailable={isAvailable}
      viewType={viewType}
      isCountsMode={isCountsMode}
      isScoresMode={isScoresMode}
      transcriptNames={transcriptNames}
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
      pairedTranscripts={pairedTranscripts}
      pairedData={pairedData}
      handlePairedTranscriptToggle={handlePairedTranscriptToggle}
      focusedTranscript={focusedTranscript}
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
      scoreRange={scoreRange}
      scoreMissing={scoreMissing}
      setScoreMissing={setScoreMissing}
      handleCalculateScore={handleCalculateScore}
      handleResetWeights={handleResetWeights}
      showBulkWeights={showBulkWeights}
      setShowBulkWeights={setShowBulkWeights}
      pasteWeightsText={pasteWeightsText}
      setPasteWeightsText={setPasteWeightsText}
      applyPastedWeights={applyPastedWeights}
      heatmapCountRange={heatmapCountRange}
    />
  );

  // --- Transcripts settings panel (see ui/TranscriptsLayerMenu) ---
  const renderSettings = () => (
    <TranscriptsLayerSettings
      isAvailable={isAvailable}
      selection={selection}
      isCountsMode={isCountsMode}
      isScoresMode={isScoresMode}
      dismissedAlerts={dismissedAlerts}
      dismissAlert={dismissAlert}
      setViewType={setViewType}
      heatmapOpacity={heatmapOpacity}
      setHeatmapOpacity={setHeatmapOpacity}
      heatmapGridSize={heatmapGridSize}
      setHeatmapGridSize={setHeatmapGridSize}
      pointSize={pointSize}
      setPointSize={setPointSize}
      maxPoints={maxPoints}
      setMaxPoints={setMaxPoints}
      heatmapCountRange={heatmapCountRange}
      menuAlignment={menuAlignment}
      handleMenuChange={handleMenuChange}
      qScoreThreshold={qScoreThreshold}
      setQScoreThreshold={setQScoreThreshold}
      blendedHeatmapUpperBound={blendedHeatmapUpperBound}
      handleBlendedHeatmapUpperBoundChange={handleBlendedHeatmapUpperBoundChange}
      pairedTranscripts={pairedTranscripts}
    />
  );

  const viewerSnapshot = useMemo<TranscriptsViewerSnapshot>(
    () => ({
      available: isAvailable,
      geneCount: transcriptNames.length,
      selectedGeneCount: selection.length,
      selectedGenes: selection.slice(0, 100).map((item) => item.label),
      selectedGenesTruncated: selection.length > 100,
      viewType: viewType as TranscriptsViewType,
      focusedGene: focusedTranscript,
      pairedGenes: pairedTranscripts,
      weights: geneWeights,
      zScore: useZScore,
      pointSize,
      maxPoints,
      qScore: qScoreThreshold,
      heatmapOpacity,
      gridSize: heatmapGridSize,
      blendedUpperBound: blendedHeatmapUpperBound,
      loading: namesLoading || dataLoading || expressionLoading,
      scoreStatus: scoreCalculating ? 'calculating' : scoreValues ? 'ready' : 'idle',
    }),
    [
      blendedHeatmapUpperBound,
      dataLoading,
      expressionLoading,
      focusedTranscript,
      geneWeights,
      heatmapGridSize,
      heatmapOpacity,
      isAvailable,
      maxPoints,
      namesLoading,
      pairedTranscripts,
      pointSize,
      qScoreThreshold,
      scoreCalculating,
      scoreValues,
      selection,
      transcriptNames.length,
      useZScore,
      viewType,
    ],
  );

  const viewerAdapter = useMemo<ViewerSliceAdapter<TranscriptsViewerSnapshot>>(() => {
    const accepts = (action: ViewerAction) => action.type.startsWith('transcripts.');
    const resolveGene = (name: string) => resolveUniqueName(name, transcriptNames, 'Gene');
    const currentGenes = selection.map((item) => item.label);
    const requireAvailable = () => {
      if (!selectedDatasetUUID || !isAvailable || transcriptNames.length === 0) {
        throw new ViewerInvariantError(
          'transcripts_not_ready',
          'The transcript gene panel is not available yet.',
        );
      }
    };
    const normalizeConfig = (action: Extract<ViewerAction, { type: 'transcripts.configure' }>) => {
      const genes = action.genes?.map(resolveGene) ?? currentGenes;
      const geneSet = new Set(genes);
      if (geneSet.size !== genes.length) {
        throw new ViewerInvariantError(
          'duplicate_gene',
          'The transcript selection resolves to duplicate genes.',
        );
      }
      const nextViewType = action.viewType ?? (viewType as TranscriptsViewType);
      const requestedFocus = action.focusedGene === null ? null : action.focusedGene;
      let focused =
        requestedFocus !== undefined
          ? requestedFocus === null
            ? null
            : resolveGene(requestedFocus)
          : focusedTranscript;
      if (focused !== null && !geneSet.has(focused)) {
        if (action.focusedGene !== undefined) {
          throw new ViewerInvariantError(
            'focused_gene_not_selected',
            `Focused gene “${focused}” must also be selected.`,
          );
        }
        focused = genes[0] ?? null;
      }
      // The selection-sync effect establishes this same invariant. Set it in
      // the action transaction so React does not publish a second, apparently
      // external viewer revision after the controller has returned its receipt.
      if (!focused && genes.length > 0) {
        focused = genes[0] ?? null;
      }

      const pair = (action.pairedGenes?.map(resolveGene) ?? pairedTranscripts).filter((gene) =>
        geneSet.has(gene),
      );
      if (action.pairedGenes && pair.length !== 2) {
        throw new ViewerInvariantError(
          'paired_gene_not_selected',
          'Both paired genes must also be selected.',
        );
      }
      const normalizedWeights: Record<string, number> = {};
      Object.entries(action.weights ?? geneWeights).forEach(([rawGene, weight]) => {
        const gene = resolveGene(rawGene);
        if (!Number.isFinite(weight) || weight <= 0) {
          throw new ViewerInvariantError(
            'invalid_score_weight',
            `Gene-score weight for “${gene}” must be a finite number greater than zero.`,
          );
        }
        if (!geneSet.has(gene)) {
          if (action.weights !== undefined) {
            throw new ViewerInvariantError(
              'weight_gene_not_selected',
              `Weighted gene “${gene}” must also be selected.`,
            );
          }
          return;
        }
        if (Object.hasOwn(normalizedWeights, gene)) {
          throw new ViewerInvariantError(
            'duplicate_weight',
            `Multiple weight entries resolve to gene “${gene}”.`,
          );
        }
        normalizedWeights[gene] = weight;
      });
      if (action.calculateScore && nextViewType !== 'scores') {
        throw new ViewerInvariantError(
          'score_mode_required',
          'A requested gene-score calculation must use scores view.',
        );
      }
      const nextZScore = action.zScore ?? useZScore;
      const calculateScore = scoreConfigurationRequiresCalculation({
        requested: action.calculateScore === true,
        nextViewType,
        currentViewType: viewType,
        hasScore: scoreValues !== null,
        nextInputKey: scoreInputKey(selectedDatasetUUID, genes, normalizedWeights, nextZScore),
        currentInputKey: scoreInputKey(selectedDatasetUUID, currentGenes, geneWeights, useZScore),
      });
      if (calculateScore) requireAssistantScoreGeneCount(genes);
      return {
        genes,
        viewType: nextViewType,
        focused,
        pair,
        weights: normalizedWeights,
        zScore: nextZScore,
        pointSize: action.pointSize ?? pointSize,
        maxPoints: action.maxPoints ?? maxPoints,
        qScore: action.qScore ?? qScoreThreshold,
        heatmapOpacity: action.heatmapOpacity ?? heatmapOpacity,
        gridSize: action.gridSize ?? heatmapGridSize,
        blendedUpperBound: action.blendedUpperBound ?? blendedHeatmapUpperBound,
        calculateScore,
      };
    };
    const selectedItems = (genes: readonly string[]) =>
      genes.map((gene) => ({ label: gene, value: transcriptNames.indexOf(gene) }));
    const sameList = (a: readonly string[], b: readonly string[]) =>
      a.length === b.length && a.every((value, index) => value === b[index]);
    const sameRecord = (a: Record<string, number>, b: Record<string, number>) => {
      const aKeys = Object.keys(a);
      const bKeys = Object.keys(b);
      return (
        aKeys.length === bKeys.length &&
        aKeys.every((key) => Object.hasOwn(b, key) && a[key] === b[key])
      );
    };
    const applyConfig = (config: ReturnType<typeof normalizeConfig>) => {
      setSelection(selectedItems(config.genes));
      setViewType(config.viewType);
      setMenuAlignment(config.viewType);
      setFocusedTranscript(config.focused);
      setPairedTranscripts(config.pair);
      setGeneWeights(config.weights);
      setUseZScore(config.zScore);
      setPointSize(config.pointSize);
      setMaxPoints(config.maxPoints);
      setQScoreThreshold(config.qScore);
      setHeatmapOpacity(config.heatmapOpacity);
      setHeatmapGridSize(config.gridSize);
      setBlendedHeatmapUpperBound(config.blendedUpperBound);
    };

    return {
      snapshot: viewerSnapshot,
      revisionKey: JSON.stringify([
        currentGenes,
        viewType,
        focusedTranscript,
        pairedTranscripts,
        geneWeights,
        useZScore,
        pointSize,
        maxPoints,
        qScoreThreshold,
        heatmapOpacity,
        heatmapGridSize,
        blendedHeatmapUpperBound,
        scoreResultRevision,
      ]),
      accepts,
      wouldChange(action) {
        if (!accepts(action)) return false;
        requireAvailable();
        if (action.type === 'transcripts.calculate_score') {
          if (viewType !== 'scores' || selection.length < 2) {
            throw new ViewerInvariantError(
              'score_mode_required',
              'Enter scores mode with at least two genes before calculating a score.',
            );
          }
          requireAssistantScoreGeneCount(currentGenes);
          if (scoreCalculating) {
            throw new ViewerInvariantError(
              'score_in_progress',
              'A gene score is already being calculated.',
            );
          }
          return true;
        }
        if (action.type !== 'transcripts.configure') return false;
        const next = normalizeConfig(action);
        return (
          !sameList(next.genes, currentGenes) ||
          next.viewType !== viewType ||
          next.focused !== focusedTranscript ||
          !sameList(next.pair, pairedTranscripts) ||
          !sameRecord(next.weights, geneWeights) ||
          next.zScore !== useZScore ||
          next.pointSize !== pointSize ||
          next.maxPoints !== maxPoints ||
          next.qScore !== qScoreThreshold ||
          next.heatmapOpacity !== heatmapOpacity ||
          next.gridSize !== heatmapGridSize ||
          next.blendedUpperBound !== blendedHeatmapUpperBound ||
          next.calculateScore
        );
      },
      async apply(action) {
        if (action.type === 'transcripts.calculate_score') {
          if (!selectedDatasetUUID) {
            throw new ViewerInvariantError(
              'transcripts_not_ready',
              'The transcript gene panel is not available yet.',
            );
          }
          requireAssistantScoreGeneCount(currentGenes);
          setScoreValues(null);
          setScoreRange(null);
          setScoreMissing([]);
          const result = await calculateScore({
            datasetUuid: selectedDatasetUUID,
            genes: currentGenes,
            weights: geneWeights,
            zScore: useZScore,
          });
          commitScore(result);
          return { changed: true };
        }
        if (action.type !== 'transcripts.configure') return { changed: false };
        const next = normalizeConfig(action);
        const before = {
          genes: currentGenes,
          viewType: viewType as TranscriptsViewType,
          focused: focusedTranscript,
          pair: pairedTranscripts,
          weights: geneWeights,
          zScore: useZScore,
          pointSize,
          maxPoints,
          qScore: qScoreThreshold,
          heatmapOpacity,
          gridSize: heatmapGridSize,
          blendedUpperBound: blendedHeatmapUpperBound,
          calculateScore: false,
        };
        const nextScoreInputKey = scoreInputKey(
          selectedDatasetUUID,
          next.genes,
          next.weights,
          next.zScore,
        );
        const currentScoreInputKey = scoreInputKey(
          selectedDatasetUUID,
          currentGenes,
          geneWeights,
          useZScore,
        );
        if (next.calculateScore && !selectedDatasetUUID) {
          throw new ViewerInvariantError(
            'transcripts_not_ready',
            'The transcript gene panel is not available yet.',
          );
        }
        const result = next.calculateScore
          ? await calculateScore({
              datasetUuid: selectedDatasetUUID!,
              genes: next.genes,
              weights: next.weights,
              zScore: next.zScore,
            })
          : null;

        // applyConfig replaces selection/weight containers even when their values
        // are equal, so preserve a valid score across those referential changes.
        if (result || (scoreValues !== null && nextScoreInputKey === currentScoreInputKey)) {
          scoreCommitInputRef.current = nextScoreInputKey;
        }
        applyConfig(next);
        if (result) commitScore(result);
        const undoable = transcriptConfigurationSupportsUndo({
          calculatesScore: next.calculateScore,
          currentViewType: before.viewType,
          nextViewType: next.viewType,
          previousGeneCount: before.genes.length,
          previousWeightCount: Object.keys(before.weights).length,
        });
        return {
          changed: true,
          ...(undoable ? { undo: () => applyConfig(before) } : {}),
        };
      },
      searchCapabilities(query) {
        return query.kind === 'genes'
          ? boundedSearch('genes', transcriptNames, query.query, query.limit)
          : null;
      },
    };
  }, [
    blendedHeatmapUpperBound,
    focusedTranscript,
    geneWeights,
    calculateScore,
    commitScore,
    heatmapGridSize,
    heatmapOpacity,
    isAvailable,
    maxPoints,
    pairedTranscripts,
    pointSize,
    qScoreThreshold,
    scoreCalculating,
    scoreResultRevision,
    scoreValues,
    selectedDatasetUUID,
    selection,
    setBlendedHeatmapUpperBound,
    setFocusedTranscript,
    setGeneWeights,
    setHeatmapGridSize,
    setHeatmapOpacity,
    setMaxPoints,
    setMenuAlignment,
    setPairedTranscripts,
    setPointSize,
    setQScoreThreshold,
    setSelection,
    setUseZScore,
    setViewType,
    transcriptNames,
    useZScore,
    viewType,
    viewerSnapshot,
  ]);

  return {
    layers,
    renderControls,
    renderSettings,
    isAvailable,
    selection,
    countRange: heatmapCountRange,
    viewType,
    colorMap,
    isLoading: namesLoading || dataLoading,
    pairedTranscripts,
    shareSlice,
    // Expression overlay, consumed by App → useCellsLayer to color the cell
    // polygons. Sourced from "counts" (single focused gene) or "scores" (computed
    // weighted-average across selected genes); both feed the same viridis overlay.
    expressionActive: isCountsMode || (isScoresMode && scoreValues != null),
    expressionGene: isScoresMode ? 'Gene score' : focusedTranscript,
    expressionValues: isScoresMode ? scoreValues : expressionValues,
    expressionRange: isScoresMode ? scoreRange : expressionRange,
    exitCountsMode,
    viewerAdapter,
  };
};
