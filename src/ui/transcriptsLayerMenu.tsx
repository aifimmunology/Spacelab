import * as React from 'react';
import { 
  Box, 
  Typography, 
  ToggleButton,
  ToggleButtonGroup,
  Slider
} from '@mui/material';
import Alert from '@mui/material/Alert';

interface ViewTranscriptsAsToggleProps {
  setTranscriptsViewType: React.Dispatch<React.SetStateAction<string>>;
  heatmapOpacity?: number;
  setHeatmapOpacity?: React.Dispatch<React.SetStateAction<number>>;
  heatmapGridSize?: number;
  setHeatmapGridSize?: React.Dispatch<React.SetStateAction<number>>;
  transcriptPointSize?: number;
  setTranscriptPointSize?: React.Dispatch<React.SetStateAction<number>>;
  transcriptHeatmapCountRange: [number, number];
}


interface TranscriptHeatmapColorBarProps {
  transcriptHeatmapCountRange: [number, number];
  height?: number;
  width?: number;
}

const TranscriptHeatmapColorBar: React.FC<TranscriptHeatmapColorBarProps> = ({
  transcriptHeatmapCountRange,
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
  const gradient = `linear-gradient(to right, ${rgbaColors.join(', ')})`;

  return (
    <Box>
      <Alert severity="info">Note: heatmap tiles only appear where at least one transcript exists.</Alert>  

      <Box sx={{ display: 'flex', alignItems: 'center', mt: 2, gap: 1 }}>
        <Typography variant="body2" sx={{ whiteSpace: 'nowrap', mb:3 }}>
          Counts per tile
        </Typography>

        {/* colorbar and labs container */}
        <Box
          display="flex"
          flexDirection="column"
          alignItems="center"
          sx={{ width: width + 10 }} // leave room for labels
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
              {transcriptHeatmapCountRange[0]}
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {transcriptHeatmapCountRange[1]}
            </Typography>
          </Box>
        </Box>


      </Box>
    </Box>
  );
};


export default function ViewTranscriptsAsToggle({
  setTranscriptsViewType,
  heatmapOpacity = 0.8,
  setHeatmapOpacity = () => {},
  heatmapGridSize = 30,
  setHeatmapGridSize = () => {},
  transcriptPointSize = 1,
  setTranscriptPointSize = () => {},
  transcriptHeatmapCountRange,
}: ViewTranscriptsAsToggleProps) {
  const [alignment, setAlignment] = React.useState('points');

  const handleChange = (
    event: React.MouseEvent<HTMLElement>,
    newAlignment: string,
  ) => {
    if (newAlignment !== null) {
      setAlignment(newAlignment);
      setTranscriptsViewType(newAlignment);
    }
  };

  const handleOpacityChange = (event: Event, newValue: number | number[]) => {
    const value = Array.isArray(newValue) ? newValue[0] : newValue;
    setHeatmapOpacity(value);
  };

  const handlePointSizeChange = (event: Event, newValue: number | number[]) => {
    const value = Array.isArray(newValue) ? newValue[0] : newValue;
    setTranscriptPointSize(value);
  };

  const handleGridSizeChange = (event: Event, newValue: number | number[]) => {
    const value = Array.isArray(newValue) ? newValue[0] : newValue;
    setHeatmapGridSize(value);
  };

  return (
    <Box>
      <Box sx={{ display: 'flex', alignItems: 'center', mt: 2 }}>
        <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>
          View transcripts as 
        </Typography>
        <ToggleButtonGroup
          color="primary"
          value={alignment}
          exclusive
          onChange={handleChange}
          aria-label="Platform"
        >
          <ToggleButton value="points">Points</ToggleButton>
          <ToggleButton value="heatmap">Heatmap</ToggleButton>
        </ToggleButtonGroup>
      </Box>

      {alignment === 'points' && (
        <Box sx={{ mt: 2, width: 300}}>
          <Box sx={{ display: 'flex', alignItems: 'center', mt: 0 }}>
            <Typography sx={{ mr: 1,  whiteSpace: 'nowrap'}} variant="body2">
              Transcript Point Size
            </Typography>
            <Slider
              value={transcriptPointSize}
              onChange={handlePointSizeChange}
              aria-label="Transcript point size"
              valueLabelDisplay="auto"
              step={0.01}
              min={0.01}
              max={10}
              sx={{ width: '100%' }}
            />
            </Box>
        </Box>
      )}
      
      {alignment === "heatmap" && (
        <Box sx={{ mt: 2, width: 300, mb:1 }}>     
          <Box sx={{ display: 'flex', alignItems: 'center', mt: 0, mb:1}}>
            <Typography sx={{ mr: 1,  whiteSpace: 'nowrap' }} variant="body2">
              Heatmap Opacity
            </Typography>
            <Slider
              value={heatmapOpacity}
              onChange={handleOpacityChange}
              min={0.1}
              max={1}
              step={0.1}
              valueLabelDisplay="auto"
              valueLabelFormat={(value) => `${Math.round(value * 100)}%`}
              sx={{ width: '100%',}}
            />
          </Box>
          <Box sx={{ display: 'flex', alignItems: 'center', mt: 0, mb:1}}>
            <Typography sx={{ mr: 1,  whiteSpace: 'nowrap' }} variant="body2">
              Grid Size (microns)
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
        />
        </Box>


      )}

    </Box>
  );
}