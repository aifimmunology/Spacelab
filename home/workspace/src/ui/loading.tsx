import { Box, Typography, useTheme } from '@mui/material';
import { keyframes } from '@mui/system';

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
                        borderColor: theme.palette.mode === 'dark' ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.05)',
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
            <Typography
                variant="body2"
                sx={{
                    color: 'text.secondary',
                    fontWeight: 500,
                    animation: `${pulse} 2s ease-in-out infinite`,
                }}
            >
                {text}
            </Typography>
        </Box>
    );
}