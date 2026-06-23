import React, { useState } from 'react';
import {
  AppBar,
  Toolbar,
  Typography,
  IconButton,
  Link,
  Box,
  Snackbar,
  Alert,
  Tooltip
} from '@mui/material';
import { Icon } from '@iconify/react';

import { keyframes } from '@mui/system';

import { HEADER_HEIGHT, ICON_WIDTH, ICON_HEIGHT, ALLEN_COLORS } from '../config/constants';
import InfoDrawer from './Drawer';

interface HeaderBarProps {
  theme: any,
  mode: 'light' | 'dark';
  setMode: React.Dispatch<React.SetStateAction<'light' | 'dark'>>;
  title?: string;
  isTissueSelected: boolean;
  // Platform name of the selected tissue (e.g. "Xenium"); appended to the title.
  platform?: string;
  onDownloadImage: () => void;
  // Builds the shareable URL for the current view. When present and a tissue is
  // selected, a share button is shown that copies it to the clipboard.
  getShareUrl?: () => string;
  // Saves the current view to resume later. When present and a tissue is selected,
  // a save (bookmark) button is shown.
  onSaveView?: () => void;
  // Whether the selected dataset has cells/ and transcripts/ groups — gates the
  // corresponding sections in the help drawer.
  cellsAvailable: boolean;
  transcriptsAvailable: boolean;
}

// 1. Dynamically generate the CSS keyframe string based on the array length
const generatePulseKeyframes = () => {
  const numColors = ALLEN_COLORS.length;
  let frames = '';

  // Go from 0 to numColors so that the 100% mark loops perfectly back to index 0
  for (let i = 0; i <= numColors; i++) {
    const percent = (i / numColors) * 100;
    const color = ALLEN_COLORS[i % numColors];
    frames += `${percent}% { color: rgb(${color[0]}, ${color[1]}, ${color[2]}); }\n`;
  }

  return frames;
};

// 2. Inject the dynamic string into the keyframes utility
const pulseColors = keyframes`
  ${generatePulseKeyframes()}
`;

export const PulsingText = ({ children = 'immunology/' }: { children?: React.ReactNode }) => {
  return (
    <Typography
      component="span"
      variant="inherit"
      sx={{
        animation: `${pulseColors} 30s linear infinite`,
        fontWeight: 'bold'
      }}
    >
      {children}
    </Typography>
  );
};

export default function HeaderBar({ theme, mode, setMode, isTissueSelected, platform, getShareUrl, onSaveView, onDownloadImage, cellsAvailable, transcriptsAvailable }: HeaderBarProps) {

  // copied: link is on the clipboard. fallback: clipboard unavailable (e.g. HTTP
  // non-localhost) — show the URL for the user to copy manually.
  const [shareSnack, setShareSnack] = useState<{ open: boolean; copied: boolean; url: string }>({
    open: false, copied: false, url: '',
  });

  const handleShare = async () => {
    if (!getShareUrl) return;
    const url = getShareUrl();
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        setShareSnack({ open: true, copied: true, url });
        return;
      }
    } catch {
      // fall through to the manual-copy fallback below
    }
    setShareSnack({ open: true, copied: false, url });
  };

  const closeShareSnack = () => setShareSnack(prev => ({ ...prev, open: false }));

  return (
    <AppBar position="static"
      sx={{
        height: HEADER_HEIGHT, backgroundColor: '#000000',
        justifyContent: 'center',
        // The header is always dark (black bg), so use a light divider for the
        // thin outline — matches the sidebar's divider rule and stays visible in
        // both light and dark mode. (theme.palette.header was undefined → no border.)
        borderBottom: '1px solid rgba(255, 255, 255, 0.12)',
      }}>
      <Toolbar disableGutters sx={{ justifyContent: 'space-between', pl: '13px' }}>
        {/* Logo and Title */}
        <Box sx={{ display: 'flex', alignItems: 'center' }}>
          <Box sx={{ display: 'flex', alignItems: 'center', mr: 2 }}>
            <img
              src="ai-new-logo.png"
              alt="AI logo"
              height={42}
              style={{ marginRight: 0 }}
            />
          </Box>
          <Typography variant="h6">
            <PulsingText />{platform ? `spatial data explorer/${platform}` : 'spatial data explorer'}
          </Typography>
        </Box>

        {/* Right-side controls */}
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0 }}>
          {/* Study Link */}
          {/* <Link
            href="https://explore.allenimmunology.org/"
            target="_blank"
            underline="none"
            color="inherit"
            sx={{ display: 'flex', alignItems: 'center' }}
          >
            <Icon icon="fluent:document-one-page-beaker-16-regular" height={ICON_HEIGHT} />
            Study Overview
          </Link> */}
          {/* Image saver — download current view (only with a tissue loaded) */}
          {isTissueSelected && (
            <Tooltip title="Download current view as image with legends" placement="bottom" arrow>
              <IconButton onClick={onDownloadImage} sx={{ color: 'white' }}>
                <Icon icon="hugeicons:image-download-02" width={ICON_WIDTH} height={ICON_HEIGHT} />
              </IconButton>
            </Tooltip>
          )}

          {/* Share current view */}
          {isTissueSelected && getShareUrl && (
            <Tooltip title="Copy a shareable link to this view" placement="bottom" arrow>
              <IconButton
                onClick={handleShare}
                sx={{ color: 'white' }}>
                <Icon icon="ph:share-network" height={ICON_HEIGHT} />
              </IconButton>
            </Tooltip>
          )}

          {/* Save current view to resume later */}
          {isTissueSelected && onSaveView && (
            <Tooltip title="Save this view to resume on your next visit" placement="bottom" arrow>
              <IconButton onClick={onSaveView} sx={{ color: 'white' }}>
                <Icon icon="ph:bookmark-simple" height={ICON_HEIGHT} />
              </IconButton>
            </Tooltip>
          )}

          {/* Dark Mode Toggle */}
          <IconButton
            onClick={() => setMode((prev: 'light' | 'dark') => (prev === 'light' ? 'dark' : 'light'))}
            sx={{ color: 'white', }}>
            <Icon icon={mode === 'dark' ? 'ph:sun' : 'ph:moon'} height={ICON_HEIGHT}
            />
          </IconButton>

          {/* Help Button */}
          <InfoDrawer isTissueSelected={isTissueSelected} cellsAvailable={cellsAvailable} transcriptsAvailable={transcriptsAvailable} />

        </Box>
      </Toolbar>

      <Snackbar
        open={shareSnack.open}
        autoHideDuration={shareSnack.copied ? 3000 : null}
        onClose={closeShareSnack}
        anchorOrigin={{ vertical: 'top', horizontal: 'center' }}
      >
        {shareSnack.copied ? (
          <Alert severity="success" variant="filled" onClose={closeShareSnack}>
            Link copied
          </Alert>
        ) : (
          <Alert severity="info" variant="filled" onClose={closeShareSnack} sx={{ maxWidth: 480 }}>
            Copy this link:&nbsp;
            <Box component="span" sx={{ userSelect: 'all', wordBreak: 'break-all', fontFamily: 'monospace' }}>
              {shareSnack.url}
            </Box>
          </Alert>
        )}
      </Snackbar>
    </AppBar>
  );
}