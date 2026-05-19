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
  blendedHeatmapUpperBound: number;
  handleBlendedHeatmapUpperBoundChange: (event: Event | React.SyntheticEvent<Element, Event>, value: number | number[]) => void;
  pairedTranscripts: string[];
}


interface TranscriptHeatmapColorBarProps {
  transcriptHeatmapCountRange: [number, number];
  transcriptsMenuAlignment: string;
  blendedHeatmapUpperBound?: number;
  handleBlendedHeatmapUpperBoundChange?: (event: Event | React.SyntheticEvent<Element, Event>, newValue: number | number[]) => void;
  height?: number;
  width?: number;
  pairedTranscripts: string[];
}

// The color bar for the heatmap and an alert explaining the heatmap
const TranscriptHeatmapColorBar: React.FC<TranscriptHeatmapColorBarProps> = ({
  transcriptHeatmapCountRange,
  transcriptsMenuAlignment = 'points',
  blendedHeatmapUpperBound,
  handleBlendedHeatmapUpperBoundChange,
  height = 30,
  width = 175,
  pairedTranscripts = [],
}) => {

  // Sort alphabetically to perfectly match the deterministic X/Y axes in your WebGL layer
  const sortedNames = [...pairedTranscripts].sort();
  const name1 = sortedNames[0] || '';
  const name2 = sortedNames[1] || '';

  // 1D Gradient Setup
  const colorRange = [
    [68, 1, 84],
    [62, 74, 137],
    [38, 130, 142],
    [39, 176, 105],
    [224, 227, 30]
  ];

  const linearGradient = React.useMemo(() => {
    const rgbaColors = colorRange.map(([r, g, b]) => `rgba(${r}, ${g}, ${b}, 1)`);
    return `linear-gradient(to right, ${rgbaColors.join(', ')})`;
  }, []);

  // 2D Blended Gradient Setup (Mimics the bilinear interpolation)
  const blendedGradient = `
    radial-gradient(farthest-corner at 100% 100%, rgba(255, 255, 0, 1) 0%, rgba(255, 255, 255, 0) 70%),
    radial-gradient(farthest-corner at 0% 100%, rgba(0, 255, 0, 1) 0%, rgba(255, 255, 255, 0) 70%),
    radial-gradient(farthest-corner at 100% 0%, rgba(106, 0, 255, 1) 0%, rgba(255, 255, 255, 0) 70%),
    rgb(0, 0, 0)
  `;

  const blendedHeatmapAlertText: string = `
    Paired heatmap counts are binned and normalized for each gene independently to 
    show co-localization. Increasing the bin size or decreasing the upper bound may
    help visualize weaker signals.
  `;

  const heatmapAlert = React.useMemo(() => (
    <Alert severity="info">
      {transcriptsMenuAlignment === 'paired'
        ? blendedHeatmapAlertText
        : 'The heatmap counts are binned and aggregated in real-time to show local transcript density based on the current view.'}
    </Alert>
  ), [transcriptsMenuAlignment]);

  return (
    <Box>
      {transcriptsMenuAlignment === 'paired' ? (
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mt: 0, width: '100%' }}>
          <Typography sx={{ mr: 1, whiteSpace: 'nowrap' }} variant="body2">
            Blended Heatmap Upper Bound
          </Typography>
          <Slider
            value={blendedHeatmapUpperBound}
            onChangeCommitted={handleBlendedHeatmapUpperBoundChange}
            aria-label="Blended heatmap upper bound"
            valueLabelDisplay="auto"
            step={1}
            min={1}
            max={100}
            sx={{ width: '100%' }}
          />
        </Box>
      ) : (null)}

      {heatmapAlert}
      <Box sx={{ display: 'flex', alignItems: 'flex-start', mt: 2, gap: 1, flexDirection: 'column' }}>
        <Typography variant="body2" sx={{ whiteSpace: 'nowrap', mb: 1 }}>
          Transcript density
        </Typography>

        {transcriptsMenuAlignment === 'paired' ? (
          <>
            {/* --- 2D PAIRED BLENDED LEGEND --- */}
            <Box sx={{ display: 'flex', mt: 1, ml: 1 }}>

              {/* Y-axis container (Feature 2) */}
              <Box sx={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', mr: 1, height: 120, mt: 'auto' }}>
                <Typography variant="caption" color="text.secondary" sx={{ lineHeight: 1, fontSize: '10px' }}>Low</Typography>
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{ writingMode: 'vertical-rl', textAlign: 'center', flexGrow: 1, transform: 'rotate(180deg)' }}
                >
                  {name2} {/* <-- Dynamic Y-axis name */}
                </Typography>
                <Typography variant="caption" color="text.secondary" sx={{ lineHeight: 1, fontSize: '10px' }}>High</Typography>
              </Box>

              {/* Grid and X-axis container (Feature 1) */}
              <Box sx={{ display: 'flex', flexDirection: 'column' }}>

                {/* horizontal text (Now placed ABOVE the grid) */}
                <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.5, width: 120 }}>
                  <Typography variant="caption" color="text.secondary" sx={{ fontSize: '10px' }}>Low</Typography>
                  <Typography variant="caption" color="text.secondary">{name1}</Typography>
                  <Typography variant="caption" color="text.secondary" sx={{ fontSize: '10px' }}>High</Typography>
                </Box>

                {/* The Blended Grid */}
                <Box
                  sx={{
                    width: 120,
                    height: 120,
                    borderRadius: 1,
                    background: blendedGradient,
                    backgroundBlendMode: 'screen',
                    boxShadow: 1,
                  }}
                />
              </Box>

            </Box>
          </>
        ) : (
          // --- 1D STANDARD LEGEND ---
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
                background: linearGradient,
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
        )}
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
  setTranscriptQualityScoreThreshold,
  blendedHeatmapUpperBound,
  handleBlendedHeatmapUpperBoundChange,
  pairedTranscripts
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
    (event: Event | React.SyntheticEvent<Element, Event>, newValue: number | number[]) => {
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
              onChangeCommitted={handleGridSizeChange}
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
            blendedHeatmapUpperBound={blendedHeatmapUpperBound}
            handleBlendedHeatmapUpperBoundChange={handleBlendedHeatmapUpperBoundChange}
            pairedTranscripts={pairedTranscripts}
          />
        </Box>


      )}

    </Box>
  );
}