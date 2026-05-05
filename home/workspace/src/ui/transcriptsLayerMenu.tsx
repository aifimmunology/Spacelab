import * as React from 'react';
import {
  Box,
  Typography,
  ToggleButton,
  ToggleButtonGroup,
  Slider,
  Divider,
  TextField,
  Tooltip
} from '@mui/material';
import Alert from '@mui/material/Alert';

// some types. TODO: move to types.ts
interface ViewTranscriptsAsToggleProps {
  setTranscriptsViewType: React.Dispatch<React.SetStateAction<string>>;
  heatmapOpacity?: number;
  setHeatmapOpacity?: React.Dispatch<React.SetStateAction<number>>;
  heatmapGridSize?: number;
  setHeatmapGridSize?: React.Dispatch<React.SetStateAction<number>>;
  transcriptPointSize?: number;
  setTranscriptPointSize?: React.Dispatch<React.SetStateAction<number>>;
  maxPointsPerTranscript: number,
  setMaxPointsPerTranscript: React.Dispatch<React.SetStateAction<number>>;
  transcriptHeatmapCountRange: [number, number];
  transcriptsMenuAlignment: string
  handleTranscriptsMenuTypeChange: (event: React.MouseEvent<HTMLElement>, newAlignment: string) => void;
  transcriptQualityScoreThreshold: number;
  setTranscriptQualityScoreThreshold: React.Dispatch<React.SetStateAction<number>>;
}


interface TranscriptHeatmapColorBarProps {
  transcriptHeatmapCountRange: [number, number];
  transcriptsMenuAlignment: string;
  height?: number;
  width?: number;
}


// The color bar for the heatmap and an alert explaining the heatmap
const TranscriptHeatmapColorBar: React.FC<TranscriptHeatmapColorBarProps> = ({
  transcriptHeatmapCountRange,
  transcriptsMenuAlignment = 'points',
  height = 30,
  width = 175,
}) => {
  const colorRange = [
    [68, 1, 84],
    [62, 74, 137],
    [38, 130, 142],
    [39, 176, 105],
    [224, 227, 30]

  ];
  // convert to CSS rgba() strings with smooth gradient
  const rgbaColors = colorRange.map(
    ([r, g, b, a]) => `rgba(${r}, ${g}, ${b}, 255)`
  );
  const gradient = React.useMemo(() => {
    const rgbaColors = colorRange.map(([r, g, b]) => `rgba(${r}, ${g}, ${b}, 1)`);
    return `linear-gradient(to right, ${rgbaColors.join(', ')})`;
  }, []);

  const heatmapAlert = React.useMemo(() => (
    <Alert severity="info">
      {transcriptsMenuAlignment === 'paired' ? 'The paired heatmap counts are binned and normalized to show co-localization of the two transcripts with relative abundance.'
        : 'The heatmap counts are binned and aggregated in real-time to show local transcript density based on the current view.'}
    </Alert>
  ), [transcriptsMenuAlignment]);

  return (
    <Box>
      {heatmapAlert}
      <Box sx={{ display: 'flex', alignItems: 'center', mt: 2, gap: 1 }}>
        <Typography variant="body2" sx={{ whiteSpace: 'nowrap', mb: 3 }}>
          Transcript density
        </Typography>

        {/* colorbar and labs container */}
        <Box
          sx={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            width: width + 10 // leave room for labels
          }}
        >
          <Box
            sx={{
              width,
              height,
              borderRadius: 1,
              background: gradient,
              boxShadow: 1,
            }}
          />
          <Box
            sx={{
              width,
              display: 'flex',
              justifyContent: 'space-between',
              mt: 0.5,
            }}
          >
            <Typography variant="caption" color="text.secondary">
              Low
            </Typography>
            <Typography variant="caption" color="text.secondary">
              High
            </Typography>
          </Box>
        </Box>


      </Box>
    </Box>
  );
};


