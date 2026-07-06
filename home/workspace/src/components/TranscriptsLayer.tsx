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
  ToggleButton,
  ToggleButtonGroup
} from '@mui/material';
import { ScatterplotLayer, SolidPolygonLayer } from '@deck.gl/layers';
import { HeatmapLayer } from '@deck.gl/aggregation-layers';


import {
  TranscriptsDropdownSelectionType,
  TranscriptInfo
} from '../config/types';

import {
  ROOT_URL,
  TRANSCRIPT_COLORS,
  omeTiffScaleFactor,
} from '../config/constants';

import { ColorSwatchPicker } from './ColorSwatchPicker';
import { useTranscriptsData, useCellExpressionData } from './dataLoaders';
import ContinuousColorBar from '../ui/ContinuousColorBar';
import { makeBlendedHeatmapPolygons, generateBlendedHeatmapColors, getTranscriptCounts } from './BlendedHeatmap';
import CustomLoadingCircle from '../ui/Loading';
import ViewTranscriptsAsToggle, { TranscriptHeatmapColorBar } from '../ui/TranscriptsLayerMenu';
import ProportionBar from '../ui/ProportionBar';
import { Icon as IconifyIcon } from '@iconify/react';
import { parseTranscriptsSlice, type ShareSlice } from '../utils/shareState';


// --- CUSTOM HOOK: Persists state automatically by dataset UUID ---
function usePerDatasetState<T>(uuid: string | null, initialValue: T) {
  const [stateMap, setStateMap] = useState<Record<string, T>>({});
  const initRef = useRef(initialValue); // Cache initial value to prevent reference loops

  // Get current value from map, or fallback to the initial value
  const value = (uuid && stateMap[uuid] !== undefined) ? stateMap[uuid] : initRef.current;

  const setValue = useCallback((action: T | ((prev: T) => T)) => {
    if (!uuid) return;
    setStateMap(prevMap => {
      const prevVal = prevMap[uuid] !== undefined ? prevMap[uuid] : initRef.current;
      const nextVal = typeof action === 'function' ? (action as Function)(prevVal) : action;
      return { ...prevMap, [uuid]: nextVal };
    });
  }, [uuid]);

  return [value, setValue] as const;
}

// --- Helper: Persistent Colors ---
const usePersistentTranscriptColors = (
  selection: TranscriptsDropdownSelectionType,
  palette: number[][]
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
        const response = await fetch(`${ROOT_URL}/${selectedDatasetUUID}-spatial-viz.zarr/transcripts/positions/.zattrs`);

        if (response.status === 404) {
          if (isMounted) {
            setIsAvailable(false);
            setLoading(false);
          }
          return;
        }

        if (!response.ok) throw new Error('Network response was not ok');

        const attrs = await response.json();
        const geneNames = attrs['gene_names'] || [];

        if (isMounted) {
          setNames(geneNames);
          setIsAvailable(true);
        }
      } catch (err) {
        if (isMounted) {
          console.warn("Transcripts data not reachable:", err);
          setIsAvailable(false);
          setError("Failed to load transcripts");
        }
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    checkAvailability();

    return () => { isMounted = false; };
  }, [selectedDatasetUUID]);

  return { names, isAvailable, loading, error, selectedDatasetUUID };
};

