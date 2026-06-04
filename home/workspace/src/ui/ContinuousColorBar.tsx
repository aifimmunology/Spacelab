import React from 'react';
import { Box, Typography } from '@mui/material';
import { VIRIDIS_STOPS, formatContinuousValue as formatValue } from '../utils/functions';

interface ContinuousColorBarProps {
  range: [number, number];
  label?: string;
  width?: number;
  height?: number;
}

// Viridis scale-bar legend for continuous cell annotations. Matches the
// transcripts heatmap legend style, with numeric min/max labels.
const ContinuousColorBar: React.FC<ContinuousColorBarProps> = ({
  range,
  label,
  width = 175,
  height = 30,
}) => {
  const [min, max] = range;

  const linearGradient = React.useMemo(() => {
    const rgb = VIRIDIS_STOPS.map(([r, g, b]) => `rgb(${r}, ${g}, ${b})`);
    return `linear-gradient(to right, ${rgb.join(', ')})`;
  }, []);

  const rangeIsValid = Number.isFinite(min) && Number.isFinite(max);
  const singleValue = rangeIsValid && min === max;

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', mt: 1 }}>
      {label && (
        <Typography variant="body2" sx={{ mb: 1, whiteSpace: 'nowrap' }}>
          {label}
        </Typography>
      )}

      <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: width + 10 }}>
        <Box
          sx={{
            width,
            height,
            borderRadius: 1,
            background: linearGradient,
            boxShadow: 1,
          }}
        />
        <Box sx={{ width, display: 'flex', justifyContent: singleValue ? 'center' : 'space-between', mt: 0.5 }}>
          {singleValue ? (
            <Typography variant="caption" color="text.secondary">
              {formatValue(min)}
            </Typography>
          ) : (
            <>
              <Typography variant="caption" color="text.secondary">
                {formatValue(min)}
              </Typography>
              <Typography variant="caption" color="text.secondary">
                {formatValue(max)}
              </Typography>
            </>
          )}
        </Box>
      </Box>
    </Box>
  );
};

export default ContinuousColorBar;
