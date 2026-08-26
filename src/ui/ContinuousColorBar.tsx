import React from 'react';
import { Box, Typography } from '@mui/material';
import { VIRIDIS_STOPS, formatContinuousValue as formatValue } from '../utils/functions';

interface ContinuousColorBarProps {
  range: [number, number];
  label?: string;
  height?: number;
  // Color stops (low -> high); defaults to viridis when omitted.
  stops?: [number, number, number][];
}

// Scale-bar legend for continuous cell annotations. Spans the full width of its
// container, with numeric min/max labels. Uses the optional custom gradient
// (viridis by default).
const ContinuousColorBar: React.FC<ContinuousColorBarProps> = ({
  range,
  label,
  height = 30,
  stops = VIRIDIS_STOPS,
}) => {
  const [min, max] = range;

  const linearGradient = React.useMemo(() => {
    const rgb = stops.map(([r, g, b]) => `rgb(${r}, ${g}, ${b})`);
    return `linear-gradient(to right, ${rgb.join(', ')})`;
  }, [stops]);

  const rangeIsValid = Number.isFinite(min) && Number.isFinite(max);
  const singleValue = rangeIsValid && min === max;

  return (
    <Box
      sx={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch', mt: 1, width: '100%' }}
    >
      {label && (
        <Typography variant="body2" sx={{ mb: 1, whiteSpace: 'nowrap' }}>
          {label}
        </Typography>
      )}

      <Box
        sx={{
          width: '100%',
          height,
          borderRadius: 1,
          background: linearGradient,
          boxShadow: 1,
        }}
      />
      <Box
        sx={{
          width: '100%',
          display: 'flex',
          justifyContent: singleValue ? 'center' : 'space-between',
          mt: 0.5,
        }}
      >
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
  );
};

export default ContinuousColorBar;
