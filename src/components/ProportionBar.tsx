import type React from 'react';
import { Box, Tooltip } from '@mui/material';
import { EASE_OUT, enter, growX } from '../ui/motion';

export interface ProportionSegment {
  label: string;
  count: number;
  color: [number, number, number];
}

interface ProportionBarProps {
  segments: ProportionSegment[];
  height?: number;
}

// A stacked horizontal bar showing the relative proportion of each segment.
// Segments use the same colors/order as the corresponding legend. Hovering a
// segment shows its label, count, and percentage of the total.
const ProportionBar: React.FC<ProportionBarProps> = ({ segments, height = 16 }) => {
  const total = segments.reduce((sum, seg) => sum + seg.count, 0);
  if (total === 0) return null;

  return (
    <Box
      sx={{
        display: 'flex',
        width: '100%',
        height,
        borderRadius: 1,
        overflow: 'hidden',
        boxShadow: 1,
        marginBottom: 2,
        transformOrigin: 'left',
        ...enter(growX, { duration: 600, easing: EASE_OUT }),
      }}
    >
      {segments.map((seg, i) => {
        if (seg.count <= 0) return null;
        const pct = (seg.count / total) * 100;
        const [r, g, b] = seg.color;
        return (
          <Tooltip
            key={`${seg.label}-${i}`}
            arrow
            title={`${seg.label}: ${seg.count.toLocaleString()} (${pct.toFixed(1)}%)`}
          >
            <Box
              sx={{
                flex: `0 0 ${pct}%`,
                height: '100%',
                backgroundColor: `rgb(${r}, ${g}, ${b})`,
                transition: `flex-basis 500ms ${EASE_OUT}`,
                cursor: 'pointer',
                '&:hover': { filter: 'brightness(1.2)' },
              }}
            />
          </Tooltip>
        );
      })}
    </Box>
  );
};

export default ProportionBar;
