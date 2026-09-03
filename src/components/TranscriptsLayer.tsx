import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Box,
  Typography,
  FormControl,
  Autocomplete,
  TextField,
  Tooltip,
  Checkbox,
  Alert,
  Button,
  IconButton,
  Link,
  ToggleButton,
  ToggleButtonGroup,
  FormControlLabel,
  FormLabel,
  Radio,
  RadioGroup,
} from '@mui/material';
import { ScatterplotLayer, SolidPolygonLayer } from '@deck.gl/layers';
import { HeatmapLayer } from '@deck.gl/aggregation-layers';

import type { TranscriptsDropdownSelectionType } from '../config/types';

import { ROOT_URL, TRANSCRIPT_COLORS, omeTiffScaleFactor } from '../config/constants';

import { ColorSwatchPicker } from './ColorSwatchPicker';
import { useTranscriptsData, useCellExpressionData, loadCellScores } from './dataLoaders';
import ContinuousColorBar from '../ui/ContinuousColorBar';
import {
  makeBlendedHeatmapPolygons,
  generateBlendedHeatmapColors,
  getTranscriptCounts,
} from './BlendedHeatmap';
import CustomLoadingCircle from '../ui/Loading';
import ViewTranscriptsAsToggle, { TranscriptHeatmapColorBar } from '../ui/TranscriptsLayerMenu';
import { Icon as IconifyIcon } from '@iconify/react';
import { parseTranscriptsSlice, type ShareSlice } from '../utils/shareState';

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
          `${ROOT_URL}/${selectedDatasetUUID}-spatial-viz.zarr/transformed_transcripts.zarr/positions/.zattrs`,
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
    setScoreValues(null);
    setScoreRange(null);
    setScoreMissing([]);
  }, [selection, geneWeights, useZScore, selectedDatasetUUID]);

  const handleCalculateScore = useCallback(() => {
    if (!selectedDatasetUUID || selection.length < 2) return;
    const genes = selection.map((s) => s.label);
    setScoreCalculating(true);
    loadCellScores(ROOT_URL, selectedDatasetUUID, genes, geneWeights, useZScore)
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
  }, [selectedDatasetUUID, selection, geneWeights, useZScore]);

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

  // --- RENDER CONTROLS ---
  const renderControls = () => {
    if (!isAvailable) return null;

    const isPairedMode = viewType === 'paired';
    const pairCount = pairedTranscripts.length;
    const hasSelection = selection.length > 0;

    return (
      <Box sx={{ p: 1 }}>
        <Box sx={{ mb: 2 }}>
          <FormControl fullWidth size="small">
            <Autocomplete
              multiple
              options={transcriptNames.map((name, idx) => ({ label: name, value: idx }))}
              value={selection}
              onChange={(_, newValue) => setSelection(newValue)}
              getOptionLabel={(option) => option.label}
              isOptionEqualToValue={(option, value) => option.value === value.value}
              renderInput={(params) => (
                <TextField
                  {...params}
                  label="Genes"
                  variant="outlined"
                  disabled={namesLoading}
                  placeholder="Select or paste genes"
                  // Paste a delimited list to add every gene that matches the panel
                  // at once. Handles commas / semicolons / whitespace / newlines as
                  // well as Python-style quoted lists, e.g. "AIM2", "MS4A1" or
                  // ['AIM2', 'MS4A1']. A single bare token with no delimiter/quote
                  // falls through to normal paste-to-filter.
                  onPaste={(e) => {
                    const text = e.clipboardData.getData('text');
                    if (!text || !/[\s,;'"[\]]/.test(text)) return;
                    e.preventDefault();
                    // strip surrounding quotes/brackets/parens from each token
                    const tokens = text
                      .split(/[\s,;]+/)
                      .map((t) => t.replace(/^["'[\]()]+|["'[\]()]+$/g, '').trim())
                      .filter(Boolean);
                    if (tokens.length === 0) return;
                    const byLower = new Map<string, number>();
                    transcriptNames.forEach((n, i) => {
                      byLower.set(n.toLowerCase(), i);
                    });
                    const notFound: string[] = [];
                    const seenMissing = new Set<string>();
                    setSelection((prev) => {
                      const next = [...prev];
                      const have = new Set(next.map((s) => s.value));
                      for (const tok of tokens) {
                        const idx = byLower.get(tok.toLowerCase());
                        if (idx === undefined) {
                          const key = tok.toLowerCase();
                          if (!seenMissing.has(key)) {
                            seenMissing.add(key);
                            notFound.push(tok);
                          }
                        } else if (!have.has(idx)) {
                          next.push({ label: transcriptNames[idx], value: idx });
                          have.add(idx);
                        }
                      }
                      return next;
                    });
                    setPasteNotFound(notFound);
                  }}
                />
              )}
              disabled={namesLoading}
              fullWidth
              size="small"
            />
          </FormControl>

          {/* Notice listing pasted genes not in the panel; persists until closed. */}
          {pasteNotFound.length > 0 && (
            <Alert severity="warning" onClose={() => setPasteNotFound([])} sx={{ mt: 1, py: 0 }}>
              {pasteNotFound.length === 1
                ? `1 gene not in this panel: ${pasteNotFound[0]}`
                : `${pasteNotFound.length} genes not in this panel: ${pasteNotFound.join(', ')}`}
            </Alert>
          )}
        </Box>

        {!hasSelection ? (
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
            <IconifyIcon icon="material-symbols-light:genetics" width={40} height={40} />
            <Typography variant="body2" sx={{ mt: 1 }}>
              Select or paste genes above to view transcripts
            </Typography>
          </Box>
        ) : (
          <>
            <Box sx={{ mb: 2 }}>
              <Box sx={{ display: 'flex', alignItems: 'center', mb: 0.5 }}>
                <Typography variant="body2" color="text.secondary">
                  View transcripts as:
                </Typography>
                {(viewType === 'heatmap' || isPairedMode || isCountsMode || isScoresMode) && (
                  <Tooltip title={showModeHelp ? 'Hide info' : 'About this view'} arrow>
                    <IconButton
                      size="small"
                      onClick={() => setShowModeHelp((v) => !v)}
                      color={showModeHelp ? 'primary' : 'default'}
                      aria-label={showModeHelp ? 'Hide info about this view' : 'About this view'}
                      aria-pressed={showModeHelp}
                      sx={{ ml: 0.5, p: 0.25 }}
                    >
                      <IconifyIcon icon="mdi:information-outline" width={16} height={16} />
                    </IconButton>
                  </Tooltip>
                )}
              </Box>
              <ToggleButtonGroup
                color="primary"
                value={menuAlignment}
                exclusive
                onChange={handleMenuChange}
                aria-label="View transcripts as"
                size="small"
                fullWidth
                sx={{
                  '& .MuiToggleButton-root': {
                    fontSize: '0.7rem',
                    textTransform: 'none',
                    py: 0.5,
                    flex: 1,
                  },
                }}
              >
                <ToggleButton value="points">Points</ToggleButton>
                <ToggleButton value="heatmap">Heatmap</ToggleButton>
                <ToggleButton value="paired">Paired</ToggleButton>
                <ToggleButton value="counts">Counts</ToggleButton>
                <ToggleButton value="scores">Scores</ToggleButton>
              </ToggleButtonGroup>
            </Box>

            {/* Mode-specific help notice, revealed by the info button above. */}
            {showModeHelp &&
              (isPairedMode || viewType === 'heatmap' || isCountsMode || isScoresMode) && (
                <Alert severity="info" onClose={() => setShowModeHelp(false)} sx={{ mb: 1, py: 0 }}>
                  {isPairedMode
                    ? 'The paired heatmap bins and normalizes counts for each gene to show overlaping regions of high expression. Increasing the bin size or decreasing the upper bound in the settings may help visualize weaker signals.'
                    : viewType === 'heatmap'
                      ? 'The heatmap aggregates counts in real-time to show local transcript density based on the current view.'
                      : isScoresMode
                        ? "Cell polygons are colored by a per-cell gene score: the weighted mean of the selected genes' expression (or Z scores). Adjust each gene's weight below, then click Calculate."
                        : "Cell polygons are colored by the selected gene's per-cell expression. Adjust opacity / outline / resolution in the Cells layer settings."}
                </Alert>
              )}
            {/* Paired selection status stays visible (it's live feedback, not help). */}
            {isPairedMode && !dismissedAlerts.paired && (
              <Alert
                severity={pairCount === 2 ? 'success' : 'warning'}
                onClose={() => dismissAlert('paired')}
                sx={{ mb: 1, py: 0, alignItems: 'center' }}
              >
                {pairCount === 2 ? '2 genes selected.' : 'Select 2 genes to view paired heatmap.'}
              </Alert>
            )}

            <Box sx={{ display: 'flex', alignItems: 'center', mt: 0 }}>
              <Typography variant="body2" sx={{ fontWeight: 'bold' }}>
                Total transcripts:{' '}
                {selection
                  .reduce((sum, sel) => {
                    const info = transcriptsData?.[sel.label];
                    return sum + (info ? info.transcriptPositions.length / 2 : 0);
                  }, 0)
                  .toLocaleString()}
              </Typography>
            </Box>

            {isScoresMode && (
              <Box
                sx={{
                  mt: 1,
                  mb: 1.5,
                  p: 1,
                  border: '1px solid',
                  borderColor: 'divider',
                  borderRadius: 1,
                }}
              >
                <FormControl>
                  <FormLabel sx={{ fontSize: '0.8rem', mb: 0.25 }}>Score genes as</FormLabel>
                  <RadioGroup
                    value={useZScore ? 'zscore' : 'expression'}
                    onChange={(e) => setUseZScore(e.target.value === 'zscore')}
                  >
                    <FormControlLabel
                      value="expression"
                      control={<Radio size="small" sx={{ py: 0.25 }} />}
                      label={
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                          <Typography variant="body2">Weighted mean of expression</Typography>
                          <Tooltip
                            arrow
                            title="Each cell's score is the weighted mean of the selected genes' expression. Weights default to 1.0 (a simple average); adjust them per gene below."
                          >
                            <Box sx={{ display: 'flex', color: 'text.secondary' }}>
                              <IconifyIcon icon="mdi:information-outline" width={16} height={16} />
                            </Box>
                          </Tooltip>
                        </Box>
                      }
                    />
                    <FormControlLabel
                      value="zscore"
                      control={<Radio size="small" sx={{ py: 0.25 }} />}
                      label={
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                          <Typography variant="body2">Weighted mean of Z scores</Typography>
                          <Tooltip
                            arrow
                            title="Each gene is first standardized across all cells (subtract its mean, divide by its standard deviation), then the weighted mean is taken. This lets genes on different expression scales contribute comparably. Weights default to 1.0; adjust them per gene below."
                          >
                            <Box sx={{ display: 'flex', color: 'text.secondary' }}>
                              <IconifyIcon icon="mdi:information-outline" width={16} height={16} />
                            </Box>
                          </Tooltip>
                        </Box>
                      }
                    />
                  </RadioGroup>
                </FormControl>
              </Box>
            )}

            <Box sx={{ mb: 2 }}>
              {selection.map((selected) => {
                const name = selected.label;
                const info = transcriptsData?.[name];

                // Check pairedData loading state
                const isPolygonLoading =
                  isPairedMode && pairedTranscripts.includes(name) && !pairedData[name];
                const isPointLoading = !isPairedMode && !info;
                const isLoading = isPolygonLoading || isPointLoading;

                const color = transcriptColorOverrides[name] || colorMap[name] || [128, 128, 128];

                const isHeatmapMode = viewType === 'heatmap';
                // Heatmap and counts are both single-gene "focused" modes — they
                // share the focus highlight / click-to-show legend behavior.
                const isSingleGeneMode = isHeatmapMode || isCountsMode;
                const isFocused = focusedTranscript === name;

                const isSelectedInPair = pairedTranscripts.includes(name);
                const isPairDisabled = isPairedMode && pairCount >= 2 && !isSelectedInPair;

                let isGreyedOut = false;
                if (isSingleGeneMode) {
                  isGreyedOut = !isFocused;
                } else if (isPairedMode) {
                  isGreyedOut = isPairDisabled;
                }

                const countsInfoText = !info
                  ? name
                  : info.isDownsampled
                    ? `${name} (${info.nDownsampledTranscripts.toLocaleString()} / ${info.nTotalTranscripts.toLocaleString()})`
                    : `${name} (${info.nTotalTranscripts.toLocaleString()})`;

                return (
                  <Box
                    key={name}
                    onClick={() => !isPairDisabled && handleTranscriptClick(name)}
                    sx={{
                      display: 'flex',
                      alignItems: 'center',
                      // Scores mode shows a labelled "Weight" input that is taller
                      // than a plain row, so give those rows more breathing room to
                      // avoid vertical overlap; keep other modes compact.
                      mb: isScoresMode ? 1.5 : 0.25,
                      cursor: isScoresMode ? 'default' : isPairDisabled ? 'not-allowed' : 'pointer',
                      p: '0px 8px',
                      borderRadius: '4px',
                      backgroundColor:
                        isFocused && isSingleGeneMode ? 'rgba(144, 202, 249, 0.1)' : 'transparent',
                      '&:hover': {
                        backgroundColor:
                          isPairDisabled || isScoresMode ? 'transparent' : 'action.hover',
                      },
                    }}
                  >
                    {/* --- CHANGED: The Interactive Picker --- */}
                    {/* I kept a wrapper Box to preserve your specific blue border focus logic from the original design */}
                    <Box
                      sx={{
                        display: 'flex',
                        alignItems: 'center',
                        border:
                          isFocused && isSingleGeneMode
                            ? '2px solid #90caf9'
                            : '2px solid transparent',
                        borderRadius: '12px',
                        pl: '2px', // slight padding to balance the border
                      }}
                    >
                      <ColorSwatchPicker
                        color={color}
                        disabled={isGreyedOut}
                        onColorChange={(newRgb) => {
                          setTranscriptColorOverrides((prev) => ({
                            ...prev,
                            [name]: newRgb,
                          }));
                        }}
                      />
                    </Box>

                    <Typography
                      variant="body2"
                      sx={{
                        color: isGreyedOut ? 'text.disabled' : 'text.primary',
                        opacity: isGreyedOut ? 0.5 : 1,
                        fontWeight: isFocused && isSingleGeneMode ? 600 : 400,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 0.5,
                        flexGrow: 1,
                        fontSize: '0.75rem',
                        lineHeight: 1.2,
                      }}
                    >
                      {isLoading ? (
                        <Box sx={{ display: 'flex', alignItems: 'center' }}>
                          {name} (<CustomLoadingCircle size={12} text="Loading..." />)
                        </Box>
                      ) : (
                        <Box
                          sx={{ display: 'flex', alignItems: 'center', gap: 0.5, width: '100%' }}
                        >
                          <span>{countsInfoText}</span>

                          {info?.isDownsampled && (
                            <Tooltip
                              title="Downsampled for performance. Click to view heatmap."
                              arrow
                              placement="right"
                            >
                              <IconifyIcon
                                icon="material-symbols-light:info-outline-rounded"
                                width={20}
                                height={20}
                                style={{ color: isGreyedOut ? '#ccc' : '#90caf9' }}
                              />
                            </Tooltip>
                          )}

                          {isSingleGeneMode && isFocused && (
                            <Typography
                              component="span"
                              sx={{
                                fontStyle: 'italic',
                                color: '#90caf9',
                                fontSize: '0.75rem',
                                ml: 0.5,
                              }}
                            >
                              {isCountsMode ? '— Expression view' : '— Heatmap view'}
                            </Typography>
                          )}

                          {isPairedMode && (
                            <Checkbox
                              size="small"
                              checked={isSelectedInPair}
                              disabled={isPairDisabled}
                              onClick={(e) => e.stopPropagation()}
                              onChange={() => handlePairedTranscriptToggle(name)}
                              sx={{ ml: 'auto', p: 0 }}
                            />
                          )}

                          {isScoresMode && (
                            <TextField
                              type="number"
                              size="small"
                              label="Weight"
                              value={weightDrafts[name] ?? String(geneWeights[name] ?? 1)}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => {
                                const raw = e.target.value;
                                setWeightDrafts((prev) => ({ ...prev, [name]: raw }));
                                const v = parseFloat(raw);
                                // commit only a valid number; leave geneWeights as-is while empty
                                if (raw !== '' && Number.isFinite(v)) {
                                  setGeneWeights((prev) => ({ ...prev, [name]: v }));
                                }
                              }}
                              onBlur={() => {
                                setWeightDrafts((prev) => {
                                  const next = { ...prev };
                                  delete next[name];
                                  return next;
                                });
                              }}
                              slotProps={{ htmlInput: { step: 0.1 } }}
                              sx={{ ml: 'auto', width: 90, '& input': { py: 0.5 } }}
                            />
                          )}
                        </Box>
                      )}
                    </Typography>
                  </Box>
                );
              })}
            </Box>

            {/* Legend + alert (settings live in the separate settings panel) */}
            {isCountsMode ? (
              <Box sx={{ mt: 2 }}>
                <Typography variant="body2" sx={{ mb: 1 }}>
                  {focusedTranscript
                    ? `${focusedTranscript} expression`
                    : 'Select a gene to color cells by expression'}
                </Typography>
                {expressionLoading ? (
                  <CustomLoadingCircle size={20} text="Loading expression..." />
                ) : expressionRange ? (
                  <Box sx={{ maxWidth: 260 }}>
                    <ContinuousColorBar range={expressionRange} />
                  </Box>
                ) : focusedTranscript && !dismissedAlerts.countsNoExpr ? (
                  <Alert severity="info" onClose={() => dismissAlert('countsNoExpr')}>
                    No per-cell gene expression found for this data set. Consider using the heat
                    map.
                  </Alert>
                ) : null}
              </Box>
            ) : isScoresMode ? (
              <Box sx={{ mt: 2 }}>
                {selection.length < 2 ? (
                  !dismissedAlerts.scoresSelect && (
                    <Alert severity="info" onClose={() => dismissAlert('scoresSelect')}>
                      Select 2+ genes to compute a per-cell gene score.
                    </Alert>
                  )
                ) : (
                  <>
                    <Box
                      sx={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                      }}
                    >
                      <Button
                        variant="contained"
                        size="small"
                        disabled={scoreCalculating}
                        onClick={handleCalculateScore}
                      >
                        {scoreCalculating ? 'Calculating gene scores…' : 'Calculate gene scores'}
                      </Button>
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
                        <Link
                          component="button"
                          variant="caption"
                          onClick={() => setShowBulkWeights((v) => !v)}
                        >
                          {showBulkWeights ? 'Hide bulk edit' : 'Bulk edit'}
                        </Link>
                        <Link component="button" variant="caption" onClick={handleResetWeights}>
                          Reset
                        </Link>
                      </Box>
                    </Box>
                    {showBulkWeights && (
                      <Box sx={{ display: 'flex', alignItems: 'center', mt: 1 }}>
                        <TextField
                          size="small"
                          placeholder="0.5, GeneA:0.5, GeneB=0.7"
                          fullWidth
                          value={pasteWeightsText}
                          onChange={(e) => setPasteWeightsText(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              applyPastedWeights(pasteWeightsText);
                              setPasteWeightsText('');
                            }
                          }}
                          slotProps={{
                            htmlInput: { style: { fontSize: '0.75rem', padding: '4px 8px' } },
                          }}
                        />
                        <Button
                          variant="contained"
                          size="small"
                          onClick={() => {
                            applyPastedWeights(pasteWeightsText);
                            setPasteWeightsText('');
                          }}
                          disabled={!pasteWeightsText.trim()}
                          sx={{ ml: 1, whiteSpace: 'nowrap' }}
                        >
                          Apply
                        </Button>
                      </Box>
                    )}
                    {scoreCalculating ? (
                      <Box sx={{ mt: 1 }}>
                        <CustomLoadingCircle size={20} text="Computing scores..." />
                      </Box>
                    ) : scoreRange ? (
                      <Box sx={{ mt: 1, maxWidth: 260 }}>
                        <Typography variant="body2" sx={{ mb: 1 }}>
                          Gene score
                        </Typography>
                        <ContinuousColorBar range={scoreRange} />
                      </Box>
                    ) : null}
                    {scoreMissing.length > 0 && (
                      <Alert severity="warning" sx={{ mt: 1 }} onClose={() => setScoreMissing([])}>
                        Not in the per-cell expression matrix (excluded from the score):{' '}
                        {scoreMissing.join(', ')}
                      </Alert>
                    )}
                  </>
                )}
              </Box>
            ) : (
              menuAlignment !== 'points' && (
                <TranscriptHeatmapColorBar
                  transcriptHeatmapCountRange={heatmapCountRange}
                  transcriptsMenuAlignment={menuAlignment}
                  pairedTranscripts={pairedTranscripts}
                />
              )
            )}
          </>
        )}
      </Box>
    );
  };

  // Settings (sliders + button groups) rendered in the separate settings panel.
  const renderSettings = () => {
    if (!isAvailable || selection.length === 0) return null;
    // Counts mode has no transcript-specific settings — the relevant controls
    // (polygon opacity / outline / resolution) live in the Cells layer settings.
    if (isCountsMode || isScoresMode) {
      if (dismissedAlerts.settingsInfo) return null;
      return (
        <Box sx={{ p: 1 }}>
          <Alert severity="info" onClose={() => dismissAlert('settingsInfo')}>
            {isScoresMode ? 'Scores' : 'Counts'} mode colors the cell polygons by expression. Adjust
            opacity, outline, and resolution in the Cells layer settings.
          </Alert>
        </Box>
      );
    }
    return (
      <Box sx={{ p: 1 }}>
        <ViewTranscriptsAsToggle
          setTranscriptsViewType={setViewType}
          heatmapOpacity={heatmapOpacity}
          setHeatmapOpacity={setHeatmapOpacity}
          heatmapGridSize={heatmapGridSize}
          setHeatmapGridSize={setHeatmapGridSize}
          transcriptPointSize={pointSize}
          setTranscriptPointSize={setPointSize}
          maxPointsPerTranscript={maxPoints}
          setMaxPointsPerTranscript={setMaxPoints}
          transcriptHeatmapCountRange={heatmapCountRange}
          transcriptsMenuAlignment={menuAlignment}
          handleTranscriptsMenuTypeChange={handleMenuChange}
          transcriptQualityScoreThreshold={qScoreThreshold}
          setTranscriptQualityScoreThreshold={setQScoreThreshold}
          blendedHeatmapUpperBound={blendedHeatmapUpperBound}
          handleBlendedHeatmapUpperBoundChange={handleBlendedHeatmapUpperBoundChange}
          pairedTranscripts={pairedTranscripts}
        />
      </Box>
    );
  };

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
  };
};
