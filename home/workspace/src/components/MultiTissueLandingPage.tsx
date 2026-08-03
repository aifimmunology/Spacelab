import React, { useState, useEffect, useMemo } from 'react';
import {
  Box,
  Typography,
  CircularProgress,
  Stack,
  Chip,
  Card,
  CardContent,
  CardActions,
  Button,
  IconButton,
  Tooltip,
  Snackbar,
  Alert,
  Collapse,
  useMediaQuery,
} from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { Icon } from '@iconify/react';

import { ROOT_URL, HEADER_HEIGHT } from '../config/constants';
import { SHARE_PARAM, MAX_SAVED_VIEWS, type SavedView } from '../utils/shareState';

// Shape of the tissue-set manifest, keyed by dataset UUID.
// A filterable metadata value may be a single value or a list of values
// (e.g. a tissue with multiple disease states); a list becomes several chips.
interface TissueSet {
  [uuid: string]: {
    // Primary card heading; generalized from the old `tissueID` so it can be
    // customized to any label (tissue ID, sample name, condition, etc.).
    majorLabel: string;
    // Legacy key — still honored as a fallback for older manifests.
    tissueID?: string;
    description: string;
    nCells?: string;
    filterableMetadata?: Record<string, string | string[]>;
    // Optional free-form label/value rows shown on the tissue card.
    sampleInfo?: { label: string; value: string }[];
  };
}

// Normalize a metadata value to an array so single values and lists are
// handled uniformly.
const toMetadataValues = (val: string | string[] | undefined): string[] =>
  val == null ? [] : Array.isArray(val) ? val : [val];

interface TissueThumbnailProps {
  uuid: string;
}

export const TissueThumbnail: React.FC<TissueThumbnailProps> = ({ uuid }) => {
  const [isLoading, setIsLoading] = useState(true);

  return (
    <Box
      sx={{
        width: '100%',
        height: 180,
        backgroundColor: '#000',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
        position: 'relative'
      }}
    >
      {isLoading && <CircularProgress size={40} />}

      <img
        src={`${ROOT_URL}/${uuid}-spatial-viz.zarr/thumbnail.png`}
        alt="Tissue preview"
        onLoad={() => setIsLoading(false)}
        onError={() => setIsLoading(false)}
        style={{
          maxWidth: '100%',
          maxHeight: '100%',
          objectFit: 'contain',
          display: isLoading ? 'none' : 'block'
        }}
      />
    </Box>
  );
};

interface MultiTissueLandingPageProps {
  mode: 'light' | 'dark';
  // Called with the chosen dataset UUID when a tissue is loaded.
  onSelectTissue: (uuid: string) => void;
  // User-saved views (newest first); shown in the "Saved views" column.
  savedViews: SavedView[];
  // Load a saved view (by its share blob) / delete one (by id) / clear them all.
  onLoadSavedView: (blob: string) => void;
  onDeleteSavedView: (id: string) => void;
  onClearSavedViews: () => void;
  // Public-facing base URL used when constructing share links. Passed down from
  // App so both the header share button and the saved-view copy-link button use
  // the same resolved origin (proxy-safe).
  shareBase: string;
}

// Color mapping for dynamic filter sections
const filterColors: ("primary" | "secondary" | "success" | "warning" | "info")[] = [
  "primary", "secondary", "success", "warning", "info"
];

