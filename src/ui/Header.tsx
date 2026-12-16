import React, { useState } from 'react';
import {
  AppBar,
  Toolbar,
  Typography,
  IconButton,
  Box,
  Snackbar,
  Alert,
  Button,
  Menu,
  MenuItem,
  Popover,
  TextField,
  Stack,
  Tooltip,
  Checkbox,
  FormControlLabel,
} from '@mui/material';
import { Icon } from '@iconify/react';

import { keyframes } from '@mui/system';

import { HEADER_HEIGHT, ICON_WIDTH, ICON_HEIGHT, ALLEN_COLORS } from '../config/constants';
import InfoDrawer from './Drawer';
import ShareLinkDialog from './ShareLinkDialog';
import { EASE_SPRING, enter, popIn, spinIn } from './motion';

// Dark mode keeps what MUI used to paint here (black plus its 9% white elevation
// overlay = rgb(23, 23, 23)). Light mode is a step lighter: white text and icons
// still sit at ~10:1 against it, so nothing on the header needs to change colour.
const HEADER_BACKGROUND = { dark: '#171717', light: '#404040' } as const;

const GITHUB_URL = 'https://github.com/aifimmunology/Spacelab';
const DOCS_URL = 'https://aifimmunology.github.io/Spacelab/';
const APPS_URL = 'https://apps.allenimmunology.org/aifi/tools/spacelab/';

// mdi:github, inlined: the bundled icons.json holds only material-symbols-light,
// and naming an mdi icon by string would fetch it from api.iconify.design at
// runtime (breaks offline installs).
const MDI_GITHUB = {
  width: 24,
  height: 24,
  body: '<path fill="currentColor" d="M12 2A10 10 0 0 0 2 12c0 4.42 2.87 8.17 6.84 9.5c.5.08.66-.23.66-.5v-1.69c-2.77.6-3.36-1.34-3.36-1.34c-.46-1.16-1.11-1.47-1.11-1.47c-.91-.62.07-.6.07-.6c1 .07 1.53 1.03 1.53 1.03c.87 1.52 2.34 1.07 2.91.83c.09-.65.35-1.09.63-1.34c-2.22-.25-4.55-1.11-4.55-4.92c0-1.11.38-2 1.03-2.71c-.1-.25-.45-1.29.1-2.64c0 0 .84-.27 2.75 1.02c.79-.22 1.65-.33 2.5-.33s1.71.11 2.5.33c1.91-1.29 2.75-1.02 2.75-1.02c.55 1.35.2 2.39.1 2.64c.65.71 1.03 1.6 1.03 2.71c0 3.82-2.34 4.66-4.57 4.91c.36.31.69.92.69 1.85V21c0 .27.16.59.67.5C19.14 20.16 22 16.42 22 12A10 10 0 0 0 12 2"/>',
};

// The dropdown caret on the header's menu buttons flips up while its menu is open.
// The caret is dropped on a phone, where the header has no room for it.
const caretSx = (open: boolean) => ({
  '& .MuiButton-endIcon': {
    display: { xs: 'none', sm: 'inherit' },
    transition: `transform 260ms ${EASE_SPRING}`,
    transform: open ? 'rotate(180deg)' : 'none',
  },
});

interface HeaderBarProps {
  theme: any;
  mode: 'light' | 'dark';
  setMode: React.Dispatch<React.SetStateAction<'light' | 'dark'>>;
  title?: string;
  isTissueSelected: boolean;
  // Platform name of the selected tissue (e.g. "Xenium"); appended to the title.
  platform?: string;
  onDownloadImage: (includeLegend: boolean) => void;
  // Builds the shareable URL for the current view. When present and a tissue is
  // selected, a share button is shown that copies it to the clipboard.
  getShareUrl?: () => string;
  // Saves the current view to resume later, with an optional user-supplied name.
  // When present and a tissue is selected, a save (bookmark) button is shown.
  onSaveView?: (name?: string) => void;
  // Whether the selected dataset has cells/ and transcripts/ groups — gates the
  // corresponding sections in the help drawer.
  cellsAvailable: boolean;
  transcriptsAvailable: boolean;
  // Hides the entire UI chrome (header, sidebar, minimap) for a clean view; the
  // scale bar stays and a floating button brings the UI back. Shown only when a
  // tissue is selected.
  onHideUI?: () => void;
  // Opens the "connect a data source" prompt on the landing page (to switch to
  // a different bucket, or reconnect one) — navigates back to the landing page
  // first if a tissue is currently open.
  onConnectDataSource?: () => void;
  // Returns to the tissue selection (gallery) page.
  onReturnToSelection?: () => void;
  // Resets the camera to the full-tissue view.
  onResetViewport?: () => void;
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
        fontWeight: 'bold',
        // Respect the user's reduced-motion preference: only run the looping
        // color animation when motion is welcome (otherwise the text stays a
        // static color).
        '@media (prefers-reduced-motion: no-preference)': {
          animation: `${pulseColors} 30s linear infinite`,
        },
      }}
    >
      {children}
    </Typography>
  );
};

