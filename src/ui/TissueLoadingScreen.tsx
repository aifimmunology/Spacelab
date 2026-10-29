import { useEffect, useState } from 'react';
import { Box, useTheme } from '@mui/material';

import CustomLoadingCircle from './Loading';
import { EASE_OUT, enter, zoomIn } from './motion';

// Messages cycled slowly while loading, in the rough order things resolve.
const LOADING_MESSAGES = [
  'loading tissue...',
  'fetching markers...',
  'drawing cells...',
  'counting transcripts...',
  'admiring colors...',
];

const MESSAGE_INTERVAL_MS = 2000;

// Loading state shown while a selected tissue's OME-Zarr image + cell polygons
// load. Deliberately minimal: the app's existing single-arc spinner, centered,
// with a slowly cycling status message.
export default function TissueLoadingScreen({ heightOffset = 0 }: { heightOffset?: number }) {
  const theme = useTheme();
  const [messageIndex, setMessageIndex] = useState(0);

  useEffect(() => {
    const id = setInterval(() => {
      setMessageIndex((prev) => (prev + 1) % LOADING_MESSAGES.length);
    }, MESSAGE_INTERVAL_MS);
    return () => clearInterval(id);
  }, []);

  return (
    <Box
      sx={{
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        width: '100%',
        height: `calc(100vh - ${heightOffset}px)`,
        backgroundColor: theme.palette.background.default,
        ...enter(zoomIn, { duration: 400, easing: EASE_OUT }),
      }}
    >
      <CustomLoadingCircle size={28} text={LOADING_MESSAGES[messageIndex]} />
    </Box>
  );
}
