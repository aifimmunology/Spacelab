import React from 'react';
import { Box, Typography } from '@mui/material';
import { VIRIDIS_STOPS, formatContinuousValue as formatValue } from '../utils/functions';

interface ContinuousColorBarProps {
  range: [number, number];
  label?: string;
  height?: number;
  // Color stops (low -> high); defaults to viridis when omitted.
  stops?: [number, number, number][];
  // 'vertical' draws a narrow bar with the max on top; `height` is then the bar's length.
  orientation?: 'horizontal' | 'vertical';
}

// Scale-bar legend for continuous cell annotations. Spans the full width of its
// container, with numeric min/max labels. Uses the optional custom gradient
// (viridis by default).
const ContinuousColorBar: React.FC<ContinuousColorBarProps> = ({
  range,
  label,
  height = 30,
  stops = VIRIDIS_STOPS,
  orientation = 'horizontal',
}) => {
  const [min, max] = range;

  const linearGradient = React.useMemo(() => {
    const rgb = stops.map(([r, g, b]) => `rgb(${r}, ${g}, ${b})`);
    const direction = orientation === 'vertical' ? 'to top' : 'to right';
    return `linear-gradient(${direction}, ${rgb.join(', ')})`;
  }, [stops, orientation]);

  const rangeIsValid = Number.isFinite(min) && Number.isFinite(max);
  const singleValue = rangeIsValid && min === max;

  if (orientation === 'vertical') {
    const tick = {
      color: 'text.secondary',
      fontSize: '0.6875rem',
      lineHeight: 1,
      fontVariantNumeric: 'tabular-nums',
    } as const;
    return (
      <Box sx={{ display: 'flex', gap: 0.75, mt: 0.75, height }}>
        <Box sx={{ width: 8, borderRadius: 4, background: linearGradient }} />
        <Box
          sx={{
            display: 'flex',
            flexDirection: 'column',
            justifyContent: singleValue ? 'center' : 'space-between',
          }}
        >
          <Typography sx={tick}>{formatValue(singleValue ? min : max)}</Typography>
          {!singleValue && <Typography sx={tick}>{formatValue(min)}</Typography>}
        </Box>
      </Box>
    );
  }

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
