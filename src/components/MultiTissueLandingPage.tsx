import type React from 'react';
import {
  useState,
  useMemo,
  useRef,
  useEffect,
  useLayoutEffect,
  useDeferredValue,
  memo,
} from 'react';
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
  Badge,
  Divider,
  Collapse,
  Drawer,
  IconButton,
  InputAdornment,
  Pagination,
  Paper,
  Popover,
  TextField,
  Tooltip,
  Snackbar,
  Link,
  useMediaQuery,
} from '@mui/material';
import { type Theme, alpha, useTheme } from '@mui/material/styles';
import { keyframes } from '@mui/system';
import { Icon } from '@iconify/react';

import ShareLinkDialog from '../ui/ShareLinkDialog';
import { TOUCH } from '../ui/touch';
import {
  DOCS_URL,
  HEADER_HEIGHT,
  PAGE_BACKGROUND,
  THUMBNAIL_BACKGROUND,
} from '../config/constants';
import type { DataSourceType, TissueEntry, TissueSet } from '../config/types';
import { SPATIALDATA_THUMBNAIL_PATH } from '../spatialdata/sidecars';
import { SHARE_PARAM, MAX_SAVED_VIEWS, savedViewUUID, type SavedView } from '../utils/shareState';
import type { Preset } from '../utils/presets';
import { ClearAllPresets, PresetCard } from '../ui/PresetCard';
import {
  buildTissueIndex,
  clampPage,
  emptyStateKind,
  filterTissueIndex,
  metadataFilterOptions,
  pageCount,
  pageSlice,
  resolveTissuePageSize,
  resultSummary,
  toMetadataValues,
  formatCellCount,
} from '../utils/tissueFilter';
import { EASE_OUT, enter, popIn, riseIn, stagger } from '../ui/motion';

interface TissueThumbnailProps {
  uuid: string;
  rootUrl: string;
  dataSourceType?: DataSourceType;
}

