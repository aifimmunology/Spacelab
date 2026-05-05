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
import { ScatterplotLayer, SolidPolygonLayer } from '@deck.gl/layers';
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

// Imported your updated function that returns both { polygons, counts }
import { useTranscriptsData, getTranscriptCounts } from './dataLoaders';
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

  // Paired Mode State
  const [pairedTranscripts, setPairedTranscripts] = useState<string[]>([]);

  // Combined state to hold both polygons and counts 
  const [pairedData, setPairedData] = useState<Record<string, { polygons: Uint32Array, counts: Uint32Array }>>({});
  const [fetchingData, setFetchingData] = useState<Record<string, boolean>>({});

  // Update focusedTranscript when selection changes
  useEffect(() => {
    if (selection.length > 0 && (!focusedTranscript || !selection.find(s => s.label === focusedTranscript))) {
      setFocusedTranscript(selection[0].label);
    }
  }, [selection, focusedTranscript]);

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
  }, [selection]);

  // --- BACKGROUND FETCH EFFECT FOR POLYGONS & COUNTS ---
  useEffect(() => {
    if (viewType !== 'paired') return;

    pairedTranscripts.forEach((geneName) => {
      if (!pairedData[geneName] && !fetchingData[geneName]) {
        setFetchingData(prev => ({ ...prev, [geneName]: true }));

        getTranscriptCounts(ROOT_URL, geneName)
          .then(({ polygons, counts }) => {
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
  }, [viewType, pairedTranscripts, pairedData, fetchingData]);

  const { transcriptsData, loading: dataLoading } = useTranscriptsData(
    ROOT_URL,
    selection,
    qScoreThreshold,
    maxPoints,
    omeTiffScaleFactor
  );

  const colorMap = usePersistentTranscriptColors(selection, TRANSCRIPT_COLORS);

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
  }, []);

  const handleTranscriptClick = useCallback((clickedName: string) => {
    if (viewType === 'paired') {
      handlePairedTranscriptToggle(clickedName);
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
  }, [focusedTranscript, viewType, handlePairedTranscriptToggle]);

  const handleMenuChange = useCallback((event: React.MouseEvent<HTMLElement>, newAlignment: string) => {
    if (newAlignment !== null) {
      setMenuAlignment(newAlignment);
      setViewType(newAlignment);
    }
  }, []);

  // --- LAYERS ---
  const layers = useMemo(() => {
    if (!isAvailable || !visible) return [];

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
      // PAIRED POLYGON LAYER MAPPING
      return pairedTranscripts.map((name) => {
        const geneData = pairedData[name];
        if (!geneData) return null;

        // Unpack both arrays here! 
        const { polygons: polygonFlatArray, counts: countArray } = geneData;

        const color = colorMap[name] || [128, 128, 128];
        const numPolygons = polygonFlatArray.length / 10;

        const startIndices = new Uint32Array(numPolygons);
        for (let i = 0; i < numPolygons; i++) {
          startIndices[i] = i * 10;
        }

        return new SolidPolygonLayer({
          id: `paired-polygon-${name}`,
          data: {
            length: numPolygons,
            startIndices: startIndices,
            attributes: {
              getPolygon: { value: polygonFlatArray, size: 2 }
            }
          },
          _normalize: false,

          // Currently rendering solid colors, but you now have `countArray` ready 
          // to map into a buffer for dynamic density coloring when you need it!
          getFillColor: [...color, Math.round(255 * heatmapOpacity)] as [number, number, number, number],
          extruded: false,
          filled: true,
          pickable: false,
          updateTriggers: {
            getFillColor: [color, heatmapOpacity],
          }
        });
      }).filter(Boolean);

    } else {
      // POINTS LAYER
      if (!transcriptsData || Object.keys(transcriptsData).length === 0) return [];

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
    heatmapGridSize, heatmapOpacity, pointSize, colorMap, focusedTranscript,
    pairedTranscripts, pairedData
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
                  placeholder="Select Genes"
                />
              )}
              disabled={namesLoading}
              fullWidth
              size="small"
            />
          </FormControl>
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
            <IconifyIcon icon="ph:dna-light" width={40} height={40} />
            <Typography variant="body2" sx={{ mt: 1 }}>
              Select genes to begin
            </Typography>
          </Box>
        ) : (
          <>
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

                const color = colorMap[name] || [128, 128, 128];

                const isHeatmapMode = viewType === 'heatmap';
                const isFocused = focusedTranscript === name;

                const isSelectedInPair = pairedTranscripts.includes(name);
                const isPairDisabled = isPairedMode && pairCount >= 2 && !isSelectedInPair;

                let isGreyedOut = false;
                if (isHeatmapMode) {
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
                      backgroundColor: isFocused && isHeatmapMode ? 'rgba(144, 202, 249, 0.1)' : 'transparent',
                      '&:hover': {
                        backgroundColor: isPairDisabled ? 'transparent' : 'action.hover'
                      },
                    }}
                  >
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
                    const info = transcriptsData?.[sel.label];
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
    pairedTranscripts
  };
};