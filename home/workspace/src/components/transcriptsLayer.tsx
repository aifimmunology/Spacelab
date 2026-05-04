import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Box,
  Typography,
  FormControl,
  Autocomplete,
  TextField,
  Tooltip,
  Checkbox,
  Alert
} from '@mui/material';
import { ScatterplotLayer } from '@deck.gl/layers';
import { HeatmapLayer } from '@deck.gl/aggregation-layers';

import {
  TranscriptsDropdownSelectionType,
  TranscriptInfo
} from '../config/types';
import {
  ROOT_URL,
  TRANSCRIPT_COLORS,
  omeTiffScaleFactor
} from '../config/constants';

import { useTranscriptsData } from './dataLoaders';
import CustomLoadingCircle from '../ui/loading';
import ViewTranscriptsAsToggle from '../ui/transcriptsLayerMenu';
import { Icon as IconifyIcon } from '@iconify/react';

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
const useTranscriptAvailability = () => {
  const [names, setNames] = useState<string[]>([]);
  const [isAvailable, setIsAvailable] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let isMounted = true;
    const checkAvailability = async () => {
      try {
        const response = await fetch(`${ROOT_URL}/transformed_transcripts.zarr/positions/.zattrs`);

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
  }, []);

  return { names, isAvailable, loading, error };
};

