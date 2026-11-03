import React from 'react';
import { Box, Tooltip } from '@mui/material';
import {
  histogramBinIndex,
  interpolateStops,
  VIRIDIS_STOPS,
  formatContinuousValue,
} from '../utils/functions';
import { EASE_OUT, enter, growY } from '../ui/motion';

interface ValueHistogramProps {
  values: Float32Array;
  range: [number, number];
  bins?: number;
  width?: number | string;
  height?: number;
  // Color stops (low -> high); defaults to viridis when omitted.
  stops?: [number, number, number][];
}

// Distribution of continuous per-cell values, drawn as a histogram whose bars
// are colored by bin position so it lines up with the color scale bar.
const ValueHistogram: React.FC<ValueHistogramProps> = ({
  values,
  range,
  bins = 40,
  width = '100%',
  height = 50,
  stops = VIRIDIS_STOPS,
}) => {
  const [min, max] = range;

  const counts = React.useMemo(() => {
    const out = new Array(bins).fill(0);
    if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return out;
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      if (!Number.isFinite(v)) continue;
      out[histogramBinIndex(v, min, max, bins)] += 1;
    }
    return out;
  }, [values, min, max, bins]);

  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return null;

  const maxCount = Math.max(1, ...counts);

  return (
    <Box sx={{ width, height, display: 'flex', alignItems: 'flex-end', gap: '1px' }}>
      {counts.map((c, i) => {
        const t = bins > 1 ? i / (bins - 1) : 0.5;
        const [r, g, b] = interpolateStops(t, stops);
        const binLo = min + (i / bins) * (max - min);
        const binHi = min + ((i + 1) / bins) * (max - min);
        return (
          <Tooltip
            key={i}
            title={`${formatContinuousValue(binLo)}–${formatContinuousValue(binHi)}: ${c.toLocaleString()}`}
          >
            <Box
              sx={{
                flex: 1,
                height: `${(c / maxCount) * 100}%`,
                minHeight: c > 0 ? '1px' : 0,
                backgroundColor: `rgb(${r}, ${g}, ${b})`,
                transformOrigin: 'bottom',
                transition: `height 450ms ${EASE_OUT}`,
                ...enter(growY, { duration: 500, delay: Math.min(i, 40) * 10 }),
              }}
            />
          </Tooltip>
        );
      })}
    </Box>
  );
};

export default ValueHistogram;
