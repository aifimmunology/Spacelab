import type React from 'react';
import { Box, Tooltip, Typography } from '@mui/material';

import { EASE_OUT, enter, growX } from '../ui/motion';

interface ProportionBarRowProps {
  label: string;
  // Text after the label, e.g. "(1,234) (12.3%)".
  detail: string;
  // How much of the track the bar fills, 0-100.
  widthPct: number;
  color: [number, number, number];
  // A hidden / inactive row: the bar and text fade.
  dimmed?: boolean;
  tooltip?: string;
  // Delay (ms) of the bar's grow-in, for cascading a list of rows.
  enterDelay?: number;
}

// One legend row's bar: a faint full-width track, a colored bar growing from the
// left, and a right-justified "label detail" overlaid on it. Shared by the cells
// legend and the lasso charts so they read the same.
const ProportionBarRow: React.FC<ProportionBarRowProps> = ({
  label,
  detail,
  widthPct,
  color,
  dimmed = false,
  tooltip,
  enterDelay = 0,
}) => {
  const [r, g, b] = color;
  const fill = `rgba(${r}, ${g}, ${b}, ${dimmed ? 0.2 : 0.6})`;
  const row = (
    <Box
      sx={{
        position: 'relative',
        flexGrow: 1,
        height: '100%',
        ml: 0.5,
        borderRadius: 1,
        overflow: 'hidden',
        display: 'flex',
        alignItems: 'center',
      }}
    >
      {/* full-width transparent grey track */}
      <Box sx={{ position: 'absolute', inset: 0, backgroundColor: 'rgba(128,128,128,0.15)' }} />
      {/* proportion bar growing from the left; scaled rather than sized so
          count changes glide on the compositor */}
      <Box
        sx={{
          position: 'absolute',
          inset: 0,
          transformOrigin: 'left',
          // Floor ≈ the 4px stub the old 2px border drew for tiny categories.
          transform: `scaleX(${Math.min(1, Math.max(0.012, widthPct / 100))})`,
          backgroundColor: fill,
          transition: `transform 500ms ${EASE_OUT}, background-color 200ms`,
          ...enter(growX, { duration: 600, delay: enterDelay, easing: EASE_OUT }),
        }}
      />

      {/* right-justified label overlaid on the bar */}
      <Typography
        variant="body2"
        sx={{
          position: 'relative',
          width: '100%',
          opacity: dimmed ? 0.5 : 1,
          transition: 'opacity 200ms',
          textAlign: 'right',
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          px: 0.75,
          fontSize: '0.75rem',
          lineHeight: 1.2,
        }}
      >
        <Box component="span" sx={{ fontWeight: 'bold' }}>
          {label}
        </Box>{' '}
        <Box component="span" sx={{ fontSize: '0.9em' }}>
          {detail}
        </Box>
      </Typography>
    </Box>
  );
  return tooltip ? <Tooltip title={tooltip}>{row}</Tooltip> : row;
};

export default ProportionBarRow;
