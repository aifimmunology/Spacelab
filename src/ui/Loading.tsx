import { Box, Typography, useTheme } from '@mui/material';
import { keyframes } from '@mui/system';

import { EASE_SPRING, enter, riseIn } from './motion';

const spin = keyframes`
  0% { transform: rotate(0deg); }
  100% { transform: rotate(360deg); }
`;

const pulse = keyframes`
  0% { opacity: 0.5; }
  50% { opacity: 1; }
  100% { opacity: 0.5; }
`;

export default function CustomLoadingCircle({ size, text }: { size: number; text: string }) {
  const theme = useTheme();

  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
      <Box
        sx={{
          position: 'relative',
          width: size,
          height: size,
        }}
      >
        {/* Background Track (Muted) */}
        <Box
          sx={{
            position: 'absolute',
            inset: 0,
            border: '3px solid',
            borderColor:
              theme.palette.mode === 'dark' ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.05)',
            borderRadius: '50%',
          }}
        />
        {/* Foreground Spinner (Primary Color) */}
        <Box
          sx={{
            position: 'absolute',
            inset: 0,
            border: '3px solid transparent',
            borderTopColor: theme.palette.primary.main,
            borderRightColor: theme.palette.primary.main,
            borderRadius: '50%',
            animation: `${spin} 1s cubic-bezier(0.4, 0, 0.2, 1) infinite`,
          }}
        />
      </Box>

      {/* Pulsing Text */}
      {/* Keyed by text so a new status line rises in rather than swapping. */}
      <Typography
        key={text}
        variant="body2"
        sx={{
          color: 'text.secondary',
          fontWeight: 500,
          animation: `${riseIn} 360ms ${EASE_SPRING} backwards, ${pulse} 2s ease-in-out 360ms infinite`,
        }}
      >
        {text}
      </Typography>
    </Box>
  );
}

// The floating status pill at the top of a canvas (image tiles, cell polygons,
// the UMAP): centered in its positioned parent. `delay` keeps it invisible for
// waits that usually finish first, so quick ones never flash it.
export function LoadingPill({ text, delay = 0 }: { text: string; delay?: number }) {
  return <LoadingPills texts={[text]} delay={delay} />;
}

// Several waits at once, one pill each, stacked. Keyed by text, so a pill that
// finishes leaves without the others re-entering.
export function LoadingPills({ texts, delay = 0 }: { texts: string[]; delay?: number }) {
  return (
    <Box
      sx={{
        position: 'absolute',
        top: 12,
        left: 0,
        right: 0,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 0.75,
        zIndex: 10,
        pointerEvents: 'none',
      }}
    >
      {texts.map((text) => (
        <Box
          key={text}
          sx={{
            px: 1.5,
            py: 0.75,
            borderRadius: 1,
            backgroundColor: 'background.paper',
            boxShadow: 3,
            opacity: 0.92,
            ...enter(riseIn, { delay }),
          }}
        >
          <CustomLoadingCircle size={16} text={text} />
        </Box>
      ))}
    </Box>
  );
}