const MultiTissueLandingPage: React.FC<MultiTissueLandingPageProps> = ({ mode, onSelectTissue, savedViews, onLoadSavedView, onDeleteSavedView, onClearSavedViews, shareBase }) => {
  const theme = useTheme();
  // On phones the two side columns would crowd out the tissue cards, so they
  // start collapsed there (the user can still expand them with the chevron).
  const isSmallScreen = useMediaQuery(theme.breakpoints.down('md'));

  const [availableTissues, setAvailableTissues] = useState<TissueSet | null>(null);

  // A single state object to hold all active filters
  const [activeFilters, setActiveFilters] = useState<Record<string, string>>({});

  const [linkSnack, setLinkSnack] = useState<{ open: boolean; copied: boolean; url: string }>({
    open: false, copied: false, url: '',
  });

  // Collapse state for the side panels so the user can hide them and give the
  // tissue cards more room.
  const [filtersHidden, setFiltersHidden] = useState(isSmallScreen);
  const [savedViewsHidden, setSavedViewsHidden] = useState(isSmallScreen);

  const handleCopyLink = (blob: string) => {
    const url = `${shareBase}?${SHARE_PARAM}=${blob}`;
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(url)
        .then(() => setLinkSnack({ open: true, copied: true, url }))
        .catch(() => setLinkSnack({ open: true, copied: false, url }));
    } else {
      setLinkSnack({ open: true, copied: false, url });
    }
  };

  useEffect(() => {
    fetch(`${ROOT_URL}/tissue-set-manifest.json`)
      .then(res => res.json())
      .then(data => setAvailableTissues(data))
      .catch(err => console.error("Failed to load tissue-set-manifest.json", err));
  }, []);

  // Dynamically compute all available metadata keys and their unique options
  const metadataOptions = useMemo(() => {
    if (!availableTissues) return {};
    const options: Record<string, Set<string>> = {};

    Object.values(availableTissues).forEach(tissue => {
      if (tissue.filterableMetadata) {
        Object.entries(tissue.filterableMetadata).forEach(([key, val]) => {
          toMetadataValues(val).forEach(v => {
            if (!v || v === "Unknown") return;
            if (!options[key]) options[key] = new Set();
            options[key].add(v);
          });
        });
      }
    });

    // Convert sets to sorted arrays
    const sortedOptions: Record<string, string[]> = {};
    Object.keys(options).sort().forEach(key => {
      sortedOptions[key] = Array.from(options[key]).sort();
    });

    return sortedOptions;
  }, [availableTissues]);

  // Filter tissues dynamically based on active filters
  const filteredTissues = useMemo(() => {
    if (!availableTissues) return [];

    return Object.entries(availableTissues).filter(([, tissue]) => {
      const filterKeys = Object.keys(activeFilters);
      if (filterKeys.length === 0) return true;

      // Must match ALL active filters; for list values, match if any element does
      return filterKeys.every(key => {
        const expectedVal = activeFilters[key];
        return toMetadataValues(tissue.filterableMetadata?.[key]).includes(expectedVal);
      });
    });
  }, [availableTissues, activeFilters]);

  return (
    <Box sx={{
      display: 'flex',
      flexDirection: 'row',
      height: `calc(100vh - ${HEADER_HEIGHT}px)`,
      backgroundColor: theme.palette.background.default,
      color: theme.palette.text.primary,
      overflow: 'hidden'
    }}>

      {/* FILTERS SIDEBAR */}
      {filtersHidden && (
        <Box sx={{
          flexShrink: 0,
          height: '100%',
          borderRight: `1px solid ${theme.palette.divider}`,
          p: 1,
          display: 'flex',
          alignItems: 'center',
        }}>
          <Tooltip enterDelay={250} title="Show filters" arrow placement="right">
            <IconButton onClick={() => setFiltersHidden(false)} aria-label="Show filters">
              <Icon icon="material-symbols-light:chevron-right" width={30} height={30} />
            </IconButton>
          </Tooltip>
        </Box>
      )}
      <Collapse orientation="horizontal" in={!filtersHidden} timeout={300} sx={{ flexShrink: 0, height: '100%' }}>
      <Box sx={{
        width: { xs: '80vw', sm: 260 },
        maxWidth: 300,
        flexShrink: 0,
        height: '100%',
        overflowY: 'auto',
        borderRight: `1px solid ${theme.palette.divider}`,
        p: 3,
      }}>
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 3 }}>
          <Typography variant="h6" component="h2" sx={{ fontWeight: 'bold' }}>
            Filters
          </Typography>
          <Tooltip enterDelay={250} title="Hide filters" arrow>
            <IconButton onClick={() => setFiltersHidden(true)} size="small" aria-label="Hide filters">
              <Icon icon="material-symbols-light:left-panel-close" width={22} height={22} />
            </IconButton>
          </Tooltip>
        </Box>

        {!availableTissues ? (
          <CircularProgress />
        ) : (
          <Stack spacing={3}>
            {Object.entries(metadataOptions).map(([metaKey, metaValues], index) => {
              const color = filterColors[index % filterColors.length];
              return (
                <Box key={metaKey}>
                  <Typography variant="body2" color="text.secondary" sx={{ mb: 1, textTransform: 'uppercase', letterSpacing: 1 }}>
                    {metaKey}
                  </Typography>
                  <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
                    {metaValues.map(val => {
                      const isActive = activeFilters[metaKey] === val;
                      return (
                        <Chip
                          key={val}
                          label={val}
                          size="small"
                          onClick={() => setActiveFilters(prev => {
                            const next = { ...prev };
                            // Toggle filter on/off or swap to new value
                            if (isActive) delete next[metaKey];
                            else next[metaKey] = val;
                            return next;
                          })}
                          color={isActive ? color : "default"}
                          variant={isActive ? "filled" : "outlined"}
                        />
                      );
                    })}
                  </Box>
                </Box>
              );
            })}
          </Stack>
        )}
      </Box>
      </Collapse>

      {/* SCROLLABLE TISSUE CARDS */}
      <Box sx={{
        flexGrow: 1,
        height: '100%',
        overflowY: 'auto',
        pt: 4,
        pb: 10,
        px: 3,
      }}>
        <Typography variant="h6" component="h1" color="text.secondary" sx={{ mb: 4, textAlign: 'center' }}>
          Welcome! Select a tissue to get started.
        </Typography>

        {!availableTissues ? (
          <Box sx={{ display: 'flex', justifyContent: 'center', mt: 4 }}>
            <CircularProgress />
          </Box>
        ) : (
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 3, justifyContent: 'center' }}>
            {filteredTissues.map(([uuid, tissue]) => (
              <Card key={uuid} sx={{ width: { xs: '100%', sm: 320 }, maxWidth: 360, display: 'flex', flexDirection: 'column', boxShadow: 3 }}>

                <TissueThumbnail uuid={uuid} />

                <CardContent sx={{ flexGrow: 1 }}>
                  <Typography variant="h5" component="div" gutterBottom >
                    {tissue.majorLabel ?? tissue.tissueID}
                  </Typography>

                  {/* DYNAMIC CARD METADATA CHIPS */}
                  <Box sx={{ mb: 1.5, display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                    {tissue.filterableMetadata && Object.entries(tissue.filterableMetadata).flatMap(([mKey, mVal]) => (
                      toMetadataValues(mVal)
                        .filter(v => v && v !== "Unknown")
                        .map(v => (
                          <Chip key={`${mKey}-${v}`} label={v} size="small" variant="outlined" />
                        ))
                    ))}

                    {tissue.nCells && (
                      <Chip
                        label={`${tissue.nCells} Cells`}
                        size="small"
                        variant="outlined"
                      />
                    )}
                  </Box>

                  {tissue.description && (
                    <Typography variant="body2" color="text.secondary">
                      {tissue.description}
                    </Typography>
                  )}
                </CardContent>
                <CardActions sx={{ p: 2, pt: 0 }}>
                  <Button
                    variant="contained"
                    fullWidth
                    onClick={() => onSelectTissue(uuid)}
                  >
                    Load Tissue
                  </Button>
                </CardActions>
              </Card>
            ))}

            {filteredTissues.length === 0 && (
              <Typography color="text.secondary" sx={{ mt: 4 }}>
                No datasets match your selected filters.
              </Typography>
            )}
          </Box>
        )}
      </Box>

      {/* SAVED VIEWS COLUMN — one tissue wide, stacked vertically */}
      {savedViews.length > 0 && savedViewsHidden && (
        <Box sx={{
          flexShrink: 0,
          height: '100%',
          borderLeft: `1px solid ${theme.palette.divider}`,
          p: 1,
          display: 'flex',
          alignItems: 'center',
        }}>
          <Tooltip enterDelay={250} title="Show saved views" arrow placement="left">
            <IconButton onClick={() => setSavedViewsHidden(false)} aria-label="Show saved views">
              <Icon icon="material-symbols-light:chevron-left" width={30} height={30} />
            </IconButton>
          </Tooltip>
        </Box>
      )}
      <Collapse orientation="horizontal" in={savedViews.length > 0 && !savedViewsHidden} timeout={300} sx={{ flexShrink: 0, height: '100%' }}>
        <Box sx={{
          width: { xs: '85vw', sm: 360 },
          maxWidth: 400,
          flexShrink: 0,
          height: '100%',
          overflowY: 'auto',
          borderLeft: `1px solid ${theme.palette.divider}`,
          p: 3,
        }}>
          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 3 }}>
            <Box sx={{ display: 'flex', alignItems: 'center' }}>
              <Tooltip enterDelay={250} title="Hide saved views" arrow>
                <IconButton onClick={() => setSavedViewsHidden(true)} size="small" sx={{ mr: 1 }} aria-label="Hide saved views">
                  <Icon icon="material-symbols-light:right-panel-close" width={22} height={22} />
                </IconButton>
              </Tooltip>
              <Typography variant="h6" component="h2" sx={{ fontWeight: 'bold' }}>
                Saved views
              </Typography>
            </Box>
            <Button
              size="small"
              color="inherit"
              onClick={() => {
                if (window.confirm('Clear all saved views?')) onClearSavedViews();
              }}
            >
              Clear all
            </Button>
          </Box>

          {/* Slots used out of the per-browser cap. Warn as it fills up; once full,
              note that saving evicts the oldest view. */}
          <Box sx={{ mb: 2 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
              {savedViews.length >= MAX_SAVED_VIEWS && (
                <Icon icon="material-symbols-light:warning" width={20} height={20} color={theme.palette.error.main} />
              )}
              {savedViews.length >= MAX_SAVED_VIEWS - 2 && savedViews.length < MAX_SAVED_VIEWS && (
                <Icon icon="material-symbols-light:warning" width={20} height={20} color={theme.palette.warning.main} />
              )}
              <Typography variant="body2" color="text.secondary">
                {savedViews.length}/{MAX_SAVED_VIEWS} slots used
              </Typography>
            </Box>
            {savedViews.length >= MAX_SAVED_VIEWS && (
              <Typography variant="caption" color="error" sx={{ display: 'block', mt: 0.5 }}>
                Adding a new saved view will delete the oldest one.
              </Typography>
            )}
          </Box>

          <Stack spacing={2}>
            {savedViews.map((view) => (
              <Card key={view.id} sx={{ boxShadow: 3 }}>
                {view.thumbnail ? (
                  <Box
                    component="img"
                    src={view.thumbnail}
                    alt="Saved view preview"
                    onClick={() => onLoadSavedView(view.blob)}
                    sx={{ width: '100%', display: 'block', cursor: 'pointer' }}
                  />
                ) : (
                  <Box
                    onClick={() => onLoadSavedView(view.blob)}
                    sx={{
                      width: '100%',
                      height: 140,
                      cursor: 'pointer',
                      backgroundColor: mode === 'dark' ? '#000' : '#eceff1',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <Typography variant="caption" color="text.secondary">No preview</Typography>
                  </Box>
                )}
                {view.name && (
                  <Typography
                    variant="body2"
                    sx={{ px: 1.5, pt: 1, wordBreak: 'break-word' }}
                  >
                    {view.name}
                  </Typography>
                )}
                <CardActions sx={{ justifyContent: 'space-between', px: 1 }}>
                    <Button
                      variant="contained"
                      fullWidth
                      onClick={() => onLoadSavedView(view.blob)}
                      sx={{ width: '50%'}}
                    >
                      Load View
                    </Button>
                  <Box>
                    <Tooltip enterDelay={250} title="Copy a shareable link to this view" arrow>
                      <IconButton onClick={() => handleCopyLink(view.blob)} size="small" aria-label="Copy a shareable link to this view">
                        <Icon icon="material-symbols-light:content-copy" width={22} height={22} />
                      </IconButton>
                    </Tooltip>
                    <Tooltip enterDelay={250} title="Delete this saved view" arrow>
                      <IconButton onClick={() => onDeleteSavedView(view.id)} size="small" aria-label="Delete this saved view">
                        <Icon icon="material-symbols-light:delete-outline" width={22} height={22} />
                      </IconButton>
                    </Tooltip>
                  </Box>
                </CardActions>
              </Card>
            ))}
          </Stack>
        </Box>
      </Collapse>

      <Snackbar
        open={linkSnack.open}
        autoHideDuration={linkSnack.copied ? 3000 : null}
        onClose={() => setLinkSnack(s => ({ ...s, open: false }))}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        {linkSnack.copied ? (
          <Alert severity="success" variant="filled" onClose={() => setLinkSnack(s => ({ ...s, open: false }))}>
            Link copied
          </Alert>
        ) : (
          <Alert severity="info" variant="filled" onClose={() => setLinkSnack(s => ({ ...s, open: false }))} sx={{ maxWidth: 480 }}>
            Copy this link:&nbsp;
            <Box component="span" sx={{ userSelect: 'all', wordBreak: 'break-all', fontFamily: 'monospace' }}>
              {linkSnack.url}
            </Box>
          </Alert>
        )}
      </Snackbar>
    </Box>
  );
};

export default MultiTissueLandingPage;