import type React from 'react';
import { Box, Tooltip, Typography } from '@mui/material';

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
      {/* proportion bar growing from the left */}
      <Box
        sx={{
          position: 'absolute',
          left: 0,
          top: 0,
          bottom: 0,
          width: `${widthPct}%`,
          border: `2px solid ${fill}`,
          backgroundColor: fill,
        }}
      />

      {/* right-justified label overlaid on the bar */}
      <Typography
        variant="body2"
        sx={{
          position: 'relative',
          width: '100%',
          opacity: dimmed ? 0.5 : 1,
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