export default function HeaderBar({
  mode,
  setMode,
  isTissueSelected,
  getShareUrl,
  onSaveView,
  onDownloadImage,
  cellsAvailable,
  transcriptsAvailable,
  onHideUI,
  onConnectDataSource,
  onReturnToSelection,
  onResetViewport,
}: HeaderBarProps) {
  // copied: link is on the clipboard. fallback: clipboard unavailable (e.g. HTTP
  // non-localhost) — show the URL for the user to copy manually.
  const [shareSnack, setShareSnack] = useState<{ open: boolean; copied: boolean; url: string }>({
    open: false,
    copied: false,
    url: '',
  });

  // Anchor for the "Share" dropdown menu (null when closed).
  const [shareAnchor, setShareAnchor] = useState<null | HTMLElement>(null);
  const shareOpen = Boolean(shareAnchor);

  const handleShare = async () => {
    setShareAnchor(null);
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

  // Anchor for the "Save" dropdown menu (null when closed).
  const [saveAnchor, setSaveAnchor] = useState<null | HTMLElement>(null);
  const saveOpen = Boolean(saveAnchor);
  // Ref to the Save button so the bookmark popover can anchor to it once the
  // dropdown menu has closed (the menu item is gone by then).
  const saveButtonRef = React.useRef<HTMLButtonElement>(null);

  // Bookmark popover: anchor + the in-progress optional name.
  const [bookmarkAnchor, setBookmarkAnchor] = useState<null | HTMLElement>(null);
  const [bookmarkName, setBookmarkName] = useState('');

  const openBookmark = () => {
    setSaveAnchor(null);
    setBookmarkName('');
    setBookmarkAnchor(saveButtonRef.current);
  };

  const cancelBookmark = () => setBookmarkAnchor(null);

  const confirmBookmark = () => {
    onSaveView?.(bookmarkName.trim() || undefined);
    setBookmarkAnchor(null);
  };

  // Download-image popover: anchor + whether to include the legend in the export.
  const [downloadAnchor, setDownloadAnchor] = useState<null | HTMLElement>(null);
  const [includeLegend, setIncludeLegend] = useState(true);

  const openDownload = () => {
    setSaveAnchor(null);
    setIncludeLegend(true);
    setDownloadAnchor(saveButtonRef.current);
  };

  const cancelDownload = () => setDownloadAnchor(null);

  const confirmDownload = () => {
    onDownloadImage(includeLegend);
    setDownloadAnchor(null);
  };

  const closeShareSnack = () => setShareSnack((prev) => ({ ...prev, open: false }));

  return (
    <AppBar
      position="static"
      sx={{
        height: HEADER_HEIGHT,
        // Pinned per mode, with MUI's dark-mode elevation overlay switched off so
        // the colour is exactly what is set here (light mode has no overlay and
        // would otherwise come out pure black).
        backgroundColor: HEADER_BACKGROUND[mode],
        backgroundImage: 'none',
        justifyContent: 'center',
        // The header is always dark, so use a light divider for the thin outline —
        // matches the sidebar's divider rule and stays visible in both light and
        // dark mode. (theme.palette.header was undefined → no border.)
        borderBottom: '1px solid rgba(255, 255, 255, 0.12)',
      }}
    >
      <Toolbar disableGutters sx={{ justifyContent: 'space-between', pl: '13px', gap: 1 }}>
        {/* Logo and Title */}
        <Box sx={{ display: 'flex', alignItems: 'center', minWidth: 0 }}>
          <Tooltip title="Spacelab at Allen Institute" arrow>
            <Box
              component="a"
              href={APPS_URL}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Spacelab at Allen Institute"
              sx={{
                display: 'flex',
                alignItems: 'center',
                mr: { xs: 1, sm: 2 },
                flexShrink: 0,
                borderRadius: 1,
                transition: 'opacity 150ms',
                '&:hover': { opacity: 0.8 },
                '&:focus-visible': { outline: '2px solid white', outlineOffset: 2 },
              }}
            >
              <img src="ai-new-logo.png" alt="Allen Institute logo" height={42} />
            </Box>
          </Tooltip>
          <Typography
            variant="h6"
            noWrap
            sx={{
              minWidth: 0,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              fontSize: { xs: '0.95rem', sm: '1.25rem' },
              // Squeezed to a stub beside the viewer's buttons on a phone: hidden there.
              display: { xs: isTissueSelected ? 'none' : 'block', sm: 'block' },
            }}
          >
            {/* The logo already says it; the room goes to the name on a phone. */}
            <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>
              allen institute/
            </Box>
            <PulsingText />
            spacelab
          </Typography>
        </Box>

        {/* Right-side controls */}
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0, flexShrink: 0 }}>
          {/* Study Link */}
          {/* <Link
            href="https://explore.allenimmunology.org/"
            target="_blank"
            underline="none"
            color="inherit"
            sx={{ display: 'flex', alignItems: 'center' }}
          >
            <Icon icon="material-symbols-light:science-outline" height={ICON_HEIGHT} />
            Study Overview
          </Link> */}
          {isTissueSelected && onReturnToSelection && (
            <Button
              onClick={onReturnToSelection}
              aria-label="Gallery"
              startIcon={
                <Icon
                  icon="material-symbols-light:grid-view-outline-rounded"
                  height={20}
                  style={{ display: 'block' }}
                />
              }
              sx={{
                color: 'white',
                minWidth: { xs: 'auto', sm: 64 },
                px: { xs: 0.75, sm: 1 },
                '& .MuiButton-startIcon': { mr: { xs: 0, sm: 1 } },
                ...enter(popIn),
              }}
            >
              <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>
                Gallery
              </Box>
            </Button>
          )}
          {/* Share dropdown — download image, copy link and bookmark view */}
          {isTissueSelected && (
            <>
              <Button
                onClick={(e) => setShareAnchor(e.currentTarget)}
                aria-label="Share"
                startIcon={
                  <Icon
                    icon="material-symbols-light:share-outline"
                    height={20}
                    style={{ display: 'block' }}
                  />
                }
                endIcon={
                  <Icon
                    icon="material-symbols-light:keyboard-arrow-down"
                    height={16}
                    style={{ display: 'block' }}
                  />
                }
                sx={{
                  color: 'white',
                  minWidth: { xs: 'auto', sm: 64 },
                  px: { xs: 0.75, sm: 1 },
                  '& .MuiButton-startIcon': { mr: { xs: 0, sm: 1 } },
                  ...caretSx(shareOpen),
                  ...enter(popIn, { delay: 50 }),
                }}
              >
                <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>
                  Share
                </Box>
              </Button>
              <Menu
                anchorEl={shareAnchor}
                open={shareOpen}
                onClose={() => setShareAnchor(null)}
                anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
                transformOrigin={{ vertical: 'top', horizontal: 'right' }}
                slotProps={{ paper: { sx: { border: '1px solid rgba(255, 255, 255, 0.12)' } } }}
              >
                {getShareUrl && (
                  <MenuItem onClick={handleShare} sx={{ gap: 1 }}>
                    <Icon icon="material-symbols-light:link" height={ICON_HEIGHT} />
                    Copy sharable link to view
                  </MenuItem>
                )}
              </Menu>
            </>
          )}

          {isTissueSelected && onSaveView && (
            <>
              <Button
                ref={saveButtonRef}
                onClick={(e) => setSaveAnchor(e.currentTarget)}
                aria-label="Save"
                startIcon={
                  <Icon
                    icon="material-symbols-light:download"
                    height={20}
                    style={{ display: 'block' }}
                  />
                }
                endIcon={
                  <Icon
                    icon="material-symbols-light:keyboard-arrow-down"
                    height={16}
                    style={{ display: 'block' }}
                  />
                }
                sx={{
                  color: 'white',
                  minWidth: { xs: 'auto', sm: 64 },
                  px: { xs: 0.75, sm: 1 },
                  '& .MuiButton-startIcon': { mr: { xs: 0, sm: 1 } },
                  // The bookmark and download popovers hang off this button after
                  // its menu closes, so the caret stays up while either is open.
                  ...caretSx(saveOpen || !!bookmarkAnchor || !!downloadAnchor),
                  ...enter(popIn, { delay: 75 }),
                }}
              >
                <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>
                  Save
                </Box>
              </Button>
              <Menu
                anchorEl={saveAnchor}
                open={saveOpen}
                onClose={() => setSaveAnchor(null)}
                anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
                transformOrigin={{ vertical: 'top', horizontal: 'right' }}
                slotProps={{ paper: { sx: { border: '1px solid rgba(255, 255, 255, 0.12)' } } }}
              >
                <MenuItem onClick={openDownload} sx={{ gap: 1 }}>
                  <Icon
                    icon="material-symbols-light:photo-camera-outline"
                    width={ICON_WIDTH}
                    height={ICON_HEIGHT}
                  />
                  Capture view as image
                </MenuItem>
                <MenuItem onClick={openBookmark} sx={{ gap: 1, alignItems: 'center' }}>
                  <Icon icon="material-symbols-light:bookmark-outline" height={ICON_HEIGHT} />
                  Bookmark view to homepage
                </MenuItem>
              </Menu>
              <Popover
                open={Boolean(downloadAnchor)}
                anchorEl={downloadAnchor}
                onClose={cancelDownload}
                anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
                transformOrigin={{ vertical: 'top', horizontal: 'right' }}
                slotProps={{
                  paper: {
                    sx: { border: '1px solid rgba(255, 255, 255, 0.12)', p: 2, width: 260 },
                  },
                }}
              >
                <Stack spacing={1.5}>
                  <Typography variant="subtitle2">Download image</Typography>
                  <FormControlLabel
                    sx={{ ml: 0 }}
                    control={
                      <Checkbox
                        checked={includeLegend}
                        onChange={(e) => setIncludeLegend(e.target.checked)}
                        size="small"
                        sx={{ p: 0.5, ml: -0.5 }}
                      />
                    }
                    label={<Typography variant="body2">Include legend</Typography>}
                  />
                  <Stack direction="row" spacing={1} sx={{ justifyContent: 'flex-end' }}>
                    <Button onClick={cancelDownload} color="inherit" size="small">
                      Cancel
                    </Button>
                    <Button onClick={confirmDownload} variant="contained" size="small">
                      Download
                    </Button>
                  </Stack>
                </Stack>
              </Popover>
              <Popover
                open={Boolean(bookmarkAnchor)}
                anchorEl={bookmarkAnchor}
                onClose={cancelBookmark}
                anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
                transformOrigin={{ vertical: 'top', horizontal: 'right' }}
                slotProps={{
                  paper: {
                    sx: { border: '1px solid rgba(255, 255, 255, 0.12)', p: 2, width: 300 },
                  },
                }}
              >
                <Stack spacing={2}>
                  <TextField
                    label="Name or description (optional)"
                    size="small"
                    fullWidth
                    autoFocus
                    value={bookmarkName}
                    onChange={(e) => setBookmarkName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') confirmBookmark();
                    }}
                  />
                  <Stack direction="row" spacing={1} sx={{ justifyContent: 'flex-end' }}>
                    <Button onClick={cancelBookmark} color="inherit">
                      Cancel
                    </Button>
                    <Button onClick={confirmBookmark} variant="contained">
                      Save
                    </Button>
                  </Stack>
                </Stack>
              </Popover>
            </>
          )}

          {isTissueSelected && onSaveView && onHideUI && (
            <Box
              aria-hidden
              sx={{
                alignSelf: 'center',
                height: 24,
                mx: { xs: 0.5, sm: 1 },
                borderLeft: '1px solid rgba(255, 255, 255, 0.12)',
              }}
            />
          )}

          {isTissueSelected && onResetViewport && (
            <Tooltip title="Reset view to full tissue" arrow>
              <IconButton
                onClick={onResetViewport}
                aria-label="Reset view to full tissue"
                sx={{ color: 'white', p: { xs: 0.75, sm: 1 }, ...enter(popIn, { delay: 100 }) }}
              >
                <Icon icon="material-symbols-light:zoom-out-rounded" height={ICON_HEIGHT} />
              </IconButton>
            </Tooltip>
          )}

          {/* Hide UI (clean view) */}
          {isTissueSelected && onHideUI && (
            <Tooltip title="Hide interface" arrow>
              <IconButton
                onClick={onHideUI}
                aria-label="Hide interface"
                sx={{ color: 'white', p: { xs: 0.75, sm: 1 }, ...enter(popIn, { delay: 150 }) }}
              >
                <Icon icon="material-symbols-light:fullscreen-rounded" height={ICON_HEIGHT} />
              </IconButton>
            </Tooltip>
          )}

          {/* Connect a data source (switch/reconnect a bucket) */}
          {onConnectDataSource && (
            <Tooltip title="Connect a data source" arrow>
              <IconButton
                onClick={onConnectDataSource}
                aria-label="Connect a data source"
                sx={{
                  color: 'white',
                  p: { xs: 0.75, sm: 1 },
                  // No room beside the viewer's buttons on a phone; the gallery has it.
                  ...(isTissueSelected && { display: { xs: 'none', sm: 'inline-flex' } }),
                }}
              >
                <Icon icon="material-symbols-light:database-outline" height={ICON_HEIGHT} />
              </IconButton>
            </Tooltip>
          )}

          {/* Docs and GitHub links. No room beside the viewer's buttons on a phone. */}
          {(
            [
              {
                label: 'Documentation',
                href: DOCS_URL,
                icon: 'material-symbols-light:docs-outline',
              },
              { label: 'GitHub repository', href: GITHUB_URL, icon: MDI_GITHUB },
            ] as const
          ).map(({ label, href, icon }) => (
            <Tooltip key={label} title={label} arrow>
              <IconButton
                component="a"
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={label}
                sx={{
                  color: 'white',
                  p: { xs: 0.75, sm: 1 },
                  ...(isTissueSelected && { display: { xs: 'none', sm: 'inline-flex' } }),
                }}
              >
                <Icon icon={icon} height={ICON_HEIGHT} />
              </IconButton>
            </Tooltip>
          ))}

          {/* Dark Mode Toggle */}
          <IconButton
            onClick={() =>
              setMode((prev: 'light' | 'dark') => (prev === 'light' ? 'dark' : 'light'))
            }
            aria-label={mode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            sx={{ color: 'white', p: { xs: 0.75, sm: 1 } }}
          >
            <Box
              component="span"
              key={mode}
              sx={{ display: 'flex', ...enter(spinIn, { duration: 450 }) }}
            >
              <Icon
                icon={
                  mode === 'dark'
                    ? 'material-symbols-light:light-mode-outline'
                    : 'material-symbols-light:dark-mode-outline'
                }
                height={ICON_HEIGHT}
              />
            </Box>
          </IconButton>

          {/* Help Button */}
          <InfoDrawer
            isTissueSelected={isTissueSelected}
            cellsAvailable={cellsAvailable}
            transcriptsAvailable={transcriptsAvailable}
            canConnectDataSource={!!onConnectDataSource}
          />
        </Box>
      </Toolbar>

      <Snackbar
        open={shareSnack.open && shareSnack.copied}
        autoHideDuration={3000}
        onClose={closeShareSnack}
        anchorOrigin={{ vertical: 'top', horizontal: 'center' }}
      >
        <Alert severity="success" variant="filled" onClose={closeShareSnack}>
          Link copied
        </Alert>
      </Snackbar>

      <ShareLinkDialog
        open={shareSnack.open && !shareSnack.copied}
        url={shareSnack.url}
        onClose={closeShareSnack}
      />
    </AppBar>
  );
}
