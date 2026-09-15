import type React from 'react';
import { useState, useMemo, useEffect } from 'react';
import {
  Alert,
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
  Collapse,
  TextField,
  Link,
  useMediaQuery,
} from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { keyframes } from '@mui/system';
import { Icon } from '@iconify/react';

import ShareLinkDialog from '../ui/ShareLinkDialog';
import { HEADER_HEIGHT } from '../config/constants';
import { SHARE_PARAM, MAX_SAVED_VIEWS, savedViewUUID, type SavedView } from '../utils/shareState';

// Shape of the tissue-set manifest, keyed by dataset UUID.
// A filterable metadata value may be a single value or a list of values
// (e.g. a tissue with multiple disease states); a list becomes several chips.
export interface TissueSet {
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
    // Optional per-channel contrast overrides for the tissue image, matched to
    // the OME-Zarr omero channels by label (see useOMEZarrConfig).
    channels?: {
      label: string;
      window?: { min?: number; max?: number; start?: number; end?: number };
    }[];
  };
}

// Normalize a metadata value to an array so single values and lists are
// handled uniformly.
const toMetadataValues = (val: string | string[] | undefined): string[] =>
  val == null ? [] : Array.isArray(val) ? val : [val];

interface TissueThumbnailProps {
  uuid: string;
  rootUrl: string;
}

export const TissueThumbnail: React.FC<TissueThumbnailProps> = ({ uuid, rootUrl }) => {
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
        position: 'relative',
      }}
    >
      {isLoading && <CircularProgress size={40} />}

      <img
        src={`${rootUrl}/${uuid}-spatial-viz.zarr/thumbnail.png`}
        alt="Tissue preview"
        onLoad={() => setIsLoading(false)}
        onError={() => setIsLoading(false)}
        style={{
          maxWidth: '100%',
          maxHeight: '100%',
          objectFit: 'contain',
          display: isLoading ? 'none' : 'block',
        }}
      />
    </Box>
  );
};

interface MultiTissueLandingPageProps {
  mode: 'light' | 'dark';
  // Called with the chosen dataset UUID when a tissue is loaded.
  onSelectTissue: (uuid: string) => void;
  // The tissue-set manifest, owned and fetched by App so that the saved-view scope
  // and what this page shows are derived from ONE object. null until it resolves.
  availableTissues: TissueSet | null;
  manifestStatus: 'loading' | 'ready' | 'failed';
  // User-saved views (newest first); shown in the "Saved views" column.
  savedViews: SavedView[];
  // Load a saved view (by its share blob) / delete one (by id) / clear a set of
  // them (by id). Clearing takes explicit ids rather than wiping the store.
  // Scope: see the SCOPING note in utils/shareState.ts.
  onLoadSavedView: (blob: string) => void;
  onDeleteSavedView: (id: string) => void;
  onClearSavedViews: (ids: string[]) => void;
  // Public-facing base URL (origin + pathname) that share links are built on, so
  // links copied from this page survive iframe-embedding behind a proxy.
  shareBase: string;
  // The base URL tissue data (thumbnails, manifest, zarr) is currently served
  // from — this deployment's own origin, or a bucket URL the user has pointed
  // the app at via the "connect a data source" prompt below.
  rootUrl: string;
  // Called with the pasted bucket URL when the manifest fails to load and the
  // user submits the embedded prompt.
  onBucketUrlSubmit: (url: string) => void;
  // Set when a user-submitted bucket URL itself failed (bad format, unreachable,
  // no manifest at that location, CORS). null otherwise.
  bucketUrlError: string | null;
  // Set when THIS deployment's own default manifest fetch failed for a reason
  // other than "no data configured yet" (403, 5xx, ...) — distinct from
  // bucketUrlError, which is about a URL the user typed in. Shown above the
  // prompt so a broken (rather than simply unconfigured) deployment doesn't
  // read as "paste a bucket link, nothing was ever here".
  manifestFetchError: string | null;
  // Bumped by the header's "connect a data source" icon to force the prompt
  // open even when a manifest is already loaded (to switch buckets). An
  // edge-triggered counter, not a boolean — see the effect below.
  bucketPromptRequestToken: number;
}