// main hook for the transcripts layer
export const useTranscriptsLayer = (visible: boolean, selectedDatasetUUID: string | null, sharedValue?: unknown) => {
  const { names: transcriptNames, isAvailable, loading: namesLoading } = useTranscriptAvailability(selectedDatasetUUID);

  // --- CHANGED: Apply the per-dataset state hook ---
  const [selection, setSelection] = usePerDatasetState<TranscriptsDropdownSelectionType>(selectedDatasetUUID, []);
  const [pointSize, setPointSize] = usePerDatasetState<number>(selectedDatasetUUID, 1);
  const [maxPoints, setMaxPoints] = usePerDatasetState<number>(selectedDatasetUUID, 800000);
  const [viewType, setViewType] = usePerDatasetState<string>(selectedDatasetUUID, 'points');
  const [heatmapOpacity, setHeatmapOpacity] = usePerDatasetState<number>(selectedDatasetUUID, 0.8);
  const [heatmapGridSize, setHeatmapGridSize] = usePerDatasetState<number>(selectedDatasetUUID, 30);
  const [heatmapCountRange, setHeatmapCountRange] = usePerDatasetState<[number, number]>(selectedDatasetUUID, [0, 1]);
  const [qScoreThreshold, setQScoreThreshold] = usePerDatasetState<number>(selectedDatasetUUID, 30);
  const [menuAlignment, setMenuAlignment] = usePerDatasetState<string>(selectedDatasetUUID, 'points');
  const [focusedTranscript, setFocusedTranscript] = usePerDatasetState<string | null>(selectedDatasetUUID, null);

  const [transcriptColorOverrides, setTranscriptColorOverrides] = usePerDatasetState<Record<string, [number, number, number]>>(selectedDatasetUUID, {});

  // Genes from a pasted list that didn't match the panel — surfaced as an alert
  // below the gene picker that persists until the user dismisses it (or the next
  // paste replaces it). Not per-dataset, so clear it when the tissue changes.
  const [pasteNotFound, setPasteNotFound] = useState<string[]>([]);
  useEffect(() => {
    setPasteNotFound([]);
  }, [selectedDatasetUUID]);


  // Paired Mode State
  const [pairedTranscripts, setPairedTranscripts] = usePerDatasetState<string[]>(selectedDatasetUUID, []);
  const [blendedHeatmapUpperBound, setBlendedHeatmapUpperBound] = usePerDatasetState<number>(selectedDatasetUUID, 100);

  // Combined state to hold both polygons and counts (Cached specifically per dataset!)
  const [pairedData, setPairedData] = usePerDatasetState<Record<string, { polygons: Uint32Array, counts: Uint8Array }>>(selectedDatasetUUID, {});
  const [fetchingData, setFetchingData] = usePerDatasetState<Record<string, boolean>>(selectedDatasetUUID, {});

  const [blendedHeatmapColors, setBlendedHeatmapColors] = useState<Uint8Array>(new Uint8Array());

  // generate the blended heatmap colors
  useEffect(() => {
    setBlendedHeatmapColors(generateBlendedHeatmapColors(25, 25));
  }, []);

  // Update focusedTranscript when selection changes
  useEffect(() => {
    if (selection.length > 0 && (!focusedTranscript || !selection.find(s => s.label === focusedTranscript))) {
      setFocusedTranscript(selection[0].label);
    }
  }, [selection, focusedTranscript, setFocusedTranscript]);

  // Keep pairedTranscripts in sync with selection, and clean up cached data
  useEffect(() => {
    const currentSelectionNames = new Set(selection.map(s => s.label));

    setPairedTranscripts((prev) => {
      const validPaired = prev.filter(name => currentSelectionNames.has(name));
      if (validPaired.length !== prev.length) return validPaired;
      return prev;
    });

    // Cleanup unselected paired data to save memory
    setPairedData((prev) => {
      const next = { ...prev };
      let changed = false;
      Object.keys(next).forEach(k => {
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
        setFetchingData(prev => ({ ...prev, [geneName]: true }));

        // Fire both the polygon math AND the counts fetching at the same time
        Promise.all([
          makeBlendedHeatmapPolygons(ROOT_URL, geneName, heatmapGridSize, selectedDatasetUUID),
          getTranscriptCounts(ROOT_URL, geneName, blendedHeatmapUpperBound, 24, heatmapGridSize, selectedDatasetUUID)
        ])
          .then(([polygons, counts]) => {
            setPairedData(prev => ({ ...prev, [geneName]: { polygons, counts } }));
          })
          .catch((err) => {
            console.error(`Failed to load CSR data for ${geneName}:`, err);
          })
          .finally(() => {
            setFetchingData(prev => ({ ...prev, [geneName]: false }));
          });
      }
    });
  }, [viewType, pairedTranscripts, pairedData, fetchingData, heatmapGridSize, blendedHeatmapUpperBound, selectedDatasetUUID, setFetchingData, setPairedData]);


  // --- Shared-view restore (see utils/shareState.ts contract) ---
  // Once the gene names have loaded for THIS dataset, restore the shared gene
  // selection + view type (+ the 2 paired genes when paired), exactly once.
  // selection is set first so the prune effect above keeps the pair, and the
  // paired-data fetch effect above then runs. Genes no longer in the panel are
  // dropped. Guard flips synchronously so StrictMode's double-effect can't re-fire.
  const [shareDropped, setShareDropped] = useState<string[]>([]);
  const parsedTranscriptsShare = useMemo(() => parseTranscriptsSlice(sharedValue), [sharedValue]);
  const transcriptsRestoredRef = useRef(false);
  useEffect(() => {
    if (!parsedTranscriptsShare || transcriptsRestoredRef.current || !selectedDatasetUUID) return;
    if (!transcriptNames || transcriptNames.length === 0) return; // wait for the gene panel
    transcriptsRestoredRef.current = true;

    const resolved: { label: string; value: number }[] = [];
    const dropped = new Set<string>();
    parsedTranscriptsShare.genes.forEach(name => {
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
      const resolvedNames = new Set(resolved.map(r => r.label));
      const pair = parsedTranscriptsShare.paired.filter(p => resolvedNames.has(p));
      setPairedTranscripts(pair);
      parsedTranscriptsShare.paired.forEach(p => { if (!resolvedNames.has(p)) dropped.add(p); });
    }

    // focused heatmap gene — only if it resolved into the selection; otherwise the
    // selection-sync effect above defaults it to the first gene.
    if (parsedTranscriptsShare.focused && resolved.some(r => r.label === parsedTranscriptsShare.focused)) {
      setFocusedTranscript(parsedTranscriptsShare.focused);
    }

    if (parsedTranscriptsShare.pointSize !== undefined) setPointSize(parsedTranscriptsShare.pointSize);
    if (parsedTranscriptsShare.maxPoints !== undefined) setMaxPoints(parsedTranscriptsShare.maxPoints);
    if (parsedTranscriptsShare.qScore !== undefined) setQScoreThreshold(parsedTranscriptsShare.qScore);
    if (parsedTranscriptsShare.heatmapOpacity !== undefined) setHeatmapOpacity(parsedTranscriptsShare.heatmapOpacity);
    if (parsedTranscriptsShare.gridSize !== undefined) setHeatmapGridSize(parsedTranscriptsShare.gridSize);
    if (parsedTranscriptsShare.blendedUpperBound !== undefined) setBlendedHeatmapUpperBound(parsedTranscriptsShare.blendedUpperBound);
    if (parsedTranscriptsShare.colors) setTranscriptColorOverrides(parsedTranscriptsShare.colors);

    if (dropped.size > 0) setShareDropped(Array.from(dropped));
  }, [parsedTranscriptsShare, transcriptNames, selectedDatasetUUID, setSelection, setViewType, setMenuAlignment, setPairedTranscripts, setFocusedTranscript, setPointSize, setMaxPoints, setQScoreThreshold, setHeatmapOpacity, setHeatmapGridSize, setBlendedHeatmapUpperBound, setTranscriptColorOverrides]);

  // Serializes the gene selection (by label) + view type + the paired/focused
  // genes + all transcript display settings (point size, max points, Q-score
  // threshold, heatmap opacity/grid size, paired upper bound). Paired/focused/
  // color overrides are omitted when not applicable / empty.
  const serializeTranscriptsShare = useCallback(() => {
    const base: {
      genes: string[]; viewType: string;
      pointSize: number; maxPoints: number; qScore: number;
      heatmapOpacity: number; gridSize: number; blendedUpperBound: number;
      paired?: string[]; focused?: string; colors?: Record<string, [number, number, number]>;
    } = {
      genes: selection.map(s => s.label),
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
    return base;
  }, [selection, viewType, pointSize, maxPoints, qScoreThreshold, heatmapOpacity, heatmapGridSize, blendedHeatmapUpperBound, pairedTranscripts, focusedTranscript, transcriptColorOverrides]);
  const shareSlice: ShareSlice = useMemo(
    () => ({ key: 'transcripts', serialize: serializeTranscriptsShare, dropped: shareDropped }),
    [serializeTranscriptsShare, shareDropped]
  );


  const { transcriptsData, loading: dataLoading } = useTranscriptsData(
    ROOT_URL,
    selection,
    qScoreThreshold,
    maxPoints,
    omeTiffScaleFactor,
    selectedDatasetUUID
  );

  const colorMap = usePersistentTranscriptColors(selection, TRANSCRIPT_COLORS);

  // --- "VIEW AS COUNTS": per-cell expression overlay ---
  // When counts mode is active, fetch the focused gene's per-cell expression
  // (cells.X). App passes these into useCellsLayer, which colors the cell polygons
  // by viridis, overriding the annotation. Cleared when not in counts mode.
  const isCountsMode = viewType === 'counts';
  const { expressionValues, expressionRange, loading: expressionLoading } = useCellExpressionData(
    ROOT_URL,
    selectedDatasetUUID,
    isCountsMode ? focusedTranscript : null
  );

  // --- HANDLERS ---

  const handlePairedTranscriptToggle = useCallback((transcriptName: string) => {
    setPairedTranscripts((prev) => {
      if (prev.includes(transcriptName)) {
        return prev.filter((name) => name !== transcriptName);
      }
      if (prev.length < 2) {
        return [...prev, transcriptName];
      }
      return prev;
    });
  }, [setPairedTranscripts]);

  const handleBlendedHeatmapUpperBoundChange = React.useCallback(
    (event: Event | React.SyntheticEvent<Element, Event>, value: number | number[]) => {
      setBlendedHeatmapUpperBound(Array.isArray(value) ? value[0] : value);
    },
    [setBlendedHeatmapUpperBound]
  );

  const handleTranscriptClick = useCallback((clickedName: string) => {
    if (viewType === 'paired') {
      handlePairedTranscriptToggle(clickedName);
      return;
    }

    // Counts mode: clicking a gene focuses it (its expression colors the cells).
    if (viewType === 'counts') {
      setFocusedTranscript(clickedName);
      return;
    }

    if (focusedTranscript === clickedName && viewType === 'heatmap') {
      setViewType('points');
      setMenuAlignment('points');
    } else {
      setFocusedTranscript(clickedName);
      setViewType('heatmap');
      setMenuAlignment('heatmap');
    }
  }, [focusedTranscript, viewType, handlePairedTranscriptToggle, setViewType, setMenuAlignment, setFocusedTranscript]);

  const handleMenuChange = useCallback((event: React.MouseEvent<HTMLElement>, newAlignment: string) => {
    if (newAlignment !== null) {
      setMenuAlignment(newAlignment);
      setViewType(newAlignment);
    }
  }, [setMenuAlignment, setViewType]);

  // Leave counts mode, defaulting the transcripts view back to points. Called when
  // the user (re)selects a cell annotation so that the most recent of "counts" vs
  // "cell annotation" is what's plotted on the polygons. No-op outside counts mode.
  const exitCountsMode = useCallback(() => {
    setViewType(prev => (prev === 'counts' ? 'points' : prev));
    setMenuAlignment(prev => (prev === 'counts' ? 'points' : prev));
  }, [setViewType, setMenuAlignment]);

  // --- LAYERS ---
  const layers = useMemo(() => {
    if (!isAvailable || !visible) return [];

    // Counts mode draws nothing on the transcript canvas — the cell polygons are
    // colored by expression on the cells layer instead.
    if (viewType === 'counts') return [];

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
            transcriptPositions[index * 2 + 1]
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
            [224, 227, 30, Math.round(255 * heatmapOpacity)]
          ],
          pickable: false,
          updateTriggers: {
            getFillColor: [heatmapOpacity],
            cellSize: [heatmapGridSize],
            getPosition: [transcriptPositions, focusedTranscript]
          },
        })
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
          let polyChunk;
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
            opacity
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
              getPolygon: { value: new Float32Array(mergedPolygons), size: 2 }
            },
          },
          getFillColor: (_, { index }) => instanceColors[index],
          _normalize: false,
          extruded: false,
          filled: true,
          pickable: false,
          updateTriggers: {
            getFillColor: [heatmapOpacity, pairedTranscripts],
          }
        })
      ];

    } else {
      // POINTS LAYER
      if (!transcriptsData || Object.keys(transcriptsData).length === 0) return [];

      return selection.map((item) => {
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
            transcriptPositions[index * 2 + 1]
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
            getPosition: [transcriptPositions]
          }
        });
      }).filter(Boolean);
    }
  }, [
    isAvailable, visible, transcriptsData, selection, viewType,
    heatmapGridSize, heatmapOpacity, pointSize, colorMap, focusedTranscript,
    pairedTranscripts, pairedData, blendedHeatmapUpperBound, blendedHeatmapColors,
    transcriptColorOverrides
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
                      .map(t => t.replace(/^["'[\]()]+|["'[\]()]+$/g, '').trim())
                      .filter(Boolean);
                    if (tokens.length === 0) return;
                    const byLower = new Map<string, number>();
                    transcriptNames.forEach((n, i) => byLower.set(n.toLowerCase(), i));
                    const notFound: string[] = [];
                    const seenMissing = new Set<string>();
                    setSelection(prev => {
                      const next = [...prev];
                      const have = new Set(next.map(s => s.value));
                      for (const tok of tokens) {
                        const idx = byLower.get(tok.toLowerCase());
                        if (idx === undefined) {
                          const key = tok.toLowerCase();
                          if (!seenMissing.has(key)) { seenMissing.add(key); notFound.push(tok); }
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
            <Alert
              severity="warning"
              onClose={() => setPasteNotFound([])}
              sx={{ mt: 1, fontSize: '0.8125rem', py: 0 }}
            >
              {pasteNotFound.length === 1
                ? `1 gene not in this panel: ${pasteNotFound[0]}`
                : `${pasteNotFound.length} genes not in this panel: ${pasteNotFound.join(', ')}`}
            </Alert>
          )}
        </Box>

        {!hasSelection ? (
          <Box sx={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            py: 4,
            opacity: 0.6
          }}>
            <IconifyIcon icon="material-symbols-light:genetics" width={40} height={40} />
            <Typography variant="body2" sx={{ mt: 1 }}>
              Select or paste genes above to view transcripts
            </Typography>
          </Box>
        ) : (
          <>
            <Box sx={{ mb: 2 }}>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 0.5 }}>
                View transcripts as
              </Typography>
              <ToggleButtonGroup
                color="primary"
                value={menuAlignment}
                exclusive
                onChange={handleMenuChange}
                aria-label="View transcripts as"
                size="small"
                fullWidth
                sx={{ '& .MuiToggleButton-root': { fontSize: '0.7rem', textTransform: 'none', py: 0.5, flex: 1 } }}
              >
                <ToggleButton value="points">Points</ToggleButton>
                <ToggleButton value="heatmap">Heatmap</ToggleButton>
                <ToggleButton value="paired">Paired</ToggleButton>
                <ToggleButton value="counts">Counts</ToggleButton>
              </ToggleButtonGroup>
            </Box>

              <Box sx={{ display: 'flex', alignItems: 'center', mt: 0 }}>
                <Typography variant="body2" sx={{ fontWeight: 'bold' }}>
                  Total transcripts: {selection.reduce((sum, sel) => {
                    const info = transcriptsData?.[sel.label];
                    return sum + (info ? info.transcriptPositions.length / 2 : 0);
                  }, 0).toLocaleString()}
                </Typography>
              </Box>

              {/* stacked proportion bar (same colors/order as the gene legend) */}
              <Box sx={{ mt: 1.5, display: 'flex', alignItems: 'center', gap: 1 }}>
                <Typography variant="body2" sx={{ whiteSpace: 'nowrap' }}>
                  Proportions
                </Typography>
                <Box sx={{ flexGrow: 1 }}>
                  <ProportionBar
                    segments={selection.map((sel) => {
                      const info = transcriptsData?.[sel.label];
                      return {
                        label: sel.label,
                        count: info ? info.nTotalTranscripts : 0,
                        color: (transcriptColorOverrides[sel.label] || colorMap[sel.label] || [128, 128, 128]) as [number, number, number],
                      };
                    })}
                  />
                </Box>
              </Box>
              
            {isPairedMode && (
              <Box sx={{ mb: 1.5 }}>
                <Alert
                  severity={pairCount === 2 ? "success" : "warning"}
                  sx={{ py: 0, fontSize: '0.8125rem', alignItems: 'center' }}
                >
                  {pairCount === 2
                    ? "2 genes selected."
                    : "Select 2 genes to view paired heatmap."}
                </Alert>
              </Box>
            )}

            <Box sx={{ mb: 2 }}>
              {selection.map((selected) => {
                const name = selected.label;
                const info = transcriptsData?.[name];

                // Check pairedData loading state
                const isPolygonLoading = isPairedMode && pairedTranscripts.includes(name) && !pairedData[name];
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
                      mb: 1,
                      cursor: isPairDisabled ? 'not-allowed' : 'pointer',
                      p: '2px 8px',
                      borderRadius: '4px',
                      backgroundColor: isFocused && isSingleGeneMode ? 'rgba(144, 202, 249, 0.1)' : 'transparent',
                      '&:hover': {
                        backgroundColor: isPairDisabled ? 'transparent' : 'action.hover'
                      },
                    }}
                  >

                    {/* --- CHANGED: The Interactive Picker --- */}
                    {/* I kept a wrapper Box to preserve your specific blue border focus logic from the original design */}
                    <Box
                      sx={{
                        display: 'flex',
                        alignItems: 'center',
                        border: isFocused && isSingleGeneMode ? '2px solid #90caf9' : '2px solid transparent',
                        borderRadius: '12px',
                        pl: '2px' // slight padding to balance the border
                      }}
                    >
                      <ColorSwatchPicker
                        color={color}
                        disabled={isGreyedOut}
                        onColorChange={(newRgb) => {
                          setTranscriptColorOverrides(prev => ({
                            ...prev,
                            [name]: newRgb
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
                        flexGrow: 1
                      }}
                    >
                      {isLoading ? (
                        <Box sx={{ display: 'flex', alignItems: 'center' }}>
                          {name} (<CustomLoadingCircle size={12} text="Loading..." />)
                        </Box>
                      ) : (
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, width: '100%' }}>
                          <span>{countsInfoText}</span>

                          {info?.isDownsampled && (
                            <Tooltip title="Downsampled for performance. Click to view heatmap." arrow placement="right">
                              <IconifyIcon
                                icon="material-symbols-light:info-outline-rounded"
                                width={20} height={20}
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
                  {focusedTranscript ? `${focusedTranscript} expression` : 'Select a gene to color cells by expression'}
                </Typography>
                {expressionLoading ? (
                  <CustomLoadingCircle size={20} text="Loading expression..." />
                ) : expressionRange ? (
                  <ContinuousColorBar range={expressionRange} />
                ) : focusedTranscript ? (
                  <Alert severity="info" sx={{ fontSize: '0.8125rem' }}>
                    No per-cell gene expression found for this data set. Consider using the heat map.
                  </Alert>
                ) : null}
                <Alert severity="info" sx={{ mt: 1, fontSize: '0.8125rem' }}>
                  Cell polygons are colored by the selected gene's per-cell expression. Adjust opacity / outline / resolution in the Cells layer settings.
                </Alert>
              </Box>
            ) : menuAlignment !== 'points' && (
              <TranscriptHeatmapColorBar
                transcriptHeatmapCountRange={heatmapCountRange}
                transcriptsMenuAlignment={menuAlignment}
                pairedTranscripts={pairedTranscripts}
              />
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
    if (isCountsMode) {
      return (
        <Box sx={{ p: 1 }}>
          <Alert severity="info" sx={{ fontSize: '0.8125rem' }}>
            Counts mode colors the cell polygons by expression. Adjust opacity, outline, and resolution in the Cells layer settings.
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
    // "View as counts" expression overlay, consumed by App → useCellsLayer to
    // color the cell polygons by the focused gene's per-cell expression.
    expressionActive: isCountsMode,
    expressionGene: focusedTranscript,
    expressionValues,
    expressionRange,
    exitCountsMode,
  };
};