export const TissueThumbnail: React.FC<TissueThumbnailProps> = ({
  uuid,
  rootUrl,
  dataSourceType,
}) => {
  // thumbnail.png is optional (a SpatialData store has none until
  // data/prep_spatialdata.py writes images/thumbnail.png), so a failed load gets
  // a labeled tile, not a broken-image icon.
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const path = dataSourceType === 'spatialData' ? SPATIALDATA_THUMBNAIL_PATH : 'thumbnail.png';
  const storeDir = dataSourceType === 'spatialData' ? `${uuid}.zarr` : `${uuid}-spatial-viz.zarr`;
  const src = `${rootUrl}/${storeDir}/${path}`;
  useEffect(() => setFailed(false), [src]);
  return (
    <Box
      sx={{
        width: '100%',
        height: 180,
        backgroundColor: THUMBNAIL_BACKGROUND,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
      }}
    >
      {/* No display:none placeholder (and so no loading spinner overlay): an element
          with no layout box can never intersect the viewport, so it would deadlock
          loading="lazy" (never shown → never loads → never shown). The black box
          above is the placeholder. */}
      {failed ? (
        <Typography variant="body2" sx={{ color: 'grey.500' }}>
          No preview
        </Typography>
      ) : (
        <img
          src={src}
          alt="Tissue preview"
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
          onLoad={() => setLoaded(true)}
          style={{
            maxWidth: '100%',
            maxHeight: '100%',
            objectFit: 'contain',
            display: 'block',
            opacity: loaded ? 1 : 0,
            transition: `opacity 400ms ease, transform 400ms ${EASE_OUT}`,
          }}
        />
      )}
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
  // Saved presets (newest first), listed to review and delete; they are applied
  // from the tissue viewer.
  presets: Preset[];
  onDeletePreset: (id: string) => void;
  onClearPresets: (ids: string[]) => void;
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
  // Present only while rootUrl is a connected bucket (not this deployment's own
  // origin); drops the remembered bucket so local data is used again.
  onUseLocalData?: () => void;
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

// Slow ambient drift for the bucket-prompt card's blurred background image.
const slowPan = keyframes`
  0% { transform: translate(-4%, -4%) scale(1.15); }
  50% { transform: translate(4%, 4%) scale(1.15); }
  100% { transform: translate(-4%, -4%) scale(1.15); }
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

// The typewriter ticks every 25-45ms. Held here rather than in the page, so each
// tick re-renders this text alone: as page state it re-rendered the whole gallery
// ~30×/s even while the prompt was hidden, and the re-renders swapped out the
// hovered icon's <path> mid-press, so Chrome dropped the click.
function TypewriterPlaceholder({ examples }: { examples: string[] }) {
  return <>{useTypewriterPlaceholder(examples)}</>;
}

// The greeting collapses away when the search opens, so the page's h1 can't live
// on it — this keeps a stable one in the accessibility tree either way.
const visuallyHidden = {
  position: 'absolute',
  width: 1,
  height: 1,
  p: 0,
  m: -1,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
  border: 0,
} as const;

// Read once at import, like App's SHARE_BASE. Keeping page size out of state
// makes it immutable at runtime, which removes a whole class of stale-page bugs.
const PAGE_SIZE = resolveTissuePageSize();

interface TissueCardProps {
  // Position on the page, for the entrance cascade.
  index: number;
  uuid: string;
  tissue: TissueEntry;
  rootUrl: string;
  onSelect: (uuid: string) => void;
}

// The surface recipe the viewer's menus use (PresetCard, the lasso stats): a
// faint fill and a hairline drawn as an inset shadow, so it adds no layout. On
// this page's grey in light mode a faint fill reads as muddy, so it is white there,
// like the tissue cards.
const softSurface = (theme: Theme, fill = 0.03, line = 0.08) => ({
  backgroundColor:
    theme.palette.mode === 'light'
      ? theme.palette.background.paper
      : alpha(theme.palette.text.primary, fill),
  boxShadow: `inset 0 0 0 1px ${alpha(theme.palette.text.primary, line)}`,
});

// A plain fade for the page and its panel contents (the tissue cards keep their
// one-after-another landing).
const fade = keyframes`
  from { opacity: 0; }
  to { opacity: 1; }
`;

// Hairline used for card edges and the card footer rule.
const hairline = (theme: Theme, a = 0.1) => alpha(theme.palette.text.primary, a);

// Side panel widths from sm up (phones use Drawers at their own widths).
const FILTERS_WIDTH = 260;
const RIGHT_PANEL_WIDTH = 360;
// The search bubble's width from lg up. It is centred on the page, not the card
// column, so below a panel's threshold viewport width it reaches over that
// panel's header.
const SEARCH_WIDTH_LG = 720;
const searchClears = (panelWidth: number) =>
  `@media (min-width: ${2 * panelWidth + SEARCH_WIDTH_LG}px)`;
// Width of a tissue card column. Fixed, not 1fr: the panels push the grid, and with
// stretchy columns every card widened when one opened. Fixed, a column just drops.
const CARD_WIDTH = 300;

// A side panel from sm up, inline beside the grid so opening it makes room (the
// grid re-centers its fixed-width columns). Collapse keeps it out of the a11y tree
// while closed.
function SidePanel({
  side,
  open,
  children,
}: {
  side: 'left' | 'right';
  open: boolean;
  children: React.ReactNode;
}) {
  return (
    <Collapse
      orientation="horizontal"
      in={open}
      timeout={260}
      easing={EASE_OUT}
      sx={{ flexShrink: 0, height: '100%' }}
    >
      <Box
        sx={(theme) => ({
          height: '100%',
          display: 'flex',
          [side === 'left' ? 'borderRight' : 'borderLeft']: `1px solid ${theme.palette.divider}`,
        })}
      >
        {children}
      </Box>
    </Collapse>
  );
}

// Body of a side panel (filters, saved views, presets). The header row (close,
// title, clear) stays put and only the content under it scrolls.
function SidePanelBody({
  side,
  header,
  children,
}: {
  side: 'left' | 'right';
  header: React.ReactNode;
  children: React.ReactNode;
}) {
  const left = side === 'left';
  return (
    <Box
      sx={{
        width: left ? { xs: 300, sm: FILTERS_WIDTH } : { xs: 320, sm: RIGHT_PANEL_WIDTH },
        maxWidth: left ? 300 : 400,
        flexShrink: 0,
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 1,
          flexShrink: 0,
          px: 3,
          pb: left ? 2.5 : 1,
          // From sm up, below the search bubble where it reaches over the panel;
          // where it can't, the panel's ordinary top padding.
          pt: { xs: 3, sm: 8 },
          [searchClears(left ? FILTERS_WIDTH : RIGHT_PANEL_WIDTH)]: { pt: 3 },
        }}
      >
        {header}
      </Box>
      <Box sx={{ flexGrow: 1, minHeight: 0, overflowY: 'auto', px: 3, pb: 3 }}>{children}</Box>
    </Box>
  );
}

// Panel headings and the filter group labels.
const PanelTitle = ({ children }: { children: React.ReactNode }) => (
  <Typography variant="subtitle1" component="h2" sx={{ fontWeight: 600, lineHeight: 1.3 }}>
    {children}
  </Typography>
);

const SectionLabel = ({ children }: { children: React.ReactNode }) => (
  <Typography
    variant="caption"
    sx={{
      display: 'block',
      mb: 1,
      color: 'text.secondary',
      fontWeight: 600,
      textTransform: 'uppercase',
      letterSpacing: 0.8,
    }}
  >
    {children}
  </Typography>
);

// A card's description, cut to two lines so the cards line up. When the text runs
// past them, "More" opens the full text in a popover.
function CardDescription({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [clipped, setClipped] = useState(false);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  // Measured, not guessed from the length: it depends on the font and the words.
  // The observer catches the web font landing after the first layout.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setClipped(el.scrollHeight > el.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text]);
  return (
    <Box sx={{ mt: 1 }}>
      <Typography
        ref={ref}
        variant="body2"
        sx={{
          fontSize: '0.8rem',
          color: 'text.secondary',
          display: '-webkit-box',
          WebkitLineClamp: 2,
          WebkitBoxOrient: 'vertical',
          overflow: 'hidden',
        }}
      >
        {text}
      </Typography>
      {clipped && (
        <Button
          size="small"
          onClick={(e) => setAnchor(e.currentTarget)}
          aria-label="Show the full description"
          aria-haspopup="dialog"
          aria-expanded={!!anchor}
          sx={{
            minWidth: 0,
            p: 0,
            mt: 0.25,
            fontSize: '0.75rem',
            fontWeight: 600,
            textTransform: 'none',
            '&:hover': { backgroundColor: 'transparent', textDecoration: 'underline' },
          }}
        >
          More
        </Button>
      )}
      <Popover
        open={!!anchor}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        transformOrigin={{ vertical: 'top', horizontal: 'left' }}
        slotProps={{
          paper: {
            role: 'dialog',
            'aria-label': 'Description',
            sx: (theme) => ({
              mt: 0.5,
              p: 1.5,
              maxWidth: CARD_WIDTH + 40,
              maxHeight: 320,
              overflowY: 'auto',
              borderRadius: '10px',
              boxShadow: `0 8px 24px ${alpha(theme.palette.common.black, 0.18)}`,
            }),
          },
        }}
      >
        <Typography
          variant="body2"
          sx={{ fontSize: '0.8rem', whiteSpace: 'pre-line', wordBreak: 'break-word' }}
        >
          {text}
        </Typography>
      </Popover>
    </Box>
  );
}

// Memoized because a keystroke in the search box re-renders this page while a
// page holds up to PAGE_SIZE of these. `tissue` is the manifest object by
// reference, `rootUrl` a string and `onSelect` App's setSelectedDatasetUUID, so the
// shallow compare actually bails out — don't add a prop built inline in the parent.
const TissueCard = memo<TissueCardProps>(({ index, uuid, tissue, rootUrl, onSelect }) => {
  const tags = tissue.filterableMetadata
    ? Object.values(tissue.filterableMetadata).flatMap((mVal) =>
        toMetadataValues(mVal).filter((v) => v && v !== 'Unknown'),
      )
    : [];
  return (
    <Card
      sx={(theme) => ({
        display: 'flex',
        flexDirection: 'column',
        borderRadius: '10px',
        backgroundImage: 'none',
        backgroundColor: theme.palette.background.paper,
        boxShadow: `inset 0 0 0 1px ${hairline(theme)}`,
        transition: 'box-shadow 150ms',
        // Cards land one after another as a page loads.
        ...enter(riseIn, { duration: 480, delay: stagger(index, 45, 12) }),
        '&:hover': { boxShadow: `inset 0 0 0 1px ${hairline(theme, 0.24)}` },
      })}
    >
      {/* The picture opens the tissue too; the button stays as the labelled action. */}
      <Box
        onClick={() => onSelect(uuid)}
        sx={{ p: '1px', pb: 0, cursor: 'pointer', '& img': { transition: 'none' } }}
      >
        {/* Top corners follow the card's 10px radius minus the 1px inset. */}
        <Box sx={{ borderRadius: '9px 9px 0 0', overflow: 'hidden' }}>
          <TissueThumbnail uuid={uuid} rootUrl={rootUrl} dataSourceType={tissue.dataSourceType} />
        </Box>
      </Box>

      <CardContent sx={{ flexGrow: 1, px: 2, pt: 1.5, pb: 1.5, '&:last-child': { pb: 1.5 } }}>
        <Typography
          component="div"
          sx={{ fontSize: '0.95rem', fontWeight: 600, lineHeight: 1.35, wordBreak: 'break-word' }}
        >
          {tissue.majorLabel ?? tissue.tissueID}
        </Typography>
        {tags.length > 0 && (
          // Not clickable, so no role: the sidebar's chips stay the only buttons.
          <Box sx={{ mt: 1, display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
            {tags.map((tag, i) => (
              <Chip
                // biome-ignore lint/suspicious/noArrayIndexKey: values can repeat across keys
                key={`${i}-${tag}`}
                label={tag}
                size="small"
                variant="outlined"
                sx={(theme) => ({
                  height: 22,
                  fontSize: '0.72rem',
                  color: 'text.secondary',
                  borderColor: hairline(theme, 0.16),
                  '& .MuiChip-label': { px: 1 },
                })}
              />
            ))}
          </Box>
        )}
        {tissue.description && <CardDescription text={tissue.description} />}
      </CardContent>

      <CardActions
        disableSpacing
        sx={(theme) => ({
          px: 2,
          py: 1,
          gap: 1,
          borderTop: `1px solid ${hairline(theme, 0.07)}`,
        })}
      >
        {tissue.nCells && (
          <Typography
            variant="caption"
            sx={{ color: 'text.secondary', fontVariantNumeric: 'tabular-nums' }}
          >
            {`${formatCellCount(tissue.nCells)} Cells`}
          </Typography>
        )}
        <Button
          size="small"
          onClick={() => onSelect(uuid)}
          sx={{
            ml: 'auto',
            px: 1,
            textTransform: 'none',
            fontWeight: 600,
            borderRadius: '6px',
          }}
        >
          Load Tissue
        </Button>
      </CardActions>
    </Card>
  );
});
TissueCard.displayName = 'TissueCard';

const MultiTissueLandingPage: React.FC<MultiTissueLandingPageProps> = ({
  mode,
  onSelectTissue,
  availableTissues,
  manifestStatus,
  savedViews,
  onLoadSavedView,
  onDeleteSavedView,
  onClearSavedViews,
  presets,
  onDeletePreset,
  onClearPresets,
  shareBase,
  rootUrl,
  onBucketUrlSubmit,
  onUseLocalData,
  bucketUrlError,
  manifestFetchError,
  bucketPromptRequestToken,
}) => {
  const theme = useTheme();
  // On phones the two side columns would crowd out the tissue cards, so they
  // start collapsed there (the user can still expand them with the chevron).
  const isSmallScreen = useMediaQuery(theme.breakpoints.down('md'));
  // Phones specifically: below sm the side panels become Drawers and the two
  // floating bubbles drop to their compact form.
  const isPhone = useMediaQuery(theme.breakpoints.down('sm'));

  // A single state object to hold all active filters
  const [activeFilters, setActiveFilters] = useState<Record<string, string>>({});

  // The raw search box value, and the DESIRED page. Neither is rendered directly:
  // the list reads a deferred copy of the query, and `page` is always run through
  // clampPage first, so the page indicator can never disagree with the cards.
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);

  // The card column is the scroll container (the page root is overflow:hidden), so
  // a page change has to scroll this, not the window.
  const gridRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  // copied: link is on the clipboard. fallback: clipboard unavailable (e.g. HTTP
  // non-localhost) — show the URL for the user to copy manually.
  const [linkSnack, setLinkSnack] = useState<{ open: boolean; copied: boolean; url: string }>({
    open: false,
    copied: false,
    url: '',
  });

  // Open state for the side panels (see SidePanel).
  // Closed at every size: the toggles live in the search bubble, and the cards are
  // what the page is for. An active filter is still advertised by the badge there.
  const [filtersHidden, setFiltersHidden] = useState(true);
  // Saved views and presets share the right edge, so opening one closes the other.
  const [rightPanel, setRightPanel] = useState<'saved' | 'presets' | null>(null);
  const savedViewsHidden = rightPanel !== 'saved';
  const presetsHidden = rightPanel !== 'presets';
  const toggleRightPanel = (panel: 'saved' | 'presets') =>
    setRightPanel((prev) => (prev === panel ? null : panel));

  // Escape closes the side panels (the search field's own Escape, which clears
  // the query, stops there first when there is one).
  const anyPanelOpen = !filtersHidden || rightPanel !== null;
  useEffect(() => {
    if (!anyPanelOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      setFiltersHidden(true);
      setRightPanel(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [anyPanelOpen]);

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

  // Filters are useless with no manifest to derive them from, and the toggle that
  // would reopen this panel lives in the search bubble, which is hidden while the
  // connect-a-data-source prompt is up — so a failed manifest always collapses it.
  // It does NOT reopen on success: both panels are opt-in from the bubble.
  useEffect(() => {
    if (manifestStatus === 'failed') setFiltersHidden(true);
  }, [manifestStatus]);
  const [bucketUrlInput, setBucketUrlInput] = useState('');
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

  // Keeps typing responsive: the input updates urgently, the (re-filtered,
  // re-paginated) card grid follows in a lower-priority render.
  const deferredQuery = useDeferredValue(query);

  // Both read the WHOLE manifest — the chips and the search have to see tissues
  // that aren't on the current page.
  const metadataOptions = useMemo(
    () => metadataFilterOptions(availableTissues),
    [availableTissues],
  );
  const tissueIndex = useMemo(() => buildTissueIndex(availableTissues), [availableTissues]);

  const { rows, queryOnlyCount } = useMemo(
    () => filterTissueIndex(tissueIndex, activeFilters, deferredQuery),
    [tissueIndex, activeFilters, deferredQuery],
  );

  // Paginate LAST, and derive all three from the same `rows` in the same render.
  const pages = pageCount(rows.length, PAGE_SIZE);
  const safePage = clampPage(page, rows.length, PAGE_SIZE);
  const visible = useMemo(() => pageSlice(rows, safePage, PAGE_SIZE), [rows, safePage]);

  const listReady = manifestStatus !== 'failed' && availableTissues != null;
  const hasQuery = deferredQuery.trim() !== '';
  const activeFilterCount = Object.keys(activeFilters).length;
  const hasFilters = activeFilterCount > 0;
  const summary = resultSummary(rows.length, tissueIndex.length, safePage, PAGE_SIZE);
  const emptyKind = emptyStateKind(
    tissueIndex.length,
    rows.length,
    queryOnlyCount,
    hasQuery,
    hasFilters,
  );

  // Every input that changes the result set sends the user back to page 1;
  // clampPage above is the safety net for anything that doesn't go through here.
  const handleQueryChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setQuery(e.target.value);
    setPage(1);
  };

  const clearSearch = () => {
    setQuery('');
    setPage(1);
    searchRef.current?.focus();
  };

  const clearFilters = () => {
    setActiveFilters({});
    setPage(1);
  };

  const toggleFilter = (metaKey: string, val: string) => {
    setActiveFilters((prev) => {
      const next = { ...prev };
      // Toggle filter on/off or swap to new value
      if (next[metaKey] === val) delete next[metaKey];
      else next[metaKey] = val;
      return next;
    });
    setPage(1);
  };

  const handlePageChange = (_e: React.ChangeEvent<unknown>, next: number) => {
    setPage(next);
    // In the handler and not an effect on [safePage], so a filter that clamps the
    // page down doesn't yank a scrolled-down user to the top mid-typing.
    gridRef.current?.scrollTo({ top: 0 });
  };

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

  // Fixed strings, never the user's query interpolated back at them. The combined
  // case is the payoff of queryOnlyCount: it names which constraint has no hits,
  // instead of blaming the filters for a typo.
  const emptyCopy = {
    'no-tissues': {
      primary: 'No tissues available',
      secondary: "This deployment's tissue set is empty.",
    },
    'no-query-match': {
      primary: 'No tissues match your search',
      secondary:
        'Search covers the tissue name, description, metadata, cell count and sample info.',
    },
    'no-combined-match': {
      primary: 'No tissues match your search and filters',
      secondary:
        queryOnlyCount === 1
          ? '1 tissue matches the search without the filters.'
          : `${queryOnlyCount} tissues match the search without the filters.`,
    },
    'no-filter-match': {
      primary: 'No tissues match your filters',
      secondary: 'Try removing a filter, or search by name instead.',
    },
    none: { primary: '', secondary: '' },
  }[emptyKind];

  // Both side panels start closed and are opened from the icons in the search
  // bubble. On a phone they open as Drawers: pushed inline at 80vw they squeezed
  // the card column to 42px. Assigned to consts so one body serves both containers.
  const filtersPanel = (
    <SidePanelBody
      side="left"
      header={
        <>
          <PanelTitle>Filters</PanelTitle>
          {hasFilters && (
            <Link
              component="button"
              variant="caption"
              onClick={clearFilters}
              sx={{ ml: 'auto', [TOUCH]: { py: 1 } }}
            >
              Clear
            </Link>
          )}
          <Tooltip title="Close filters panel" arrow>
            <IconButton
              onClick={() => setFiltersHidden(true)}
              size="small"
              aria-label="Close filters panel"
              sx={{ ml: hasFilters ? 0 : 'auto', mr: -0.5, color: 'text.secondary' }}
            >
              <Icon
                icon="material-symbols-light:left-panel-close-outline-rounded"
                width={22}
                height={22}
              />
            </IconButton>
          </Tooltip>
        </>
      }
    >
      {manifestStatus === 'failed' ? (
        <Typography variant="body2" color="text.secondary">
          Filters unavailable.
        </Typography>
      ) : !availableTissues ? (
        <CircularProgress />
      ) : (
        <Stack spacing={2.5}>
          {Object.entries(metadataOptions).map(([metaKey, metaValues]) => (
            <Box key={metaKey}>
              <SectionLabel>{metaKey}</SectionLabel>
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75 }}>
                {metaValues.map((val) => {
                  const isActive = activeFilters[metaKey] === val;
                  // One neutral style for every group: selected is inverted ink, not a
                  // different hue per metadata key.
                  return (
                    <Chip
                      key={val}
                      label={val}
                      size="small"
                      onClick={() => toggleFilter(metaKey, val)}
                      variant="outlined"
                      aria-pressed={isActive}
                      sx={(t) => ({
                        borderColor: isActive ? t.palette.text.primary : hairline(t, 0.16),
                        ...(isActive
                          ? {
                              color: t.palette.background.paper,
                              backgroundColor: `${t.palette.text.primary} !important`,
                            }
                          : { color: t.palette.text.secondary }),
                        [TOUCH]: { height: 32 },
                      })}
                    />
                  );
                })}
              </Box>
            </Box>
          ))}
        </Stack>
      )}
    </SidePanelBody>
  );

  const savedViewsPanel = (
    <SidePanelBody
      side="right"
      header={
        <>
          <Tooltip title="Close saved views panel" arrow>
            <IconButton
              onClick={() => setRightPanel(null)}
              size="small"
              sx={{ ml: -0.5, color: 'text.secondary' }}
              aria-label="Close saved views panel"
            >
              <Icon
                icon="material-symbols-light:right-panel-close-outline-rounded"
                width={22}
                height={22}
              />
            </IconButton>
          </Tooltip>
          <PanelTitle>Saved views</PanelTitle>
          <Link
            component="button"
            variant="caption"
            sx={{ ml: 'auto', flexShrink: 0, [TOUCH]: { py: 1 } }}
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
          </Link>
        </>
      }
    >
      {/* Slots used out of the cap, which counts only the views listed below (the
          cap is per tissue set). Hidden when the scope isn't known, since then the
          count wouldn't describe what saving does — and saving is refused anyway. */}
      <Box sx={{ mb: 2 }}>
        {scopeKnown &&
          (() => {
            const used = visibleSavedViews.length;
            const full = used >= MAX_SAVED_VIEWS;
            const near = !full && used >= MAX_SAVED_VIEWS - 2;
            const tone = full
              ? theme.palette.error.main
              : near
                ? theme.palette.warning.main
                : theme.palette.primary.main;
            return (
              <>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                  {(full || near) && (
                    <Icon
                      icon="material-symbols-light:warning"
                      width={16}
                      height={16}
                      color={tone}
                    />
                  )}
                  <Typography variant="caption" color="text.secondary">
                    {used}/{MAX_SAVED_VIEWS} slots used
                  </Typography>
                </Box>
                <Box
                  aria-hidden
                  sx={{
                    mt: 0.75,
                    height: 4,
                    borderRadius: 2,
                    overflow: 'hidden',
                    backgroundColor: alpha(theme.palette.text.primary, 0.08),
                  }}
                >
                  <Box
                    sx={{
                      height: '100%',
                      width: `${Math.min(100, (used / MAX_SAVED_VIEWS) * 100)}%`,
                      borderRadius: 2,
                      backgroundColor: tone,
                      transition: `width 300ms ${EASE_OUT}`,
                    }}
                  />
                </Box>
                {full && (
                  <Typography variant="caption" color="error" sx={{ display: 'block', mt: 0.75 }}>
                    Adding a new saved view will delete the oldest one for this tissue set.
                  </Typography>
                )}
              </>
            );
          })()}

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

      <Stack spacing={1.5}>
        {visibleSavedViews.map((view) => (
          <Box
            key={view.id}
            sx={(t) => ({
              p: 1,
              borderRadius: '12px',
              ...softSurface(t),
              transition: 'background-color 150ms, box-shadow 150ms',
              ...enter(fade, { duration: 240, easing: 'ease-out' }),
              '&:hover': softSurface(t, 0.05, 0.14),
              // Quiet until the card is pointed at, as on the preset cards.
              '& .view-delete': { opacity: 0.5, transition: 'opacity 150ms' },
              '&:hover .view-delete, & .view-delete:focus-visible': { opacity: 1 },
              [TOUCH]: { '& .view-delete': { opacity: 1 } },
            })}
          >
            <Box
              onClick={() => onLoadSavedView(view.blob)}
              sx={{
                borderRadius: '8px',
                overflow: 'hidden',
                cursor: 'pointer',
                backgroundColor: THUMBNAIL_BACKGROUND,
                '& img': { transition: `transform 400ms ${EASE_OUT}` },
                '&:hover img': { transform: 'scale(1.03)' },
              }}
            >
              {view.thumbnail ? (
                <Box
                  component="img"
                  src={view.thumbnail}
                  alt="Saved view preview"
                  sx={{ width: '100%', display: 'block' }}
                />
              ) : (
                <Box
                  sx={{
                    height: 140,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Typography variant="caption" sx={{ color: 'grey.500' }}>
                    No preview
                  </Typography>
                </Box>
              )}
            </Box>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mt: 1, pl: 0.5 }}>
              <Typography
                variant="body2"
                sx={{
                  flex: 1,
                  minWidth: 0,
                  fontWeight: 600,
                  wordBreak: 'break-word',
                  color: view.name ? 'text.primary' : 'text.secondary',
                }}
              >
                {view.name || 'Untitled view'}
              </Typography>
              <Tooltip title="Copy a shareable link to this view" arrow>
                <IconButton
                  onClick={() => handleCopyLink(view.blob)}
                  size="small"
                  aria-label="Copy a shareable link to this view"
                  sx={{ p: 0.5, color: 'text.secondary' }}
                >
                  <Icon icon="material-symbols-light:link-2" width={20} height={20} />
                </IconButton>
              </Tooltip>
              <Tooltip title="Delete this saved view" arrow>
                <IconButton
                  className="view-delete"
                  onClick={() => onDeleteSavedView(view.id)}
                  size="small"
                  aria-label="Delete this saved view"
                  sx={{ p: 0.5, color: 'text.secondary' }}
                >
                  <Icon icon="material-symbols-light:delete-outline" width={20} height={20} />
                </IconButton>
              </Tooltip>
              <Button
                size="small"
                onClick={() => onLoadSavedView(view.blob)}
                sx={{
                  flexShrink: 0,
                  minWidth: 0,
                  px: 1,
                  fontWeight: 600,
                  borderRadius: '6px',
                  textTransform: 'none',
                }}
              >
                Load view
              </Button>
            </Box>
          </Box>
        ))}
      </Stack>
    </SidePanelBody>
  );

  // Presets are made and applied in the tissue viewer; here they can be reviewed
  // and deleted.
  const presetsPanel = (
    <SidePanelBody
      side="right"
      header={
        <>
          <Tooltip title="Close presets panel" arrow>
            <IconButton
              onClick={() => setRightPanel(null)}
              size="small"
              sx={{ ml: -0.5, color: 'text.secondary' }}
              aria-label="Close presets panel"
            >
              <Icon
                icon="material-symbols-light:right-panel-close-outline-rounded"
                width={22}
                height={22}
              />
            </IconButton>
          </Tooltip>
          <PanelTitle>Presets</PanelTitle>
          {/* Like saved views' "Clear all": only the presets listed here. */}
          <ClearAllPresets presets={presets} onClear={onClearPresets} />
        </>
      }
    >
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 2 }}>
        Saved in the tissue viewer. Open a tissue, then apply one from the Presets panel in its
        sidebar.
      </Typography>
      <Stack spacing={1.5}>
        {presets.map((preset) => (
          <Box key={preset.id} sx={enter(fade, { duration: 240, easing: 'ease-out' })}>
            <PresetCard preset={preset} onDelete={onDeletePreset} raised />
          </Box>
        ))}
      </Stack>
    </SidePanelBody>
  );

  return (
    <Box
      sx={{
        position: 'relative',
        display: 'flex',
        flexDirection: 'row',
        // dvh, not vh: mobile browsers report 100vh as the viewport WITHOUT their
        // retractable chrome, so the column overshot the visible area and the floating
        // pager sat behind the address bar. App.tsx:481 already does this for the
        // viewer. Identical to vh on desktop.
        height: `calc(100dvh - ${HEADER_HEIGHT}px)`,
        backgroundColor: PAGE_BACKGROUND[mode],
        color: theme.palette.text.primary,
        overflow: 'hidden',
        ...enter(fade, { duration: 240, easing: 'ease-out' }),
      }}
    >
      {/* SEARCH — anchored to the page, not the card column: the panels resize the
          column, and a bubble centred in it moved its own toggles out from under the
          pointer, so a second click to close landed on the field. Same floating-bubble
          treatment as the pager. The bubble IS the
          field's chrome, so the input's own outline is removed — which means the
          focus ring has to move to the bubble too. */}
      {listReady && !showBucketPrompt && (
        <Paper
          elevation={6}
          sx={{
            position: 'absolute',
            top: 12,
            // Centred with left/right + auto margins, like the pager below.
            left: 0,
            right: 0,
            mx: 'auto',
            zIndex: 1,
            display: 'flex',
            alignItems: 'center',
            width: { xs: 'calc(100% - 16px)', sm: 480, md: 620, lg: SEARCH_WIDTH_LG },
            maxWidth: { xs: 'calc(100% - 16px)', sm: 'calc(100% - 24px)' },
            px: { xs: 0.25, sm: 1 },
            py: 0.25,
            borderRadius: 6,
            backgroundColor: alpha(theme.palette.background.paper, 0.94),
            backgroundImage: 'none',
            backdropFilter: 'blur(8px)',
            border: `1px solid ${theme.palette.divider}`,
            boxShadow: `0 8px 24px ${alpha('#000', mode === 'dark' ? 0.4 : 0.1)}`,
            transition: theme.transitions.create(['border-color', 'box-shadow'], {
              duration: theme.transitions.duration.shorter,
            }),
            '&:focus-within': {
              borderColor: theme.palette.primary.main,
              boxShadow: `0 0 0 3px ${alpha(theme.palette.primary.main, 0.2)}`,
            },
          }}
        >
          <TextField
            fullWidth
            size="small"
            value={query}
            inputRef={searchRef}
            onChange={handleQueryChange}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && query !== '') {
                e.preventDefault(); // one Escape, one thing: keep the panels open
                clearSearch();
              }
            }}
            placeholder={
              isPhone ? 'Search tissues…' : 'Search tissues by name, description, metadata…'
            }
            sx={{ '& .MuiOutlinedInput-notchedOutline': { border: 'none' } }}
            slotProps={{
              htmlInput: {
                'aria-label': 'Search tissues',
                autoComplete: 'off',
                spellCheck: false,
              },
              input: {
                startAdornment: (
                  <InputAdornment position="start">
                    <Icon icon="material-symbols-light:search" width={22} height={22} />
                  </InputAdornment>
                ),
                endAdornment: query ? (
                  <InputAdornment position="end">
                    <IconButton size="small" aria-label="Clear search" onClick={clearSearch}>
                      <Icon icon="material-symbols-light:close" width={20} height={20} />
                    </IconButton>
                  </InputAdornment>
                ) : null,
              },
            }}
          />

          <Divider orientation="vertical" flexItem sx={{ my: 0.75 }} />

          {/* The only way into the panels now that both start closed, so they sit
              with the search rather than on the old edge rails (which cost ~57px
              of column width on a phone to show one chevron). */}
          <Tooltip title={filtersHidden ? 'Show filters' : 'Hide filters'} arrow>
            <IconButton
              color={filtersHidden ? 'default' : 'primary'}
              onClick={() => setFiltersHidden((v) => !v)}
              aria-label={filtersHidden ? 'Show filters' : 'Hide filters'}
              aria-expanded={!filtersHidden}
            >
              {/* Hiding the panel by default risks an invisible active filter, so
                  the count is advertised here. */}
              <Badge badgeContent={activeFilterCount} color="primary">
                <Icon
                  icon="material-symbols-light:filter-list-rounded"
                  width={isPhone ? 20 : 24}
                  height={isPhone ? 20 : 24}
                />
              </Badge>
            </IconButton>
          </Tooltip>

          {savedViewsColumnHasContent && (
            <Tooltip title={savedViewsHidden ? 'Show saved views' : 'Hide saved views'} arrow>
              <IconButton
                color={savedViewsHidden ? 'default' : 'primary'}
                onClick={() => toggleRightPanel('saved')}
                aria-label={savedViewsHidden ? 'Show saved views' : 'Hide saved views'}
                aria-expanded={!savedViewsHidden}
              >
                <Badge badgeContent={visibleSavedViews.length} color="primary">
                  <Icon
                    icon="material-symbols-light:bookmarks-outline"
                    width={isPhone ? 20 : 24}
                    height={isPhone ? 20 : 24}
                  />
                </Badge>
              </IconButton>
            </Tooltip>
          )}

          {/* Like saved views, only offered once there is something to show. */}
          {presets.length > 0 && (
            <Tooltip title={presetsHidden ? 'Show presets' : 'Hide presets'} arrow>
              <IconButton
                color={presetsHidden ? 'default' : 'primary'}
                onClick={() => toggleRightPanel('presets')}
                aria-label={presetsHidden ? 'Show presets' : 'Hide presets'}
                aria-expanded={!presetsHidden}
              >
                <Badge badgeContent={presets.length} color="primary">
                  <Icon
                    icon="material-symbols-light:library-add-outline-rounded"
                    width={isPhone ? 20 : 24}
                    height={isPhone ? 20 : 24}
                  />
                </Badge>
              </IconButton>
            </Tooltip>
          )}
        </Paper>
      )}

      {/* FILTERS PANEL — Drawer on a phone, an inline SidePanel from sm up */}
      {isPhone ? (
        <Drawer
          anchor="left"
          open={!filtersHidden}
          onClose={() => setFiltersHidden(true)}
          slotProps={{ paper: { sx: { backgroundImage: 'none' } } }}
        >
          {filtersPanel}
        </Drawer>
      ) : (
        <SidePanel side="left" open={!filtersHidden}>
          {filtersPanel}
        </SidePanel>
      )}

      {/* TISSUE CARDS — a full-height scroller with the search and the pager floating
          over it. Nothing takes layout height above the grid, so the cards start flush
          against the header and slide behind the search bubble as they scroll. */}
      <Box
        sx={{
          position: 'relative',
          zIndex: 0,
          flexGrow: 1,
          minWidth: 0,
          height: '100%',
          overflow: 'hidden',
        }}
      >
        <Box component="h1" sx={visuallyHidden}>
          SpaceLab — select a tissue
        </Box>

        {/* Ambient blurred background behind the "connect to a data source"
            card, drifting very slowly so it never distracts from the form. */}
        {(showBucketPrompt || manifestStatus === 'failed') && (
          <Box
            aria-hidden
            sx={{
              position: 'absolute',
              zIndex: -1,
              inset: '-90%',
              backgroundImage: 'url(blurred-bg.jpg)',
              backgroundSize: 'cover',
              backgroundPosition: 'center',
              filter: 'blur(6px)',
              opacity: mode === 'dark' ? 1 : 1,
              animation: `${slowPan} 60s ease-in-out infinite`,
              '@media (prefers-reduced-motion: reduce)': {
                animation: 'none',
              },
            }}
          />
        )}

        <Box
          ref={gridRef}
          sx={{
            height: '100%',
            overflowY: 'auto',
            px: 3,
            // Padding, not a margin or a spacer above the scroller: it is part of the
            // scrollable content, so the cards REST below the search bubble but scroll
            // out from under it and up to the header edge. pb does the same for the
            // pager bubble at the other end.
            pt: 9,
            pb: { xs: 13, sm: 9 },
          }}
        >
          {showBucketPrompt || manifestStatus === 'failed' ? (
            <Card
              variant="outlined"
              sx={{
                opacity: '100%',
                position: 'relative',
                maxWidth: 640,
                mx: 'auto',
                p: 4,
                borderColor: 'divider',
                borderRadius: 2,
                ...enter(popIn, { duration: 420 }),
              }}
            >
              {/* Only when there's an existing connection to go back to — the
                  "no data at all" case has nothing to cancel out of. */}
              {availableTissues && (
                <Tooltip title="Cancel" arrow>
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
                  icon="material-symbols-light:database-outline"
                  width={26}
                  height={26}
                  color={theme.palette.text.secondary}
                />
              </Box>
              {/* h2, not h1: the column now carries a permanent visually hidden h1
                  (above), so this would be a second one. */}
              <Typography
                variant="h6"
                component="h2"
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
              <Typography
                variant="body2"
                color="text.secondary"
                sx={{ mb: 2, textAlign: 'center' }}
              >
                Paste a link to a cloud storage folder containing tissue-set-manifest.json.
              </Typography>
              <Typography
                variant="body2"
                color="text.secondary"
                sx={{ mb: 2, textAlign: 'center' }}
              >
                Read the{' '}
                <Link
                  href={`${DOCS_URL}getting-started.html`}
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
                      <TypewriterPlaceholder examples={BUCKET_URL_EXAMPLES} />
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
          ) : !availableTissues ? (
            <Box sx={{ display: 'flex', justifyContent: 'center', mt: 4 }}>
              <CircularProgress />
            </Box>
          ) : emptyKind !== 'none' ? (
            <Stack
              spacing={1.5}
              sx={{
                alignItems: 'center',
                mt: 8,
                textAlign: 'center',
                px: 2,
                ...enter(fade, { duration: 240, easing: 'ease-out' }),
              }}
            >
              <Icon icon="material-symbols-light:search-off" width={48} height={48} />
              <Typography variant="h6">{emptyCopy.primary}</Typography>
              <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 460 }}>
                {emptyCopy.secondary}
              </Typography>
              <Stack direction="row" spacing={1}>
                {hasFilters && (
                  <Button size="small" variant="outlined" onClick={clearFilters}>
                    Clear filters
                  </Button>
                )}
                {hasQuery && (
                  // Distinct from the field's own X, which is on screen at the same
                  // time — two buttons named "Clear search" read as duplicates to a
                  // screen reader. The name still contains the visible text (WCAG 2.5.3).
                  <Button
                    size="small"
                    variant="outlined"
                    aria-label="Clear search term"
                    onClick={clearSearch}
                  >
                    Clear search
                  </Button>
                )}
              </Stack>
            </Stack>
          ) : (
            // Fixed-width columns, centred as a block: a short last row still starts
            // at the left, and opening a panel drops a column instead of widening cards.
            // auto-fit (not auto-fill) drops the empty columns, so fewer cards than fill
            // a row, such as a single tissue, are centred instead of sitting at the left.
            <Box
              sx={{
                display: 'grid',
                gridTemplateColumns: { xs: '1fr', sm: `repeat(auto-fit, ${CARD_WIDTH}px)` },
                justifyContent: 'center',
                gap: { xs: 2, sm: 2.5 },
              }}
            >
              {visible.map((row, i) => (
                <TissueCard
                  key={row.uuid}
                  index={i}
                  uuid={row.uuid}
                  tissue={row.entry}
                  rootUrl={rootUrl}
                  onSelect={onSelectTissue}
                />
              ))}
            </Box>
          )}
        </Box>

        {/* Floats over the grid like the viewer's SizeLegend rather than spanning the
            column: a full-width bar cost ~49px of layout height permanently. Still
            outside the scroller, so it stays put at every scroll position. The grid's
            bottom padding gives the last row room to scroll clear of it.

            Holds the pager AND the result count. It survives a single-page result set
            (the pager drops out, the count stays), so the count never disappears and
            the aria-live node is never unmounted. resultSummary returns '' only for an
            empty manifest, which is the one case with nothing to report. */}
        {listReady && !showBucketPrompt && summary !== '' && (
          <Paper
            elevation={6}
            sx={{
              position: 'absolute',
              // Phones only: clears the home indicator / gesture bar, which overlays
              // the bottom of the viewport. env() needs viewport-fit=cover to be
              // non-zero, so the literal is the working value and env() is headroom
              // if that meta is ever added.
              bottom: { xs: 'calc(32px + env(safe-area-inset-bottom, 0px))', sm: 16 },
              // Centred with left/right + auto margins rather than left:50% + a
              // translate: a shrink-to-fit absolute box anchored at 50% can only be
              // as wide as the remaining half of the column, which made the pager
              // wrap onto two lines once the page count grew.
              left: 0,
              right: 0,
              mx: 'auto',
              width: 'fit-content',
              maxWidth: { xs: 'calc(100% - 16px)', sm: 'calc(100% - 24px)' },
              zIndex: 1,
              display: 'flex',
              flexWrap: 'nowrap',
              alignItems: 'center',
              px: { xs: 0.75, sm: 1.5 },
              py: 0.5,
              '& .MuiPagination-ul': { flexWrap: 'nowrap' },
              borderRadius: 6,
              // Near-opaque plus a blur so page numbers stay legible over whatever
              // scrolls behind, and an explicit border because elevation shadows
              // read weakly against dark surfaces.
              backgroundColor: alpha(theme.palette.background.paper, 0.94),
              backgroundImage: 'none',
              backdropFilter: 'blur(8px)',
              border: `1px solid ${theme.palette.divider}`,
              boxShadow: `0 8px 24px ${alpha('#000', mode === 'dark' ? 0.4 : 0.1)}`,
            }}
          >
            {pages > 1 && (
              <>
                <Pagination
                  aria-label="Tissue pages"
                  count={pages}
                  page={safePage}
                  onChange={handlePageChange}
                  color="primary"
                  shape="rounded"
                  // First/last cost two more items on a 390px screen, where prev/next
                  // plus the boundary numbers already reach every page.
                  showFirstButton={!isPhone}
                  showLastButton={!isPhone}
                  size={isSmallScreen ? 'small' : 'medium'}
                  siblingCount={isSmallScreen ? 0 : 1}
                  boundaryCount={1}
                />
                <Divider
                  orientation="vertical"
                  flexItem
                  sx={{ mx: { xs: 0.75, sm: 1.5 }, my: 0.5 }}
                />
              </>
            )}

            {/* Always mounted (the text empties, the node stays) — a live region
                inserted at the same moment as its content is often not announced. */}
            <Typography
              variant={isPhone ? 'caption' : 'body2'}
              color="text.secondary"
              aria-live="polite"
              aria-atomic="true"
              sx={{ whiteSpace: 'nowrap' }}
            >
              {summary}
            </Typography>
          </Paper>
        )}
      </Box>

      {/* SAVED VIEWS PANEL — same treatment. Only reachable when it has content
          (including unreadable entries, so their reclaim button stays available). */}
      {savedViewsColumnHasContent &&
        (isPhone ? (
          <Drawer
            anchor="right"
            open={!savedViewsHidden}
            onClose={() => setRightPanel(null)}
            slotProps={{ paper: { sx: { backgroundImage: 'none' } } }}
          >
            {savedViewsPanel}
          </Drawer>
        ) : (
          <SidePanel side="right" open={!savedViewsHidden}>
            {savedViewsPanel}
          </SidePanel>
        ))}

      {/* PRESETS PANEL — same treatment, sharing the right edge with saved views. */}
      {presets.length > 0 &&
        (isPhone ? (
          <Drawer
            anchor="right"
            open={!presetsHidden}
            onClose={() => setRightPanel(null)}
            slotProps={{ paper: { sx: { backgroundImage: 'none' } } }}
          >
            {presetsPanel}
          </Drawer>
        ) : (
          <SidePanel side="right" open={!presetsHidden}>
            {presetsPanel}
          </SidePanel>
        ))}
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