// The main toggle component for heatmap/points 
export default function ViewTranscriptsAsToggle({
  setTranscriptsViewType,
  heatmapOpacity = 0.8,
  setHeatmapOpacity = () => { },
  heatmapGridSize = 30,
  setHeatmapGridSize = () => { },
  transcriptPointSize = 2,
  setTranscriptPointSize = () => { },
  maxPointsPerTranscript,
  setMaxPointsPerTranscript,
  transcriptHeatmapCountRange,
  transcriptsMenuAlignment = 'points',
  handleTranscriptsMenuTypeChange,
  transcriptQualityScoreThreshold,
  setTranscriptQualityScoreThreshold
}: ViewTranscriptsAsToggleProps) {


  const handleOpacityChange = React.useCallback(
    (event: Event, newValue: number | number[]) => {
      setHeatmapOpacity(Array.isArray(newValue) ? newValue[0] : newValue);
    },
    [setHeatmapOpacity]
  );

  const handlePointSizeChange = React.useCallback(
    (event: Event, newValue: number | number[]) => {
      setTranscriptPointSize(Array.isArray(newValue) ? newValue[0] : newValue);
    },
    [setTranscriptPointSize]
  );

  const handleMaxPointsPerTranscript = React.useCallback(
    (event: Event, newValue: number | number[]) => {
      setMaxPointsPerTranscript(Array.isArray(newValue) ? newValue[0] : newValue);
    },
    [setMaxPointsPerTranscript]
  );

  const handleGridSizeChange = React.useCallback(
    (event: Event, newValue: number | number[]) => {
      setHeatmapGridSize(Array.isArray(newValue) ? newValue[0] : newValue);
    },
    [setHeatmapGridSize]
  );

  const formatOpacityValue = React.useCallback(
    (value: number) => `${Math.round(value * 100)}%`,
    []
  );

  const handleTranscriptQualityScoreThresholdChange = React.useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const newValue = parseFloat(event.target.value);
      setTranscriptQualityScoreThreshold(isNaN(newValue) ? 0 : newValue);
    },
    [setTranscriptQualityScoreThreshold]
  );

  return (
    <Box>
      <Divider>Transcript settings</Divider>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mt: 2 }}>
        <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>
          Transcript Q-score threshold
        </Typography>
        <TextField
          type="number"
          label=""
          value={transcriptQualityScoreThreshold}
          onChange={handleTranscriptQualityScoreThresholdChange}
          size="small"
          // slotProps={{ inputLabel: { shrink: true } }}
          sx={{ width: 75 }}
        />
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mt: 2 }}>

        <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>
          View transcripts as
        </Typography>
        <ToggleButtonGroup
          color="primary"
          value={transcriptsMenuAlignment}
          exclusive
          onChange={handleTranscriptsMenuTypeChange}
          aria-label="Platform"
          size="small"
        >
          <ToggleButton value="points" sx={{ fontSize: '0.75rem' }}>Points</ToggleButton>
          <ToggleButton value="heatmap" sx={{ fontSize: '0.75rem' }}>Heatmap</ToggleButton>
          <ToggleButton value="paired" sx={{ fontSize: '0.75rem' }}>Paired heatmap</ToggleButton>
        </ToggleButtonGroup>
      </Box>

      {transcriptsMenuAlignment === 'points' ? (
        <Box sx={{ mt: 2, justifyContent: 'space-between' }}>
          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mt: 0 }}>
            <Tooltip title="Down sample transcripts that have more counts than this threshold for better performance" placement="top" arrow>
              <Typography sx={{ mr: 1, whiteSpace: 'nowrap' }} variant="body2">
                Max points per transcript
              </Typography>
            </Tooltip>
            <Slider
              value={maxPointsPerTranscript}
              onChange={handleMaxPointsPerTranscript}
              aria-label="Max points per transcript"
              valueLabelDisplay="auto"
              step={10000}
              min={10000}
              max={1000000}
              sx={{ width: '100%' }}
            />
          </Box>
          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mt: 0 }}>
            <Typography sx={{ mr: 1, whiteSpace: 'nowrap' }} variant="body2">
              Transcript Point Size
            </Typography>
            <Slider
              value={transcriptPointSize}
              onChange={handlePointSizeChange}
              aria-label="Transcript point size"
              valueLabelDisplay="auto"
              step={0.1}
              min={0.1}
              max={5}
              sx={{ width: '100%' }}
            />
          </Box>
        </Box>
      ) : (
        <Box sx={{ mt: 2, width: 300, mb: 1 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', mt: 0, mb: 1 }}>
            <Typography sx={{ mr: 1, whiteSpace: 'nowrap' }} variant="body2">
              Heatmap Opacity
            </Typography>
            <Slider
              value={heatmapOpacity}
              onChange={handleOpacityChange}
              min={0.1}
              max={1}
              step={0.1}
              valueLabelDisplay="auto"
              valueLabelFormat={formatOpacityValue}
              sx={{ width: '100%', }}
            />
          </Box>
          <Box sx={{ display: 'flex', alignItems: 'center', mt: 0, mb: 1 }}>
            <Typography sx={{ mr: 1, whiteSpace: 'nowrap' }} variant="body2">
              Heatmap bin size ({transcriptsMenuAlignment === 'paired' ? 'μm' : 'pixels'})
            </Typography>
            <Slider
              value={heatmapGridSize}
              onChange={handleGridSizeChange}
              min={10}
              max={100}
              step={5}
              valueLabelDisplay="auto"
              sx={{ width: '100%' }}
            />
          </Box>

          <TranscriptHeatmapColorBar
            transcriptHeatmapCountRange={transcriptHeatmapCountRange}
            transcriptsMenuAlignment={transcriptsMenuAlignment}
          />
        </Box>


      )}

    </Box>
  );
}