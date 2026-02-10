import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Box,
  Typography,
  FormControl,
  InputLabel,
  Autocomplete,
  TextField,
  Tooltip,
  Icon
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

import { useTranscriptsData, generateTranscriptDensityGrid } from './dataLoaders';
import CustomLoadingCircle from '../ui/loading';
import ViewTranscriptsAsToggle from '../ui/transcriptsLayerMenu';
import { getCountHeatmapTooltip } from '../utils/functions';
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


  // update focusedTranscript when selection changes (e.g., if focused item is removed)
  useEffect(() => {
    if (selection.length > 0 && (!focusedTranscript || !selection.find(s => s.label === focusedTranscript))) {
      setFocusedTranscript(selection[0].label);
    }
  }, [selection, focusedTranscript]);


  const { transcriptsData, loading: dataLoading, error: dataError } = useTranscriptsData(
    ROOT_URL,
    selection,
    qScoreThreshold,
    maxPoints,
    omeTiffScaleFactor
  );

  // apply a "focus" view to transcripts legend when clicked
  const handleTranscriptClick = useCallback((clickedName: string) => {
    if (focusedTranscript === clickedName && viewType === 'heatmap') {
      // if clicking the already-focused item, go back to points
      setViewType('points');
      setMenuAlignment('points');
    } else {
      // otherwise, focus this item and switch to heatmap
      setFocusedTranscript(clickedName);
      setViewType('heatmap');
      setMenuAlignment('heatmap');
    }
  }, [focusedTranscript, viewType]);


  const colorMap = usePersistentTranscriptColors(selection, TRANSCRIPT_COLORS);


  // event handler for the menu
  const handleMenuChange = useCallback((event: React.MouseEvent<HTMLElement>, newAlignment: string) => {
    if (newAlignment !== null) {
      setMenuAlignment(newAlignment);
      setViewType(newAlignment);
    }
  }, []);

  // make the layers
  const layers = useMemo(() => {
    if (!isAvailable || !visible || !transcriptsData || Object.keys(transcriptsData).length === 0) return [];

    if (viewType === 'heatmap') {
      // use focusedTranscript, fallback to selection[0] if null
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
      // Scatterplot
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

  console.log('layers', layers);
  // Sidebar Render Function
  const renderControls = () => {
    if (!isAvailable) return null;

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

        {/* Legend */}
        <Box sx={{ mb: 2 }}>
          {selection.map((selected) => {
            const name = selected.label;
            const info = transcriptsData[name];
            const isLoading = !info;
            const color = colorMap[name] || [128, 128, 128];

            const isHeatmapMode = viewType === 'heatmap';
            const isFocused = focusedTranscript === name;
            // An item is greyed out ONLY if we are in heatmap mode and it's NOT the focused one
            const isGreyedOut = isHeatmapMode && !isFocused;

            const countsInfoText = isLoading
              ? name
              : info.isDownsampled
                ? `${name} (${info.nDownsampledTranscripts.toLocaleString()} / ${info.nTotalTranscripts.toLocaleString()})`
                : `${name} (${info.nTotalTranscripts.toLocaleString()})`;

            return (
              <Box
                key={name}
                onClick={() => handleTranscriptClick(name)}
                sx={{
                  display: 'flex',
                  alignItems: 'center',
                  mb: 1,
                  cursor: 'pointer',
                  p: '2px 8px',
                  borderRadius: '4px',
                  // Subtle highlight for the focused row
                  backgroundColor: isFocused && isHeatmapMode ? 'rgba(144, 202, 249, 0.1)' : 'transparent',
                  '&:hover': { backgroundColor: 'action.hover' },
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
                    // The label stays, but turns grey if not focused
                    color: isGreyedOut ? 'text.disabled' : 'text.primary',
                    opacity: isGreyedOut ? 0.5 : 1,
                    fontWeight: isFocused && isHeatmapMode ? 600 : 400,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 0.5,
                  }}
                >
                  {isLoading ? (
                    <Box sx={{ display: 'flex', alignItems: 'center' }}>
                      {name} (<CustomLoadingCircle size={12} text="Loading" />)
                    </Box>
                  ) : (
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                      <span>{countsInfoText}</span>

                      {info?.isDownsampled && (
                        <Tooltip title="Downsampled for performance" arrow placement="right">
                          <IconifyIcon
                            icon="material-symbols-light:info-outline-rounded"
                            width={20} height={20}
                            style={{ color: isGreyedOut ? '#ccc' : '#90caf9' }}
                          />
                        </Tooltip>
                      )}

                      {/* "Heatmap view" tag - Only shows for the focused item */}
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
    isLoading: namesLoading || dataLoading
  };
};