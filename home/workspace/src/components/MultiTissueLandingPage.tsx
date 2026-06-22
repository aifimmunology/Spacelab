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
} from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { Icon } from '@iconify/react';

import { ROOT_URL, HEADER_HEIGHT } from '../config/constants';
import type { SavedView } from '../utils/shareState';

// Shape of the tissue-set manifest, keyed by dataset UUID.
// A filterable metadata value may be a single value or a list of values
// (e.g. a tissue with multiple disease states); a list becomes several chips.
interface TissueSet {
  [uuid: string]: {
    tissueID: string;
    description: string;
    nCells?: string;
    filterableMetadata?: Record<string, string | string[]>;
  };
}

// Normalize a metadata value to an array so single values and lists are
// handled uniformly.
const toMetadataValues = (val: string | string[] | undefined): string[] =>
  val == null ? [] : Array.isArray(val) ? val : [val];

interface TissueThumbnailProps {
  mode: 'light' | 'dark';
  uuid: string;
}

export const TissueThumbnail: React.FC<TissueThumbnailProps> = ({ mode, uuid }) => {
  const [isLoading, setIsLoading] = useState(true);

  return (
    <Box
      sx={{
        width: '100%',
        height: 180,
        backgroundColor: mode === 'dark' ? '#000' : '#eceff1',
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
        alt="Thumbnail"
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
  // User-saved views (newest first); shown in the "Saved states" column.
  savedViews: SavedView[];
  // Load a saved view (by its share blob) / delete one (by id) / clear them all.
  onLoadSavedView: (blob: string) => void;
  onDeleteSavedView: (id: string) => void;
  onClearSavedViews: () => void;
}

// Color mapping for dynamic filter sections
const filterColors: ("primary" | "secondary" | "success" | "warning" | "info")[] = [
  "primary", "secondary", "success", "warning", "info"
];

const MultiTissueLandingPage: React.FC<MultiTissueLandingPageProps> = ({ mode, onSelectTissue, savedViews, onLoadSavedView, onDeleteSavedView, onClearSavedViews }) => {
  const theme = useTheme();

  const [availableTissues, setAvailableTissues] = useState<TissueSet | null>(null);

  // A single state object to hold all active filters
  const [activeFilters, setActiveFilters] = useState<Record<string, string>>({});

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
      <Box sx={{
        width: 260,
        flexShrink: 0,
        height: '100%',
        overflowY: 'auto',
        borderRight: `1px solid ${theme.palette.divider}`,
        p: 3,
      }}>
        <Typography variant="h6" component="h6" sx={{ fontWeight: 'bold', mb: 3 }}>
          Filters
        </Typography>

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

      {/* SCROLLABLE TISSUE CARDS */}
      <Box sx={{
        flexGrow: 1,
        height: '100%',
        overflowY: 'auto',
        pt: 4,
        pb: 10,
        px: 3,
      }}>
        <Typography variant="h6" color="text.secondary" sx={{ mb: 4, textAlign: 'center' }}>
          Welcome! Select a tissue to get started.
        </Typography>

        {!availableTissues ? (
          <Box sx={{ display: 'flex', justifyContent: 'center', mt: 4 }}>
            <CircularProgress />
          </Box>
        ) : (
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 3, justifyContent: 'center' }}>
            {filteredTissues.map(([uuid, tissue]) => (
              <Card key={uuid} sx={{ width: 320, display: 'flex', flexDirection: 'column', boxShadow: 3 }}>

                <TissueThumbnail uuid={uuid} mode={mode} />

                <CardContent sx={{ flexGrow: 1 }}>
                  <Typography variant="h5" component="div" gutterBottom >
                    {tissue.tissueID}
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

      {/* SAVED STATES COLUMN — one tissue wide, stacked vertically */}
      {savedViews.length > 0 && (
        <Box sx={{
          width: 360,
          flexShrink: 0,
          height: '100%',
          overflowY: 'auto',
          borderLeft: `1px solid ${theme.palette.divider}`,
          p: 3,
        }}>
          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 3 }}>
              <Typography variant="h6" component="h6" sx={{ fontWeight: 'bold' }}>
                Saved states
              </Typography>
            <Button
              size="small"
              color="inherit"
              onClick={() => {
                if (window.confirm('Clear all saved states?')) onClearSavedViews();
              }}
            >
              Clear all
            </Button>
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
                <CardActions sx={{ justifyContent: 'space-between', px: 1 }}>
                    <Button
                      variant="contained"
                      fullWidth
                      onClick={() => onLoadSavedView(view.blob)}
                      sx={{ width: '50%'}}
                    >
                      Load View
                    </Button>
                  <Tooltip title="Delete this saved view" arrow>
                    <IconButton onClick={() => onDeleteSavedView(view.id)} size="small">
                      <Icon icon="material-symbols-light:delete-outline" width={22} height={22} />
                    </IconButton>
                  </Tooltip>
                </CardActions>
              </Card>
            ))}
          </Stack>
        </Box>
      )}
    </Box>
  );
};

export default MultiTissueLandingPage;