// Color mapping for dynamic filter sections
const filterColors: ('primary' | 'secondary' | 'success' | 'warning' | 'info')[] = [
  'primary',
  'secondary',
  'success',
  'warning',
  'info',
];

// Example links cycled through the bucket-URL field's animated placeholder
// (see useTypewriterPlaceholder below) — one of each accepted form (gs://,
// s3://, and a full https:// URL for each provider) so users can see at a
// glance that all of these are valid, not just the gs:// shown statically
// before.
const BUCKET_URL_EXAMPLES = [
  'gs://my-bucket/spatial-data',
  's3://my-bucket/spatial-data',
  'https://storage.googleapis.com/my-bucket/spatial-data',
  'https://my-bucket.s3.amazonaws.com/spatial-data',
];

const caretBlink = keyframes`
  0%, 100% { opacity: 1; }
  50% { opacity: 0; }
`;

// Types out, holds, then deletes each example in BUCKET_URL_EXAMPLES in turn,
// looping forever. Self-contained (no deps): runs once on mount and cleans up
// its own timeout on unmount. Respects prefers-reduced-motion by freezing on
// the first example instead of animating.
function useTypewriterPlaceholder(examples: string[]): string {
  const [text, setText] = useState('');

  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setText(examples[0] ?? '');
      return;
    }

    let cancelled = false;
    let timeoutId: number;

    const TYPE_MS = 45;
    const DELETE_MS = 25;
    const HOLD_MS = 1400;
    const GAP_MS = 400;

    const step = (linkIndex: number, charIndex: number, deleting: boolean) => {
      if (cancelled) return;
      const target = examples[linkIndex % examples.length];
      setText(target.slice(0, charIndex));

      if (!deleting) {
        if (charIndex < target.length) {
          timeoutId = window.setTimeout(() => step(linkIndex, charIndex + 1, false), TYPE_MS);
        } else {
          timeoutId = window.setTimeout(() => step(linkIndex, charIndex, true), HOLD_MS);
        }
      } else if (charIndex > 0) {
        timeoutId = window.setTimeout(() => step(linkIndex, charIndex - 1, true), DELETE_MS);
      } else {
        timeoutId = window.setTimeout(() => step(linkIndex + 1, 0, false), GAP_MS);
      }
    };

    step(0, 0, false);

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
    };
  }, [examples]);

  return text;
}

