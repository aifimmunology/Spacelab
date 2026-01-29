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
import { GridLayer } from '@deck.gl/aggregation-layers';

// Types and Constants
import { 
  TranscriptsDropdownSelectionType, 
  TranscriptInfo 
} from '../config/types';
import { 
  ROOT_URL, 
  TRANSCRIPT_COLORS, 
  omeTiffScaleFactor 
} from '../config/constants';

// Local Imports
import { useTranscriptsData } from './dataLoaders'; // Keep your existing worker loader here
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
        // First check if the folder/attributes exist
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
            // If it's a network error/cors, we might assume not available or show error
            // For now, let's treat generic errors as "not available" to prevent UI crash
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

// --- MAIN HOOK ---
export const useTranscriptsLayer = (visible: boolean) => {
  // 1. Availability & Metadata
  const { names: transcriptNames, isAvailable, loading: namesLoading } = useTranscriptAvailability();

  // 2. State
  const [selection, setSelection] = useState<TranscriptsDropdownSelectionType>([]);
  const [pointSize, setPointSize] = useState<number>(1);
  const [maxPoints, setMaxPoints] = useState<number>(1000000);
  const [viewType, setViewType] = useState<string>('points');
  const [heatmapOpacity, setHeatmapOpacity] = useState<number>(0.8);
  const [heatmapGridSize, setHeatmapGridSize] = useState<number>(30);
  const [heatmapCountRange, setHeatmapCountRange] = useState<[number, number]>([0, 1]);
  const [qScoreThreshold, setQScoreThreshold] = useState<number>(30);
  const [menuAlignment, setMenuAlignment] = useState('points');

  // 3. Data Loading (Worker)
  const { transcriptsData, loading: dataLoading, error: dataError } = useTranscriptsData(
    ROOT_URL,
    selection,
    qScoreThreshold,
    maxPoints,
    omeTiffScaleFactor
  );

  // 4. Persistent Colors
  const colorMap = usePersistentTranscriptColors(selection, TRANSCRIPT_COLORS);

  // 5. Event Handlers
  const handleMenuChange = useCallback((event: React.MouseEvent<HTMLElement>, newAlignment: string) => {
    if (newAlignment !== null) {
      setMenuAlignment(newAlignment);
      setViewType(newAlignment);
    }
  }, []);

  // 6. Layer Generation
  const layers = useMemo(() => {
    if (!isAvailable || !visible || !transcriptsData || Object.keys(transcriptsData).length === 0) return [];

    if (viewType === 'heatmap') {
      const primaryGene = selection[0]?.label;
      if (!primaryGene || !transcriptsData[primaryGene]) return [];

      const { transcriptPositions } = transcriptsData[primaryGene];
      const pointCount = transcriptPositions.length / 2;

      return [
        new GridLayer({
          id: 'transcript-grid-layer',
          data: { length: pointCount },
          visible: visible,
          getPosition: (_, { index }) => [
            transcriptPositions[index * 2],
            transcriptPositions[index * 2 + 1]
          ],
          cellSize: heatmapGridSize,
          elevationScale: 0,
          extruded: false,
          colorRange: [
            [68, 1, 84, Math.round(255 * heatmapOpacity)],   
            [62, 74, 137, Math.round(255 * heatmapOpacity)],
            [38, 130, 142, Math.round(255 * heatmapOpacity)],
            [39, 176, 105, Math.round(255 * heatmapOpacity)],
            [224, 227, 30, Math.round(255 * heatmapOpacity)]
          ],
          pickable: false, // Disabled due to deck.gl v9 GridLayer picking incompatibility (setUniforms error)
          updateTriggers: {
            getFillColor: [heatmapOpacity],
            cellSize: [heatmapGridSize],
            getPosition: [transcriptPositions]
          },
          // onHover disabled - GridLayer picking not compatible with deck.gl v9
          // onHover: (info) => getCountHeatmapTooltip(info, primaryGene),
          onSetColorDomain: ([min, max]) => setHeatmapCountRange([min, max])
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
          getPosition: (_, { index }) => [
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
    heatmapGridSize, heatmapOpacity, pointSize, colorMap
  ]);

  // 7. Sidebar Render Function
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

            const downsampledCount = info?.nDownsampledTranscripts ?? 0;
            const totalCount = info?.nTotalTranscripts ?? 0;
            const isHeatmapMode = viewType === 'heatmap';
            const isFirst = selection[0]?.label === name;
            const isGreyedOut = isHeatmapMode && !isFirst;

            const countsInfoText = isLoading
              ? name
              : info.isDownsampled
                ? `${name} (${downsampledCount.toLocaleString()} / ${totalCount.toLocaleString()})`
                : `${name} (${totalCount.toLocaleString()})`;

            return (
              <Box key={name} sx={{ display: 'flex', alignItems: 'center', mb: 1 }}>
                <Box
                  sx={{
                    width: 16,
                    height: 16,
                    borderRadius: '50%',
                    backgroundColor: isGreyedOut
                      ? 'rgba(128, 128, 128, 0.3)'
                      : `rgba(${color.join(',')})`,
                    border: '1px solid #333',
                    mr: 1,
                    opacity: isGreyedOut ? 0.5 : 1,
                  }}
                />
                <Typography
                  variant="body2"
                  sx={{
                    color: isGreyedOut ? 'text.disabled' : 'text.primary',
                    opacity: isGreyedOut ? 0.6 : 1,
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
                    <Box sx={{ display: 'flex', alignItems: 'bottom', gap: 0 }}>
                      <span>{countsInfoText}</span>
                      {info?.isDownsampled && (
                        <Tooltip title="This transcript was downsampled for performance reasons. Consider using the heatmap for full density." arrow placement='right'>
                          <IconifyIcon icon="material-symbols-light:info-outline-rounded" width={20} height={20} style={{color: '#90caf9'}} />
                        </Tooltip>
                      )}
                      {isHeatmapMode && isFirst && (
                        <Typography sx={{ fontStyle: 'italic', color: 'text.secondary', fontSize: '0.8rem', ml: 0.5 }}>
                          - Heatmap view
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
    selection, // exported for Download Image function
    countRange: heatmapCountRange, // exported for Download Image function
    viewType, // exported for Download Image function
    colorMap, // exported for Download Image function
    isLoading: namesLoading || dataLoading
  };
};