// main hook for the transcripts layer
export const useTranscriptsLayer = (visible: boolean) => {
  const { names: transcriptNames, isAvailable, loading: namesLoading } = useTranscriptAvailability();

  const [selection, setSelection] = useState<TranscriptsDropdownSelectionType>([]);
  const [pointSize, setPointSize] = useState<number>(1);
  const [maxPoints, setMaxPoints] = useState<number>(1000000);
  const [viewType, setViewType] = useState<string>('points');
  const [heatmapOpacity, setHeatmapOpacity] = useState<number>(0.8);
  const [heatmapGridSize, setHeatmapGridSize] = useState<number>(30);
  const [heatmapCountRange, setHeatmapCountRange] = useState<[number, number]>([0, 1]);
  const [qScoreThreshold, setQScoreThreshold] = useState<number>(30);
  const [menuAlignment, setMenuAlignment] = useState('points');
  const [focusedTranscript, setFocusedTranscript] = useState<string | null>(null);
  const [pairedTranscripts, setPairedTranscripts] = useState<string[]>([]);

  // Update focusedTranscript when selection changes
  useEffect(() => {
    if (selection.length > 0 && (!focusedTranscript || !selection.find(s => s.label === focusedTranscript))) {
      setFocusedTranscript(selection[0].label);
    }
  }, [selection, focusedTranscript]);


  // Add this effect to keep pairedTranscripts in sync with selection
  useEffect(() => {
    // Create a set of currently available gene names for O(1) lookup
    const currentSelectionNames = new Set(selection.map(s => s.label));

    setPairedTranscripts((prev) => {
      // Filter the paired list: keep only names that still exist in the main selection
      const validPaired = prev.filter(name => currentSelectionNames.has(name));

      // Only update state if the length actually changed to prevent infinite loops
      if (validPaired.length !== prev.length) {
        return validPaired;
      }
      return prev;
    });
  }, [selection]);


  const { transcriptsData, loading: dataLoading } = useTranscriptsData(
    ROOT_URL,
    selection,
    qScoreThreshold,
    maxPoints,
    omeTiffScaleFactor
  );

  const colorMap = usePersistentTranscriptColors(selection, TRANSCRIPT_COLORS);

  // --- HANDLERS ---

  // Handle Paired Mode Toggles
  const handlePairedTranscriptToggle = useCallback((transcriptName: string) => {
    setPairedTranscripts((prev) => {
      // If already selected, remove it
      if (prev.includes(transcriptName)) {
        return prev.filter((name) => name !== transcriptName);
      }
      // If not selected and we have less than 2, add it
      if (prev.length < 2) {
        return [...prev, transcriptName];
      }
      // If 2 are already selected, do nothing
      return prev;
    });
  }, []);

  // Handle Row Clicks
  const handleTranscriptClick = useCallback((clickedName: string) => {
    // 1. Paired Mode Logic
    if (viewType === 'paired') {
      // Allow clicking the row to toggle the checkbox, but respect the limit logic
      handlePairedTranscriptToggle(clickedName);
      return;
    }

    // 2. Standard Heatmap Logic
    if (focusedTranscript === clickedName && viewType === 'heatmap') {
      setViewType('points');
      setMenuAlignment('points');
    } else {
      setFocusedTranscript(clickedName);
      setViewType('heatmap');
      setMenuAlignment('heatmap');
    }
  }, [focusedTranscript, viewType, handlePairedTranscriptToggle]);

  // Handle Menu Changes
  const handleMenuChange = useCallback((event: React.MouseEvent<HTMLElement>, newAlignment: string) => {
    if (newAlignment !== null) {
      setMenuAlignment(newAlignment);
      setViewType(newAlignment);
    }
  }, []);

  // --- LAYERS ---
  const layers = useMemo(() => {
    if (!isAvailable || !visible || !transcriptsData || Object.keys(transcriptsData).length === 0) return [];

    if (viewType === 'heatmap') {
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
    } else {
      // Scatterplot (standard or paired - layers don't change, just UI)
      return selection.map((item) => {
        const name = item.label;
        const info = transcriptsData[name];
        if (!info || info.transcriptPositions.length === 0) return null;

        const { transcriptPositions } = info;
        const pointCount = transcriptPositions.length / 2;
        const color = colorMap[name] || [128, 128, 128];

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
            getFillColor: [color],
            getPosition: [transcriptPositions]
          }
        });
      }).filter(Boolean);
    }
  }, [
    isAvailable, visible, transcriptsData, selection, viewType,
    heatmapGridSize, heatmapOpacity, pointSize, colorMap, focusedTranscript
  ]);

  // --- RENDER CONTROLS ---
  // --- RENDER CONTROLS ---
  const renderControls = () => {
    if (!isAvailable) return null;

    const isPairedMode = viewType === 'paired';
    const pairCount = pairedTranscripts.length;
    const hasSelection = selection.length > 0;

    return (
      <Box sx={{ p: 1 }}>
        {/* Dropdown - Always Visible */}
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
                  placeholder="Select Genes"
                />
              )}
              disabled={namesLoading}
              fullWidth
              size="small"
            />
          </FormControl>
        </Box>

        {/* Empty State Prompt */}
        {!hasSelection ? (
          <Box sx={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            py: 4,
            opacity: 0.6
          }}>
            <IconifyIcon icon="ph:dna-light" width={40} height={40} />
            <Typography variant="body2" sx={{ mt: 1 }}>
              Select genes to begin
            </Typography>
          </Box>
        ) : (
          /* Active UI - Only rendered if selections exist */
          <>
            {/* Paired Mode Alert */}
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

            {/* Legend */}
            <Box sx={{ mb: 2 }}>
              {selection.map((selected) => {
                const name = selected.label;
                const info = transcriptsData[name];
                const isLoading = !info;
                const color = colorMap[name] || [128, 128, 128];

                const isHeatmapMode = viewType === 'heatmap';
                const isFocused = focusedTranscript === name;

                // Paired Mode Logic
                const isSelectedInPair = pairedTranscripts.includes(name);
                const isPairDisabled = isPairedMode && pairCount >= 2 && !isSelectedInPair;

                // Determine if greyed out
                let isGreyedOut = false;
                if (isHeatmapMode) {
                  isGreyedOut = !isFocused;
                } else if (isPairedMode) {
                  // In paired mode, grey out if we have 2 selected and this isn't one of them
                  isGreyedOut = isPairDisabled;
                }

                const countsInfoText = isLoading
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
                      backgroundColor: isFocused && isHeatmapMode ? 'rgba(144, 202, 249, 0.1)' : 'transparent',
                      '&:hover': {
                        backgroundColor: isPairDisabled ? 'transparent' : 'action.hover'
                      },
                    }}
                  >
                    {/* Legend Circle */}
                    <Box
                      sx={{
                        width: 16,
                        height: 16,
                        borderRadius: '50%',
                        backgroundColor: isGreyedOut
                          ? 'rgba(128, 128, 128, 0.3)'
                          : `rgba(${color.join(',')})`,
                        border: isFocused && isHeatmapMode ? '2px solid #90caf9' : '1px solid #333',
                        mr: 1,
                        opacity: isGreyedOut ? 0.4 : 1,
                      }}
                    />

                    {/* Label Text */}
                    <Typography
                      variant="body2"
                      sx={{
                        color: isGreyedOut ? 'text.disabled' : 'text.primary',
                        opacity: isGreyedOut ? 0.5 : 1,
                        fontWeight: isFocused && isHeatmapMode ? 600 : 400,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 0.5,
                        flexGrow: 1
                      }}
                    >
                      {isLoading ? (
                        <Box sx={{ display: 'flex', alignItems: 'center' }}>
                          {name} (<CustomLoadingCircle size={12} text="Loading" />)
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

                          {/* Heatmap Label */}
                          {isHeatmapMode && isFocused && (
                            <Typography
                              component="span"
                              sx={{
                                fontStyle: 'italic',
                                color: '#90caf9',
                                fontSize: '0.75rem',
                                ml: 0.5,
                              }}
                            >
                              — Heatmap view
                            </Typography>
                          )}

                          {/* Paired Mode Checkbox */}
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

              <Box sx={{ display: 'flex', alignItems: 'center', mt: 0 }}>
                <Typography variant="body2" sx={{ fontWeight: 'bold' }}>
                  Total transcripts: {selection.reduce((sum, sel) => {
                    const info = transcriptsData[sel.label];
                    return sum + (info ? info.transcriptPositions.length / 2 : 0);
                  }, 0).toLocaleString()}
                </Typography>
              </Box>
            </Box>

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
            />
          </>
        )}
      </Box>
    );
  };

  return {
    layers,
    renderControls,
    isAvailable,
    selection,
    countRange: heatmapCountRange,
    viewType,
    colorMap,
    isLoading: namesLoading || dataLoading,
    pairedTranscripts // Exported in case needed by parent
  };
};