const MultiTissueLandingPage: React.FC<MultiTissueLandingPageProps> = ({
  mode,
  onSelectTissue,
  availableTissues,
  manifestStatus,
  savedViews,
  onLoadSavedView,
  onDeleteSavedView,
  onClearSavedViews,
  shareBase,
  rootUrl,
  onBucketUrlSubmit,
  bucketUrlError,
  manifestFetchError,
  bucketPromptRequestToken,
}) => {
  const theme = useTheme();
  // On phones the two side columns would crowd out the tissue cards, so they
  // start collapsed there (the user can still expand them with the chevron).
  const isSmallScreen = useMediaQuery(theme.breakpoints.down('md'));

  // A single state object to hold all active filters
  const [activeFilters, setActiveFilters] = useState<Record<string, string>>({});

  // copied: link is on the clipboard. fallback: clipboard unavailable (e.g. HTTP
  // non-localhost) — show the URL for the user to copy manually.
  const [linkSnack, setLinkSnack] = useState<{ open: boolean; copied: boolean; url: string }>({
    open: false,
    copied: false,
    url: '',
  });

  // Collapse state for the side panels so the user can hide them and give the
  // tissue cards more room.
  const [filtersHidden, setFiltersHidden] = useState(true);
  const [savedViewsHidden, setSavedViewsHidden] = useState(isSmallScreen);

  // Whether the "connect a data source" prompt (embedded below, in place of the
  // tissue grid) is showing — tracked separately from manifestStatus so a retry
  // (manifestStatus briefly back to 'loading' while the new URL fetches)
  // doesn't flash it away and back; it only appears on 'failed' and only
  // clears on 'ready'.
  const [showBucketPrompt, setShowBucketPrompt] = useState(false);
  useEffect(() => {
    if (manifestStatus === 'failed') setShowBucketPrompt(true);
    else if (manifestStatus === 'ready') setShowBucketPrompt(false);
  }, [manifestStatus]);

  // Header's "connect a data source" icon: force the prompt open even with a
  // manifest already loaded. Guarded to skip the initial (0) value so mounting
  // doesn't itself count as a request.
  useEffect(() => {
    if (bucketPromptRequestToken > 0) setShowBucketPrompt(true);
  }, [bucketPromptRequestToken]);

  // Filters are useless with no manifest to derive them from, so the sidebar
  // stays hidden (rather than showing a disabled/empty panel) until a data
  // source actually connects — then it opens automatically.
  useEffect(() => {
    if (manifestStatus === 'failed') setFiltersHidden(true);
    // On phones the two side columns crowd out the tissue cards, so a newly
    // connected source still starts with filters collapsed there.
    else if (manifestStatus === 'ready') setFiltersHidden(isSmallScreen);
  }, [manifestStatus, isSmallScreen]);
  const [bucketUrlInput, setBucketUrlInput] = useState('');
  const animatedPlaceholder = useTypewriterPlaceholder(BUCKET_URL_EXAMPLES);
  const handleBucketUrlSubmit = () => {
    const trimmed = bucketUrlInput.trim();
    if (trimmed && manifestStatus !== 'loading') onBucketUrlSubmit(trimmed);
  };
  const handleCopyLink = async (blob: string) => {
    const url = `${shareBase}?${SHARE_PARAM}=${blob}`;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        setLinkSnack({ open: true, copied: true, url });
        return;
      }
    } catch {
      // fall through to the manual-copy fallback below
    }
    setLinkSnack({ open: true, copied: false, url });
  };

  // Dynamically compute all available metadata keys and their unique options
  const metadataOptions = useMemo(() => {
    if (!availableTissues) return {};
    const options: Record<string, Set<string>> = {};

    Object.values(availableTissues).forEach((tissue) => {
      if (tissue.filterableMetadata) {
        Object.entries(tissue.filterableMetadata).forEach(([key, val]) => {
          toMetadataValues(val).forEach((v) => {
            if (!v || v === 'Unknown') return;
            if (!options[key]) options[key] = new Set();
            options[key].add(v);
          });
        });
      }
    });

    // Convert sets to sorted arrays
    const sortedOptions: Record<string, string[]> = {};
    Object.keys(options)
      .sort()
      .forEach((key) => {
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
      return filterKeys.every((key) => {
        const expectedVal = activeFilters[key];
        return toMetadataValues(tissue.filterableMetadata?.[key]).includes(expectedVal);
      });
    });
  }, [availableTissues, activeFilters]);

  // The manifest is the authority over which saved views belong here (scope: see the
  // SCOPING note in utils/shareState.ts). Three outcomes, which need different
  // handling — a plain filter would conflate the last two:
  //   visible — this manifest's tissues; the only ones listed and cleared here.
  //   foreign — decodes, but names a tissue this deployment doesn't serve. Left
  //             alone; it shows up again on a deployment that does serve it.
  //   corrupt — no longer decodes, so it belongs to NO tissue set and no deployment
  //             will ever list it. It needs its own reclaim button or it occupies
  //             storage forever.
  // If the manifest failed to load (including "no data source configured yet" —
  // the connect-a-data-source prompt state) we can't classify anything against
  // it, so saved views stay hidden rather than shown unscoped. They reappear
  // once a manifest (local or from a connected bucket) loads and they can be
  // checked against it.
  const { visibleSavedViews, foreignCount, corruptIds } = useMemo(() => {
    if (!availableTissues)
      return { visibleSavedViews: [] as SavedView[], foreignCount: 0, corruptIds: [] as string[] };
    const visible: SavedView[] = [];
    const corrupt: string[] = [];
    let foreign = 0;
    for (const view of savedViews) {
      const uuid = savedViewUUID(view);
      if (uuid == null) corrupt.push(view.id);
      else if (Object.hasOwn(availableTissues, uuid)) visible.push(view);
      else foreign += 1;
    }
    return { visibleSavedViews: visible, foreignCount: foreign, corruptIds: corrupt };
  }, [savedViews, availableTissues]);

  // Whether the cap's scope is knowable right now. When it isn't, the slot counter
  // would be meaningless (and App refuses to save at all), so it's hidden.
  const scopeKnown = manifestStatus === 'ready' && availableTissues != null;

  const savedViewsColumnHasContent = visibleSavedViews.length > 0 || corruptIds.length > 0;

  return (
    <Box
      sx={{
        display: 'flex',
        flexDirection: 'row',
        height: `calc(100vh - ${HEADER_HEIGHT}px)`,
        backgroundColor: theme.palette.background.default,
        color: theme.palette.text.primary,
        overflow: 'hidden',
      }}
    >
      {/* FILTERS SIDEBAR */}
      {filtersHidden && (
        <Box
          sx={{
            flexShrink: 0,
            height: '100%',
            borderRight: `1px solid ${theme.palette.divider}`,
            p: 1,
            display: 'flex',
            alignItems: 'center',
          }}
        >
          <Tooltip enterDelay={250} title="Show filters" arrow placement="right">
            <IconButton onClick={() => setFiltersHidden(false)} aria-label="Show filters">
              <Icon icon="material-symbols-light:chevron-right" width={30} height={30} />
            </IconButton>
          </Tooltip>
        </Box>
      )}
      <Collapse
        orientation="horizontal"
        in={!filtersHidden}
        timeout={300}
        sx={{ flexShrink: 0, height: '100%' }}
      >
        <Box
          sx={{
            width: { xs: '80vw', sm: 260 },
            maxWidth: 300,
            flexShrink: 0,
            height: '100%',
            overflowY: 'auto',
            borderRight: `1px solid ${theme.palette.divider}`,
            p: 3,
          }}
        >
          <Box
            sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 3 }}
          >
            <Typography variant="h6" component="h2" sx={{ fontWeight: 'bold' }}>
              Filters
            </Typography>
            <Tooltip enterDelay={250} title="Hide filters" arrow>
              <IconButton
                onClick={() => setFiltersHidden(true)}
                size="small"
                aria-label="Hide filters"
              >
                <Icon icon="material-symbols-light:left-panel-close" width={22} height={22} />
              </IconButton>
            </Tooltip>
          </Box>

          {manifestStatus === 'failed' ? (
            <Typography variant="body2" color="text.secondary">
              Filters unavailable.
            </Typography>
          ) : !availableTissues ? (
            <CircularProgress />
          ) : (
            <Stack spacing={3}>
              {Object.entries(metadataOptions).map(([metaKey, metaValues], index) => {
                const color = filterColors[index % filterColors.length];
                return (
                  <Box key={metaKey}>
                    <Typography
                      variant="body2"
                      color="text.secondary"
                      sx={{ mb: 1, textTransform: 'uppercase', letterSpacing: 1 }}
                    >
                      {metaKey}
                    </Typography>
                    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
                      {metaValues.map((val) => {
                        const isActive = activeFilters[metaKey] === val;
                        return (
                          <Chip
                            key={val}
                            label={val}
                            size="small"
                            onClick={() =>
                              setActiveFilters((prev) => {
                                const next = { ...prev };
                                // Toggle filter on/off or swap to new value
                                if (isActive) delete next[metaKey];
                                else next[metaKey] = val;
                                return next;
                              })
                            }
                            color={isActive ? color : 'default'}
                            variant={isActive ? 'filled' : 'outlined'}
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
      <Box
        sx={{
          flexGrow: 1,
          height: '100%',
          overflowY: 'auto',
          pt: 4,
          pb: 10,
          px: 3,
        }}
      >
        {showBucketPrompt ? (
          <Card
            variant="outlined"
            sx={{
              position: 'relative',
              maxWidth: 640,
              mx: 'auto',
              p: 4,
              borderColor: 'divider',
              borderRadius: 2,
            }}
          >
            {/* Only when there's an existing connection to go back to — the
                "no data at all" case has nothing to cancel out of. */}
            {availableTissues && (
              <Tooltip enterDelay={250} title="Cancel" arrow>
                <IconButton
                  onClick={() => setShowBucketPrompt(false)}
                  aria-label="Cancel"
                  size="small"
                  sx={{ position: 'absolute', top: 8, right: 8 }}
                >
                  <Icon icon="material-symbols-light:close" width={20} height={20} />
                </IconButton>
              </Tooltip>
            )}
            <Box
              sx={{
                width: 48,
                height: 48,
                borderRadius: '50%',
                bgcolor: mode === 'dark' ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.04)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                mx: 'auto',
                mb: 2,
              }}
            >
              <Icon
                icon="material-symbols-light:cloud-outline"
                width={26}
                height={26}
                color={theme.palette.text.secondary}
              />
            </Box>
            <Typography
              variant="h6"
              component="h1"
              color="text.primary"
              sx={{ mb: 1, textAlign: 'center', fontWeight: 600 }}
            >
              Welcome! Connect to a data source
            </Typography>
            {manifestFetchError && (
              <Alert severity="warning" sx={{ mb: 2 }}>
                {manifestFetchError}
              </Alert>
            )}
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2, textAlign: 'center' }}>
              Paste a link to a cloud storage folder containing tissue-set-manifest.json.
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2, textAlign: 'center' }}>
              Read the{' '}
              <Link
                href="https://github.com/aifimmunology/spatial-data-explorer/tree/development#get-data"
                target="_blank"
                rel="noopener noreferrer"
              >
                docs
              </Link>{' '}
              to prepare your data.
            </Typography>
            <Box sx={{ display: 'flex', gap: 1 }}>
              <Box sx={{ position: 'relative', flexGrow: 1 }}>
                <TextField
                  autoFocus
                  value={bucketUrlInput}
                  onChange={(e) => setBucketUrlInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleBucketUrlSubmit();
                  }}
                  fullWidth
                  size="small"
                  disabled={manifestStatus === 'loading'}
                  error={!!bucketUrlError}
                  slotProps={{ input: { sx: { fontFamily: 'monospace', fontSize: '0.8rem' } } }}
                />
                {/* Animated placeholder cycling through every accepted link form
                    (gs://, s3://, and a full https:// URL for each), so the
                    static placeholder alone doesn't read as "only GCS links
                    work". Purely decorative — the real <input placeholder>
                    stays underneath as the non-JS/accessible fallback — so it's
                    hidden the instant there's a real value to show instead. */}
                {!bucketUrlInput && (
                  <Box
                    aria-hidden
                    sx={{
                      position: 'absolute',
                      inset: 0,
                      display: 'flex',
                      alignItems: 'center',
                      pl: '14px',
                      pointerEvents: 'none',
                      overflow: 'hidden',
                      fontFamily: 'monospace',
                      fontSize: '0.8rem',
                      color: 'text.disabled',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {animatedPlaceholder}
                    <Box
                      component="span"
                      sx={{
                        ml: '1px',
                        '@media (prefers-reduced-motion: no-preference)': {
                          animation: `${caretBlink} 1s step-start infinite`,
                        },
                      }}
                    >
                      |
                    </Box>
                  </Box>
                )}
              </Box>
              <Button
                onClick={handleBucketUrlSubmit}
                disabled={!bucketUrlInput.trim() || manifestStatus === 'loading'}
                variant="contained"
                size="small"
                sx={{ flexShrink: 0 }}
              >
                {manifestStatus === 'loading' ? 'Loading…' : 'Load'}
              </Button>
            </Box>
            {bucketUrlError && (
              <Typography variant="caption" color="error" sx={{ display: 'block', mt: 1 }}>
                {bucketUrlError}
              </Typography>
            )}
          </Card>
        ) : (
          <>
            <Typography
              variant="h6"
              component="h1"
              color="text.secondary"
              sx={{ mb: 4, textAlign: 'center' }}
            >
              Welcome! Select a tissue to get started.
            </Typography>

            {!availableTissues && (
              <Box sx={{ display: 'flex', justifyContent: 'center', mt: 4 }}>
                <CircularProgress />
              </Box>
            )}
          </>
        )}

        {!showBucketPrompt && availableTissues && (
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 3, justifyContent: 'center' }}>
            {filteredTissues.map(([uuid, tissue]) => (
              <Card
                key={uuid}
                sx={{
                  width: { xs: '100%', sm: 320 },
                  maxWidth: 360,
                  display: 'flex',
                  flexDirection: 'column',
                  boxShadow: 3,
                }}
              >
                <TissueThumbnail uuid={uuid} rootUrl={rootUrl} />

                <CardContent sx={{ flexGrow: 1 }}>
                  <Typography variant="h5" component="div" gutterBottom>
                    {tissue.majorLabel ?? tissue.tissueID}
                  </Typography>

                  {/* DYNAMIC CARD METADATA CHIPS */}
                  <Box sx={{ mb: 1.5, display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                    {tissue.filterableMetadata &&
                      Object.entries(tissue.filterableMetadata).flatMap(([mKey, mVal]) =>
                        toMetadataValues(mVal)
                          .filter((v) => v && v !== 'Unknown')
                          .map((v) => (
                            <Chip key={`${mKey}-${v}`} label={v} size="small" variant="outlined" />
                          )),
                      )}

                    {tissue.nCells && (
                      <Chip label={`${tissue.nCells} Cells`} size="small" variant="outlined" />
                    )}
                  </Box>

                  {tissue.description && (
                    <Typography variant="body2" color="text.secondary">
                      {tissue.description}
                    </Typography>
                  )}
                </CardContent>
                <CardActions sx={{ p: 2, pt: 0 }}>
                  <Button variant="contained" fullWidth onClick={() => onSelectTissue(uuid)}>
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

      {/* SAVED VIEWS COLUMN — one tissue wide, stacked vertically. Also shown when the
          only thing left is unreadable entries, so their reclaim button is reachable. */}
      {savedViewsColumnHasContent && savedViewsHidden && (
        <Box
          sx={{
            flexShrink: 0,
            height: '100%',
            borderLeft: `1px solid ${theme.palette.divider}`,
            p: 1,
            display: 'flex',
            alignItems: 'center',
          }}
        >
          <Tooltip enterDelay={250} title="Show saved views" arrow placement="left">
            <IconButton onClick={() => setSavedViewsHidden(false)} aria-label="Show saved views">
              <Icon icon="material-symbols-light:chevron-left" width={30} height={30} />
            </IconButton>
          </Tooltip>
        </Box>
      )}
      <Collapse
        orientation="horizontal"
        in={savedViewsColumnHasContent && !savedViewsHidden}
        timeout={300}
        sx={{ flexShrink: 0, height: '100%' }}
      >
        <Box
          sx={{
            width: { xs: '85vw', sm: 360 },
            maxWidth: 400,
            flexShrink: 0,
            height: '100%',
            overflowY: 'auto',
            borderLeft: `1px solid ${theme.palette.divider}`,
            p: 3,
          }}
        >
          <Box
            sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 3 }}
          >
            <Box sx={{ display: 'flex', alignItems: 'center' }}>
              <Tooltip enterDelay={250} title="Hide saved views" arrow>
                <IconButton
                  onClick={() => setSavedViewsHidden(true)}
                  size="small"
                  sx={{ mr: 1 }}
                  aria-label="Hide saved views"
                >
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
                // Only the views listed above. Corrupt entries are NOT swept in here
                // (they have their own button) and foreign ones are left alone.
                const ids = visibleSavedViews.map((v) => v.id);
                if (ids.length === 0) return;
                const n = `${ids.length} saved view${ids.length === 1 ? '' : 's'}`;
                const prompt = !scopeKnown
                  ? // Nothing was classifiable, so this really is everything in the browser.
                    `Clear all ${n} in this browser, including any saved for other tissue sets?`
                  : foreignCount > 0
                    ? `Clear the ${n} for this tissue set? ${foreignCount} saved for other tissue sets will be kept.`
                    : `Clear all ${n}?`;
                if (window.confirm(prompt)) onClearSavedViews(ids);
              }}
            >
              Clear all
            </Button>
          </Box>

          {/* Slots used out of the cap, which counts only the views listed below (the
              cap is per tissue set). Hidden when the scope isn't known, since then the
              count wouldn't describe what saving does — and saving is refused anyway. */}
          <Box sx={{ mb: 2 }}>
            {scopeKnown && (
              <>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                  {visibleSavedViews.length >= MAX_SAVED_VIEWS && (
                    <Icon
                      icon="material-symbols-light:warning"
                      width={20}
                      height={20}
                      color={theme.palette.error.main}
                    />
                  )}
                  {visibleSavedViews.length >= MAX_SAVED_VIEWS - 2 &&
                    visibleSavedViews.length < MAX_SAVED_VIEWS && (
                      <Icon
                        icon="material-symbols-light:warning"
                        width={20}
                        height={20}
                        color={theme.palette.warning.main}
                      />
                    )}
                  <Typography variant="body2" color="text.secondary">
                    {visibleSavedViews.length}/{MAX_SAVED_VIEWS} slots used
                  </Typography>
                </Box>
                {visibleSavedViews.length >= MAX_SAVED_VIEWS && (
                  <Typography variant="caption" color="error" sx={{ display: 'block', mt: 0.5 }}>
                    Adding a new saved view will delete the oldest one for this tissue set.
                  </Typography>
                )}
              </>
            )}

            {/* Entries whose share blob no longer decodes (e.g. saved by an older,
                incompatible build). They belong to no tissue set, so no deployment
                lists them — this is the only way to get the storage back. */}
            {corruptIds.length > 0 && (
              <Button
                size="small"
                color="inherit"
                sx={{ mt: 1, px: 0 }}
                onClick={() => {
                  const n = `${corruptIds.length} unreadable saved view${corruptIds.length === 1 ? '' : 's'}`;
                  if (
                    window.confirm(
                      `Remove ${n}? They can no longer be opened by this version of the app.`,
                    )
                  ) {
                    onClearSavedViews(corruptIds);
                  }
                }}
              >
                Remove {corruptIds.length} unreadable saved view{corruptIds.length === 1 ? '' : 's'}
              </Button>
            )}
          </Box>

          <Stack spacing={2}>
            {visibleSavedViews.map((view) => (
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
                    <Typography variant="caption" color="text.secondary">
                      No preview
                    </Typography>
                  </Box>
                )}
                {view.name && (
                  <Typography variant="body2" sx={{ px: 1.5, pt: 1, wordBreak: 'break-word' }}>
                    {view.name}
                  </Typography>
                )}
                <CardActions sx={{ justifyContent: 'space-between', px: 1 }}>
                  <Button
                    variant="contained"
                    fullWidth
                    onClick={() => onLoadSavedView(view.blob)}
                    sx={{ width: '50%' }}
                  >
                    Load View
                  </Button>
                  <Box>
                    <Tooltip enterDelay={250} title="Copy a shareable link to this view" arrow>
                      <IconButton
                        onClick={() => handleCopyLink(view.blob)}
                        size="small"
                        aria-label="Copy a shareable link to this view"
                      >
                        <Icon icon="material-symbols:link-2" width={22} height={22} />
                      </IconButton>
                    </Tooltip>
                    <Tooltip enterDelay={250} title="Delete this saved view" arrow>
                      <IconButton
                        onClick={() => onDeleteSavedView(view.id)}
                        size="small"
                        aria-label="Delete this saved view"
                      >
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
        open={linkSnack.open && linkSnack.copied}
        autoHideDuration={3000}
        onClose={() => setLinkSnack((s) => ({ ...s, open: false }))}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert
          severity="success"
          variant="filled"
          onClose={() => setLinkSnack((s) => ({ ...s, open: false }))}
        >
          Link copied
        </Alert>
      </Snackbar>

      <ShareLinkDialog
        open={linkSnack.open && !linkSnack.copied}
        url={linkSnack.url}
        onClose={() => setLinkSnack((s) => ({ ...s, open: false }))}
      />
    </Box>
  );
};

export default MultiTissueLandingPage;
