import type React from 'react';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';

// ui imports
import { Box, Container, Snackbar, Alert, Tooltip, IconButton } from '@mui/material';
import { Icon } from '@iconify/react';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import CssBaseline from '@mui/material/CssBaseline';

// data layer imports
import type { Deck } from '@deck.gl/core';

// local imports
import type { ActiveSelectionType, DataSource, TissueSet } from './config/types';
import { loadCellBarcodes, useCellExpressionData, useDatssetInfo } from './components/dataLoaders';
import { useSpatialDataCellExpression } from './components/spatialDataLoaders';
import { useUmapAvailable, useUmapCoordinates } from './components/umapData';
import {
  loadSpatialDataCellBarcodes,
  resolveDataSourceType,
  useSpatialDataDatasetInfo,
} from './components/spatialDataLoaders';
import { type CellsLink, useTranscriptsLayer } from './components/TranscriptsLayer';
import { useCellsLayer } from './components/CellsLayer';
import { useImageLayer } from './components/ImageLayer';
import { useLassoTool } from './components/LassoTool';
import LassoOverlay from './components/LassoOverlay';
import LineOverlay from './components/LineOverlay';
import { useExpressionGradient } from './components/ExpressionGradientTool';
import {
  ROOT_URL,
  HEADER_HEIGHT,
  ICON_HEIGHT,
  LARGE_IMAGE_TILE_PX,
  VIEWER_BACKGROUND,
} from './config/constants';
import HeaderBar from './ui/Header';
import TissueLoadingScreen from './ui/TissueLoadingScreen';
import { LoadingPills } from './ui/Loading';
import SideBarMenu from './ui/SideBarMenu';
import DatasetInfoDisplay from './ui/DataInfoMenu';
import MultiTissueLandingPage from './components/MultiTissueLandingPage';
import { handleImageDownload, captureViewThumbnail } from './components/ImageSaver';
import DeckLayers from './components/DeckLayers';
import { defaultUmapPointSize, tissueFrame, useUmapStacked } from './components/UmapPane';
import { useUmapColors } from './components/umapColors';
import type { UmapColorOption } from './components/UmapPane';
import { opaque } from './utils/opaque';
import { useUmapWorker } from './components/umapWorker';
import {
  getSharedStateFromUrl,
  hasShareParam,
  encodeShareState,
  getSavedViews,
  addSavedView,
  deleteSavedView,
  deleteSavedViews,
  parseLayersSlice,
  parseSessionSlice,
  parseTranscriptsSlice,
  parseUmapSlice,
  SHARE_PARAM,
  type ShareSlice,
  type SavedView,
} from './utils/shareState';
import {
  type ChannelRef,
  type Preset,
  PRESETS_KEY,
  applyPresetToSlices,
  deletePreset,
  deletePresets,
  getPresets,
  parsePresetSlice,
  presetFromSlices,
  savePreset,
} from './utils/presets';
import { compactRing } from './utils/compactRing';
import PresetsMenu from './ui/PresetsMenu';
import { resolveShareBase } from './utils/shareBase';
import { resolveBucketUrl } from './utils/bucketUrl';
import { parseTissueManifest } from './utils/tissueManifest';
import { removeDeckTooltip } from './utils/tooltips';
import { usePerDatasetState } from './utils/usePerDatasetState';
import { EASE_OUT, EASE_SPRING, enter, popIn, riseIn, zoomIn } from './ui/motion';

const DARK_MODE_QUERY = '(prefers-color-scheme: dark)';

const SHARE_BASE = resolveShareBase();

const INITIAL_DATA_VISIBILITY: Record<string, boolean> = {
  tissue: true,
  cells: true,
  transcripts: true,
};

// Stands in while the format is unknown; nothing loads then (no uuid is passed).
const ALLEN_DATA_SOURCE: DataSource = { type: 'allenSpatialData' };

// The sidebar panels a preset's reload may reopen.
const SIDEBAR_SECTIONS: ActiveSelectionType[] = [
  'dataset-info',
  'tissue',
  'cells',
  'transcripts',
  'lasso',
  'gradient',
  'presets',
  'umap',
];

const PRESSABLE = {
  transition: `background-color 150ms, color 150ms, border-color 150ms, transform 180ms ${EASE_SPRING}`,
  '&:active': { transform: 'scale(0.9)' },
};

const getSystemTheme = (): 'light' | 'dark' =>
  window.matchMedia?.(DARK_MODE_QUERY).matches ? 'dark' : 'light';

// main app component — owns app state and composes the image, cells, and
// transcripts layer hooks; the DeckGL canvas itself lives in <DeckLayers />.
const App: React.FC = () => {
  const deckRef = useRef<{ deck: typeof Deck }>(null);

  // --- Shared-view restore: parse ?share once (non-reactive). Both reads are
  // defensive (never throw), so a malformed link can't crash startup. See utils/shareState.ts. ---
  const hadShareParam = useRef(hasShareParam());
  const sharedStateRef = useRef(getSharedStateFromUrl());

  // Initialize directly from the shared uuid so the landing page is skipped with
  // no flash. The per-layer restore effects read sharedStateRef (not the URL).
  const [selectedDatasetUUID, setSelectedDatasetUUID] = useState<string | null>(
    sharedStateRef.current?.uuid ?? null,
  );

  // ?share was present but failed to decode → surface a distinct error (vs. the
  // silent no-param landing).
  const [shareDecodeFailedOpen, setShareDecodeFailedOpen] = useState(
    hadShareParam.current && sharedStateRef.current === null,
  );

  // A slice's restored value, but only while the shared uuid is the one being
  // viewed — so nothing bleeds into a different tissue after a switch.
  const sliceValue = (key: string): unknown =>
    sharedStateRef.current && sharedStateRef.current.uuid === selectedDatasetUUID
      ? sharedStateRef.current.slices[key]
      : undefined;

  const [mode, setMode] = useState<'light' | 'dark'>(getSystemTheme());

  useEffect(() => {
    const listener = (e: MediaQueryListEvent) => {
      setMode(e.matches ? 'dark' : 'light');
    };
    const media = window.matchMedia(DARK_MODE_QUERY);
    media.addEventListener('change', listener);
    return () => {
      media.removeEventListener('change', listener);
    };
  }, []);

  // Strip the ?share param from the address bar once, after sharedStateRef is
  // captured. Restore reads the ref (not the URL), so a later reload (or copying
  // from the address bar) starts fresh instead of re-applying the original shared
  // view — and a malformed link is cleaned back to the base URL. Removes only the
  // share param (any other query/hash is preserved) and never throws.
  // (STANDARD — see utils/shareState.ts)
  useEffect(() => {
    if (!hadShareParam.current) return;
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete(SHARE_PARAM);
      window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    } catch (err) {
      console.warn('Failed to strip the share param from the URL', err);
    }
  }, []);

  const theme = useMemo(
    () =>
      createTheme({
        palette: {
          mode,
          // In dark mode MUI's default primary is a light blue (#90caf9); use a
          // deeper blue instead so buttons, selected chips and active states read
          // better against the dark surfaces. Light mode keeps the default blue.
          ...(mode === 'dark' ? { primary: { main: '#1976d2', contrastText: '#fff' } } : {}),
        },
        shape: { borderRadius: 8 },
        typography: {
          fontFamily: '"AllenInstitutePlusText", "Roboto", "Helvetica", "Arial", sans-serif',
          // Buttons read as UI labels, not shouted headings.
          button: { textTransform: 'none', fontWeight: 600 },
        },
        components: {
          // One tooltip delay app-wide. enterNextDelay too, or moving between neighbouring
          // icons would show the next tooltip at once (MUI's default).
          MuiTooltip: {
            defaultProps: { arrow: true, enterDelay: 500, enterNextDelay: 500 },
          },
          // Slightly calmer default elevation for the many paper surfaces (panels,
          // menus, cards) — consistent instead of ad-hoc boxShadow values.
          MuiButton: {
            defaultProps: { disableElevation: true },
            styleOverrides: { root: PRESSABLE },
          },
          // Game-feel micro-interactions: everything clickable squishes when
          // pressed and springs back; icons perk up on hover. Transform-only, so
          // these never trigger layout.
          MuiIconButton: {
            styleOverrides: {
              root: {
                ...PRESSABLE,
                '& svg': { transition: `transform 220ms ${EASE_SPRING}` },
                '&:hover svg': { transform: 'scale(1.12)' },
              },
            },
          },
          MuiToggleButton: { styleOverrides: { root: PRESSABLE } },
          MuiChip: {
            styleOverrides: {
              root: {
                transition: `background-color 150ms, border-color 150ms, box-shadow 150ms, transform 200ms ${EASE_SPRING}`,
              },
              clickable: {
                '&:hover': { transform: 'translateY(-1px)' },
                '&:active': { transform: 'scale(0.94)' },
              },
            },
          },
          // The thumb slides via transform; a spring makes it land with a bounce.
          MuiSwitch: {
            styleOverrides: {
              switchBase: {
                transitionDuration: '280ms',
                transitionTimingFunction: EASE_SPRING,
              },
            },
          },
          MuiCheckbox: {
            styleOverrides: {
              root: { ...PRESSABLE, '&.Mui-checked svg': enter(popIn, { duration: 260 }) },
            },
          },
          MuiRadio: {
            styleOverrides: {
              root: { ...PRESSABLE, '&.Mui-checked svg': enter(popIn, { duration: 260 }) },
            },
          },
          MuiBadge: {
            styleOverrides: {
              badge: { transitionDuration: '260ms', transitionTimingFunction: EASE_SPRING },
            },
          },
          MuiAlert: { styleOverrides: { root: enter(riseIn, { duration: 380 }) } },
          MuiDialog: { styleOverrides: { paper: enter(popIn, { duration: 340 }) } },
          MuiCard: {
            styleOverrides: {
              root: { transition: `transform 240ms ${EASE_SPRING}, box-shadow 240ms ${EASE_OUT}` },
            },
          },
        },
      }),
    [mode],
  );

  const [sidebarVisible] = useState(true);
  // Clean view: hides all UI chrome (header, sidebar, minimap); the scale bar
  // stays and a floating button restores the UI.
  const [uiHidden, setUiHidden] = useState(false);
  // What a preset's reload carried over from the session it replaced: the open
  // sidebar panel and the lasso selection (see SessionShareValue).
  const restoredSession = useMemo(
    () => parseSessionSlice(sliceValue('session')),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selectedDatasetUUID],
  );
  const [activeSection, setActiveSection] = useState<ActiveSelectionType>(() => {
    const s = restoredSession?.section;
    return SIDEBAR_SECTIONS.includes(s as ActiveSelectionType) ? (s as ActiveSelectionType) : null;
  });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [umapSide, setUmapSide] = useState<'left' | 'right' | null>(null);
  // null = follow the size-by-point-count default until the slider is moved.
  const [umapPointSizeOverride, setUmapPointSize] = useState<number | null>(null);

  // The base URL data is fetched from. Defaults to this deployment's own origin
  // (ROOT_URL); overridden by the "connect a data source" prompt on the landing
  // page when the user points the app at a cloud bucket instead. Every
  // ROOT_URL-shaped fetch across the app reads THIS value rather than the
  // constant, so switching it re-points everything at once.
  //
  // Initialized from a rootUrl embedded in the ?share link (see getShareBlob), so
  // a shared/saved bucket view is self-contained. Never persisted to browser
  // storage: a remembered bucket silently overrides this deployment's own data.
  const [rootUrl, setRootUrl] = useState(() => sharedStateRef.current?.rootUrl || ROOT_URL);

  // The whole tissue-set manifest, fetched ONCE here and passed down. Two things
  // derive from it — the landing page's tissue cards and the saved-view scope — and
  // they have to agree, so they read the same object rather than fetching their own
  // copies (two fetches can disagree across a mid-session redeploy or a single 5xx).
  const [tissueManifest, setTissueManifest] = useState<TissueSet | null>(null);
  // The deployment's own manifest decides whether users may connect a cloud bucket. A connected
  // bucket's manifest never changes it, so a bucket can't hide the way back to this deployment.
  const [allowCloudConnect, setAllowCloudConnect] = useState(true);
  const [manifestStatus, setManifestStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  // Set only when a USER-provided bucket URL fails to resolve or load, so the
  // landing page's prompt can show it next to the field the user just submitted
  // — the initial "no local manifest" case (rootUrl still at its default) has
  // its own, unrelated message and doesn't touch this.
  const [bucketUrlError, setBucketUrlError] = useState<string | null>(null);
  // Set when the manifest fetch on THIS deployment's own default rootUrl fails
  // for a reason other than "no data configured yet" (404 / SPA-fallback HTML)
  // — e.g. a 403 from a misconfigured bucket, or a 5xx. Distinguishes "there
  // was never any data here" from "this deployment is broken right now", so
  // the landing page's prompt doesn't tell a correctly-configured site's user
  // to go paste a bucket link.
  const [manifestFetchError, setManifestFetchError] = useState<string | null>(null);
  // Bumped on every submit so retrying the SAME url after a failure (e.g. a
  // transient 503) still re-runs the fetch below — setRootUrl alone is a no-op
  // when the resolved URL hasn't changed, since React bails out of re-rendering
  // (and re-running the effect) for a value-equal state update.
  const [manifestRetryToken, setManifestRetryToken] = useState(0);

  // Bumped by the header's "connect a data source" icon to force the landing
  // page's connect prompt open even when a manifest is already loaded (to
  // switch buckets). An edge-triggered counter rather than a boolean so
  // MultiTissueLandingPage's own dismiss (closing it back to the tissue grid)
  // isn't immediately re-opened by the same still-true value.
  const [bucketPromptRequestToken, setBucketPromptRequestToken] = useState(0);
  const handleConnectDataSource = useCallback(() => {
    setSelectedDatasetUUID(null);
    setBucketPromptRequestToken((t) => t + 1);
  }, []);

  // Selecting a tissue consumes any pending connect-prompt request — without
  // this, MultiTissueLandingPage unmounts (a tissue is now open) and its
  // mount-time effect would re-open the prompt on every LATER return to the
  // landing page for the rest of the session, since the token would still be
  // the same nonzero value it saw once before.
  const handleSelectTissue = useCallback((uuid: string) => {
    setBucketPromptRequestToken(0);
    setSelectedDatasetUUID(uuid);
  }, []);

  const handleBucketUrlSubmit = useCallback((url: string) => {
    let resolved: string;
    try {
      resolved = resolveBucketUrl(url);
    } catch (err) {
      setBucketUrlError(err instanceof Error ? err.message : 'Enter a valid bucket URL.');
      return;
    }
    setBucketUrlError(null);
    setRootUrl(resolved);
    setManifestRetryToken((t) => t + 1);
  }, []);

  const handleUseLocalData = useCallback(() => {
    setBucketUrlError(null);
    setManifestFetchError(null);
    setRootUrl(ROOT_URL);
    setManifestRetryToken((t) => t + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setManifestStatus('loading');
    fetch(`${rootUrl}/tissue-set-manifest.json`)
      .then((res) => {
        if (!res.ok) {
          // A true 404 (no local DATA_DIR, no bucket connected yet) is the
          // expected "no data configured" state, not an error worth a console
          // warning. Anything else (403, 5xx, ...) is a genuine server-side
          // problem, not "there was never any data here" — surface it for
          // debugging rather than silently folding it into "not found".
          if (res.status !== 404) {
            console.warn(`tissue-set-manifest.json returned ${res.status} ${res.statusText}`);
          }
          return { data: null, notFound: res.status === 404 };
        }
        // A dev/prod server's SPA fallback serves index.html (200, text/html)
        // for any unmatched path instead of a real 404 — same "not found" case.
        if ((res.headers.get('content-type') ?? '').includes('html')) {
          return { data: null, notFound: true };
        }
        // Otherwise trust the body over the header: buckets often serve JSON
        // as application/octet-stream or text/plain when uploaded without
        // MIME metadata (rclone/boto/console uploads to GCS/S3), so a
        // content-type check here would reject perfectly valid manifests.
        return res.text().then((text) => {
          try {
            return { data: JSON.parse(text), notFound: false };
          } catch (err) {
            console.warn('tissue-set-manifest.json response is not valid JSON', err);
            return { data: null, notFound: false };
          }
        });
      })
      .then(({ data, notFound }) => {
        if (cancelled) return;
        if (data && typeof data === 'object' && !Array.isArray(data)) {
          const parsed = parseTissueManifest(data);
          setTissueManifest(parsed.tissues);
          if (rootUrl === ROOT_URL) setAllowCloudConnect(parsed.allowCloudConnect);
          setManifestStatus('ready');
          setBucketUrlError(null);
          setManifestFetchError(null);
        } else {
          setManifestStatus('failed');
          if (rootUrl !== ROOT_URL) {
            setBucketUrlError(
              notFound
                ? 'No tissue-set-manifest.json found at that link.'
                : 'That link responded, but its tissue-set-manifest.json could not be read.',
            );
          } else if (!notFound) {
            setManifestFetchError(
              "Couldn't load the tissue list from this deployment. Try reloading the page.",
            );
          }
        }
      })
      .catch((err) => {
        // A genuine network/CORS failure, distinct from the "not found" case
        // above — still worth surfacing for debugging.
        console.warn('Failed to load tissue-set-manifest.json', err);
        if (cancelled) return;
        setManifestStatus('failed');
        if (rootUrl !== ROOT_URL) {
          setBucketUrlError(
            'Could not reach that link. Check the URL and that the bucket allows cross-origin requests (CORS).',
          );
        } else {
          setManifestFetchError("Couldn't reach this deployment's server. Try reloading the page.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [rootUrl, manifestRetryToken]);

  // Current tissue's manifest entry (majorLabel + filterableMetadata), used to
  // name downloaded images.
  const tissueManifestEntry = useMemo(
    () =>
      selectedDatasetUUID && tissueManifest ? (tissueManifest[selectedDatasetUUID] ?? null) : null,
    [tissueManifest, selectedDatasetUUID],
  );

  // Which loader module reads the selected tissue, from its manifest entry.
  // Unknown (null) while the manifest is still loading — a ?share link selects
  // a tissue before then — so no layer starts reading in the wrong format; a
  // manifest that failed to load falls back to the allen format, as before.
  const dataSource = useMemo<DataSource | null>(() => {
    if (manifestStatus === 'loading') return null;
    return {
      type: resolveDataSourceType(tissueManifestEntry),
      elements: tissueManifestEntry?.spatialDataElements,
    };
  }, [manifestStatus, tissueManifestEntry]);
  const isSpatialData = dataSource?.type === 'spatialData';
  // The uuid the layer hooks load: held back until the format is known.
  const loadingUUID = dataSource ? selectedDatasetUUID : null;
  const umapAvailability = useUmapAvailable(loadingUUID, rootUrl, dataSource);
  const umapAvailable = umapAvailability === 'yes';
  const umapOpen = !!umapSide && umapAvailable;
  const umapStacked = useUmapStacked();
  const umapWorker = useUmapWorker(umapOpen);
  const umap = useUmapCoordinates(loadingUUID, rootUrl, dataSource, umapWorker, umapOpen);
  // Switching to a tissue without an embedding drops the pane; while the check for
  // the new tissue is pending the pane stays.
  useEffect(() => {
    if (umapAvailability === 'no') setUmapSide(null);
  }, [umapAvailability]);
  const layerDataSource = dataSource ?? ALLEN_DATA_SOURCE;

  const allenDatasetInfo = useDatssetInfo(isSpatialData ? null : loadingUUID, rootUrl);
  const spatialDataDatasetInfo = useSpatialDataDatasetInfo(
    isSpatialData ? loadingUUID : null,
    rootUrl,
    dataSource?.elements,
  );
  const {
    datasetInfo,
    datasetTranscriptsInfo,
    datasetGenePanelInfo,
    cellsAvailable,
    transcriptsAvailable,
  } = isSpatialData ? spatialDataDatasetInfo : allenDatasetInfo;

  // Every dataset UUID this deployment serves — the scope that bounds what saving is
  // allowed to evict (see the SCOPING note in utils/shareState.ts). null means "not
  // known yet / unreadable", which disables saving rather than guessing a scope.
  const manifestUUIDs = useMemo(
    () => (tissueManifest ? Object.keys(tissueManifest) : null),
    [tissueManifest],
  );

  // Platform NAME for the selected tissue, from the manifest's filterableMetadata
  // (e.g. "Xenium" — the chemistry version is stripped, so "Xenium 1.0" → "Xenium";
  // the full version still shows under Gene Panel Info → Chemistry). A list value
  // (rare) is joined. Used in the header title and the Data info tab.
  const platform = useMemo(() => {
    const p = tissueManifestEntry?.filterableMetadata?.platform;
    const value = Array.isArray(p) ? p.join(', ') : p;
    if (!value || value === 'Unknown') return undefined;
    return value.replace(/\s+v?\d.*$/i, '').trim() || value;
  }, [tissueManifestEntry]);

  // Label/value rows for the selected tissue, from the manifest. Shown in the Data info
  // tab between Platform and Gene Panel Info. Without a `sampleInfo` the tissue's heading
  // and its filterableMetadata stand in (platform is left out: it has its own section).
  const sampleInfo = useMemo(() => {
    const entry = tissueManifestEntry;
    if (!entry) return undefined;
    if (Array.isArray(entry.sampleInfo) && entry.sampleInfo.length > 0) return entry.sampleInfo;
    const rows: { label: string; value: string }[] = [];
    const heading = entry.majorLabel || entry.tissueID;
    if (heading) rows.push({ label: 'Tissue', value: heading });
    for (const [key, val] of Object.entries(entry.filterableMetadata ?? {})) {
      if (key === 'platform') continue;
      const value = Array.isArray(val) ? val.join(', ') : val;
      if (!value) continue;
      const label = key.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
      rows.push({ label, value });
    }
    return rows.length > 0 ? rows : undefined;
  }, [tissueManifestEntry]);

  // Which gene groups the UMAP menu has folded; outlives the menu, which unmounts
  // whenever another layer's menu is opened.
  const [umapGroupOpen, setUmapGroupOpen] = usePerDatasetState<Record<string, boolean>>(
    selectedDatasetUUID,
    {},
  );
  const [dataVisibility, setDataVisibility] = usePerDatasetState<Record<string, boolean>>(
    selectedDatasetUUID,
    INITIAL_DATA_VISIBILITY,
  );
  const [tissueLayerVisible, setTissueLayerVisible] = usePerDatasetState<boolean>(
    selectedDatasetUUID,
    true,
  );
  const [cellsLayerVisible, setCellsLayerVisible] = usePerDatasetState<boolean>(
    selectedDatasetUUID,
    true,
  );

  const handleDataVisibility = useCallback(
    (key: string, checked: boolean) => {
      if (key === 'tissue') {
        setTissueLayerVisible(checked);
      } else if (key === 'cells') {
        setCellsLayerVisible(checked);
      }
      setDataVisibility((prev) => ({ ...prev, [key]: checked }));
    },
    [setDataVisibility, setTissueLayerVisible, setCellsLayerVisible],
  );

  // Tissue image layer (OME-Zarr loading, view state, channels, image layers,
  // minimap) lives in its own hook; tissueLayerVisible (the eye toggle) stays
  // here and is passed in.
  const image = useImageLayer(
    loadingUUID,
    tissueLayerVisible,
    sliceValue('image'),
    tissueManifestEntry?.channels,
    rootUrl,
    layerDataSource,
    tissueManifestEntry?.channelGroups,
  );

  // Message for the alert below, named after the tissue that failed. Captured
  // into its own state (rather than read straight from image.imageLoadError)
  // because reverting to the landing page just below clears selectedDatasetUUID,
  // which resets image.imageLoadError back to null on the very next render —
  // this copy is what the alert still has something to show.
  const [tissueLoadError, setTissueLoadError] = useState<string | null>(null);
  // Mirrors tissueManifestEntry every render WITHOUT being an effect dependency:
  // clearing selectedDatasetUUID below changes tissueManifestEntry's reference
  // (to null) one render before ImageLayer's own effect resets imageLoadError
  // back to null — if tissueManifestEntry were a dependency, that reference
  // change alone would re-run this effect with the label already gone.
  const tissueManifestEntryRef = useRef(tissueManifestEntry);
  tissueManifestEntryRef.current = tissueManifestEntry;
  useEffect(() => {
    if (!image.imageLoadError) return;
    const entry = tissueManifestEntryRef.current;
    const label = entry?.majorLabel || entry?.tissueID || 'This tissue';
    setTissueLoadError(`${label}: ${image.imageLoadError}`);
    // The tissue image is the one thing every dataset must have; failing to
    // load it leaves the viewer with nothing to show, so return to the landing
    // page instead of sitting on the loading screen forever.
    setSelectedDatasetUUID(null);
  }, [image.imageLoadError]);

  const {
    layers: transcriptLayers,
    renderControls: renderTranscriptControls,
    renderSettings: renderTranscriptSettings,
    renderLegend: renderTranscriptLegend,
    selection: transcriptSelection,
    geneGroups,
    transcriptsData,
    viewType: transcriptsViewType,
    isolatedTranscript,
    pairedTranscripts,
    transcriptColors,
    shareSlice: transcriptsShareSlice,
    expressionActive,
    expressionKind,
    expressionGene,
    expressionValues,
    expressionRange,
    exitCountsMode,
    flushViewport: flushTranscripts,
    loadTranscriptsInBox,
  } = useTranscriptsLayer(
    dataVisibility.transcripts,
    loadingUUID,
    sliceValue('transcripts'),
    rootUrl,
    layerDataSource,
    image.viewState?.detail,
  );

  // Cells layer (state, polygon worker, layer construction, sidebar UI) lives in
  // its own hook; cellsLayerVisible (the eye toggle) stays here and is passed in.
  // The transcripts "view as counts" mode drives the expression override below;
  // selecting a cell annotation exits counts mode (most-recent action wins).
  // image.viewState.detail is passed in so the cell polygons can pick their vertex
  // resolution from the zoom level and skip cells outside the view window.
  const cells = useCellsLayer(
    loadingUUID,
    cellsLayerVisible,
    sliceValue('cells'),
    {
      active: expressionActive,
      kind: expressionKind,
      values: expressionValues,
      range: expressionRange,
      gene: expressionGene,
    },
    exitCountsMode,
    image.viewState?.detail,
    rootUrl,
    layerDataSource,
  );
  // What the transcripts menu needs of the cells layer, which its Expression and
  // Scores views color: whether it is shown, and its polygon settings.
  const cellsLink: CellsLink = {
    visible: cellsLayerVisible,
    show: () => handleDataVisibility('cells', true),
    renderSettings: cells.renderSettings,
  };
  // The UMAP's own gene coloring: independent of the tissue's overlay, so picking
  // a gene here never changes the spatial view. null = follow the cell annotation.
  const [umapGene, setUmapGene] = useState<string | null>(null);
  const activeUmapGene =
    umapOpen && umapGene && transcriptSelection.some((s) => s.label === umapGene) ? umapGene : null;
  useEffect(() => setUmapGene(null), [loadingUUID]);
  const umapAllenExpression = useCellExpressionData(
    rootUrl,
    isSpatialData ? null : loadingUUID,
    activeUmapGene,
  );
  const umapSpatialExpression = useSpatialDataCellExpression(
    rootUrl,
    isSpatialData ? loadingUUID : null,
    activeUmapGene,
    dataSource?.elements,
  );
  const {
    expressionValues: umapGeneValues,
    expressionRange: umapGeneRange,
    settled: umapGeneSettled,
  } = isSpatialData ? umapSpatialExpression : umapAllenExpression;
  // Between picking a gene and its column arriving, the previous coloring stays up
  // (no flash of the annotation colors, no "no expression" alert).
  const umapGenePending = !!activeUmapGene && !umapGeneSettled;
  const umapGeneMissing = !!activeUmapGene && umapGeneSettled && !umapGeneRange;
  const umapGeneColoring = useMemo(
    () =>
      activeUmapGene && umapGeneValues && umapGeneRange
        ? { gene: activeUmapGene, values: umapGeneValues, range: umapGeneRange }
        : null,
    [activeUmapGene, umapGeneValues, umapGeneRange],
  );
  const umapPointSize =
    umapPointSizeOverride ??
    defaultUmapPointSize(umap.coordinates ? umap.coordinates.length / 2 : 0);
  useEffect(() => setUmapPointSize(null), [loadingUUID]);

  // Shared/saved views and presets carry the UMAP pane: where it is open, its point
  // size, and the gene it is colored by. Restored once the tissue is loading, after
  // the per-tissue resets above (effects run in order).
  const umapRestoredRef = useRef(false);
  // The restored color-by gene until the transcripts restore shows whether this
  // tissue has it (it can only be one of the shared genes).
  const [pendingUmapGene, setPendingUmapGene] = useState<string | null>(null);
  const [umapDropped, setUmapDropped] = useState<string[]>([]);
  useEffect(() => {
    if (umapRestoredRef.current || !loadingUUID) return;
    const parsed = parseUmapSlice(sliceValue('umap'));
    if (!parsed) return;
    umapRestoredRef.current = true;
    if (parsed.side) setUmapSide(parsed.side);
    if (parsed.pointSize !== undefined) setUmapPointSize(parsed.pointSize);
    if (parsed.gene) {
      setUmapGene(parsed.gene);
      setPendingUmapGene(parsed.gene);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadingUUID]);
  // A restored gene this tissue doesn't have falls back to the annotation instead of
  // lingering as an invisible choice that the next save/share would carry on. If the
  // transcripts restore already reported it, it isn't listed twice.
  useEffect(() => {
    const gene = pendingUmapGene;
    if (!gene) return;
    if (transcriptSelection.some((s) => s.label === gene)) {
      setPendingUmapGene(null); // restored fine
      return;
    }
    const sharedGenes = parseTranscriptsSlice(sliceValue('transcripts'))?.genes ?? [];
    const reportedByTranscripts = transcriptsShareSlice.dropped.includes(gene);
    if (!reportedByTranscripts && sharedGenes.includes(gene)) return; // still restoring
    setPendingUmapGene(null);
    setUmapGene(null);
    if (!reportedByTranscripts) setUmapDropped([gene]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingUmapGene, transcriptSelection, transcriptsShareSlice.dropped]);
  const umapShareSlice: ShareSlice = {
    key: 'umap',
    serialize: () => ({
      side: umapSide,
      ...(umapPointSizeOverride !== null ? { pointSize: umapPointSizeOverride } : {}),
      ...(umapGene ? { gene: umapGene } : {}),
    }),
    dropped: umapDropped,
  };

  const umapStyle = useUmapColors(
    cells,
    umap.coordinates,
    umapWorker,
    umapOpen,
    umapGeneColoring,
    umapGenePending,
  );
  // Boxed so React's dev-mode prop diff doesn't walk the ~1M-point arrays.
  const umapPaneProps = useMemo(
    () => ({
      status: umap.status,
      coordinates: opaque(umap.coordinates),
      colors: opaque(umapStyle.colors),
      getTooltip: umapStyle.getTooltip,
    }),
    [umap.status, umap.coordinates, umapStyle.colors, umapStyle.getTooltip],
  );
  const umapColorOptions = useMemo<UmapColorOption[]>(() => {
    const options: UmapColorOption[] = [];
    const annotation = cells.cellsDataState.cellAnnotationsSelection;
    if (annotation) {
      options.push({
        key: `cells:${annotation.value}`,
        group: 'cells',
        label: annotation.label,
        active: !activeUmapGene,
        onSelect: () => setUmapGene(null),
      });
    }
    for (const { label } of transcriptSelection) {
      options.push({
        key: `gene:${label}`,
        group: 'genes',
        label,
        active: activeUmapGene === label,
        onSelect: () => setUmapGene(label),
        color: transcriptColors[label] as [number, number, number] | undefined,
      });
    }
    return options;
  }, [
    cells.cellsDataState.cellAnnotationsSelection,
    transcriptSelection,
    activeUmapGene,
    transcriptColors,
  ]);

  // Lasso select: the polygon worker (owned by the cells hook) finds the cells
  // in a drawn region; barcodes come from the obs index of whichever format
  // this tissue is in.
  const spatialDataElements = dataSource?.elements;
  const loadBarcodes = useCallback(
    (uuid: string) =>
      isSpatialData
        ? loadSpatialDataCellBarcodes(rootUrl, uuid, spatialDataElements)
        : loadCellBarcodes(rootUrl, uuid),
    [isSpatialData, rootUrl, spatialDataElements],
  );
  const lasso = useLassoTool({
    open: activeSection === 'lasso' && !uiHidden,
    uuid: selectedDatasetUUID,
    cellsReady: cells.cellsReady,
    nCells: cells.nCells,
    selectCells: cells.selectCellsInPolygon,
    drawnCellGroups: cells.drawnCellGroups,
    loadBarcodes,
    tissueLabel:
      tissueManifestEntry?.majorLabel || tissueManifestEntry?.tissueID || selectedDatasetUUID || '',
    cellsDataState: cells.cellsDataState,
    cellAnnotationsColorMap: cells.cellAnnotationsColorMap,
    cellColorOverrides: cells.cellColorOverrides,
    continuousScale: cells.continuousScale,
    transcriptsAvailable,
    transcriptSelection,
    transcriptsData,
    transcriptColors,
    loadTranscriptsInBox,
    restoreSelection: restoredSession?.lasso ?? null,
  });

  // Expression gradients: one gene's per-cell expression along a drawn path, charted on the
  // tissue. The polygon worker finds the cells in the band around the path.
  const gradient = useExpressionGradient({
    open: activeSection === 'gradient' && !uiHidden,
    uuid: selectedDatasetUUID,
    expressionUuid: loadingUUID,
    rootUrl,
    isSpatialData,
    elements: spatialDataElements,
    cellsReady: cells.cellsReady,
    nCells: cells.nCells,
    selectCellsAlongPath: cells.selectCellsAlongPath,
    drawnCellGroups: cells.drawnCellGroups,
    transcriptsAvailable,
    cellsDataState: cells.cellsDataState,
    cellAnnotationsColorMap: cells.cellAnnotationsColorMap,
    cellColorOverrides: cells.cellColorOverrides,
    onOpenCells: () => setActiveSection('cells'),
    onOpenSettings: () => setSettingsOpen(true),
    umPerUnit: image.omeTiffConfig?.physical_size_x || 0.2125,
    zoom: image.viewState?.detail?.zoom ?? 0,
    transcriptSelection,
    transcriptColors,
    geneGroups,
    onOpenTranscripts: () => setActiveSection('transcripts'),
    tissueLabel:
      tissueManifestEntry?.majorLabel || tissueManifestEntry?.tissueID || selectedDatasetUUID || '',
  });
  const overlayLayers = useMemo(
    () => [...lasso.layers, ...gradient.layers],
    [lasso.layers, gradient.layers],
  );

  const umapPaneWithLasso = useMemo(
    () => ({
      ...umapPaneProps,
      highlightIndices: opaque(lasso.selectedIndices),
      colorLabel: umapColorOptions.find((o) => o.active)?.label,
      expressionRange: umapGeneColoring && !umapGenePending ? umapGeneColoring.range : null,
      loadingText: umapGenePending
        ? `loading ${activeUmapGene} expression…`
        : umapStyle.pending
          ? 'coloring UMAP…'
          : null,
    }),
    [
      umapPaneProps,
      lasso.selectedIndices,
      umapColorOptions,
      umapGeneColoring,
      umapGenePending,
      activeUmapGene,
      umapStyle.pending,
    ],
  );

  // Whole-layer visibility (the sidebar eye toggles) lives here in App, not in a
  // layer hook, so it gets its own slice. serialize captures the current toggles;
  // restore is the effect below.
  const layersShareSlice: ShareSlice = {
    key: 'layers',
    serialize: () => ({
      tissue: dataVisibility.tissue,
      cells: dataVisibility.cells,
      transcripts: dataVisibility.transcripts,
    }),
    dropped: [],
  };

  // --- Share-link composer: collect each layer's self-contained slice. Adding a
  // new shareable slice = return a shareSlice from its hook + add it here. ---
  const shareSlices: ShareSlice[] = [
    image.shareSlice,
    cells.shareSlice,
    transcriptsShareSlice,
    layersShareSlice,
    umapShareSlice,
  ];
  // The shared/preset view is reported on only while its tissue is first open. The
  // layers keep their dropped names after you leave, so without this, going back to
  // the gallery changed the count (the preset's missing channels drop out) and
  // re-opened the warning there, and reopening the tissue would warn again.
  const [leftSharedTissue, setLeftSharedTissue] = useState(false);
  useEffect(() => {
    const shared = sharedStateRef.current;
    if (shared && selectedDatasetUUID !== shared.uuid) setLeftSharedTissue(true);
  }, [selectedDatasetUUID]);
  const shareLive =
    !leftSharedTissue &&
    !!selectedDatasetUUID &&
    sharedStateRef.current?.uuid === selectedDatasetUUID;

  // Set when this load is a preset being applied (see onApplyPreset): its name,
  // and the markers it uses that this tissue doesn't have.
  const appliedPreset = shareLive ? parsePresetSlice(sliceValue('preset')) : null;
  const droppedShareNames = shareLive
    ? [...(appliedPreset?.missingChannels ?? []), ...shareSlices.flatMap((s) => s.dropped)]
    : [];

  // Restore the whole-layer visibility toggles from a shared/saved view, once.
  // handleDataVisibility keeps dataVisibility + the per-layer booleans in sync.
  const layersRestoredRef = useRef(false);
  useEffect(() => {
    if (layersRestoredRef.current || !selectedDatasetUUID) return;
    const parsed = parseLayersSlice(sliceValue('layers'));
    if (!parsed) return;
    layersRestoredRef.current = true;
    if (parsed.tissue !== undefined) handleDataVisibility('tissue', parsed.tissue);
    if (parsed.cells !== undefined) handleDataVisibility('cells', parsed.cells);
    if (parsed.transcripts !== undefined) handleDataVisibility('transcripts', parsed.transcripts);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDatasetUUID, handleDataVisibility]);

  // Encode the current view into a share blob (the base64url payload). Shared by
  // the share-link button and the save-view button. Null when no tissue is loaded.
  // Every layer's current slice, as a share blob or a preset is built from.
  const currentSlices = (): Record<string, unknown> => {
    const slices: Record<string, unknown> = {};
    for (const s of shareSlices) {
      const value = s.serialize();
      if (value !== undefined) slices[s.key] = value;
    }
    return slices;
  };

  const getShareBlob = (): string | null => {
    if (!selectedDatasetUUID) return null;
    return encodeShareState({
      v: 1,
      uuid: selectedDatasetUUID,
      slices: currentSlices(),
      // Only when it's a connected bucket, not this deployment's own default
      // origin — see the rootUrl field comment in utils/shareState.ts.
      ...(rootUrl !== ROOT_URL ? { rootUrl } : {}),
    });
  };

  // Gene scores are computed on demand and too large for a link, so a share link,
  // saved view or preset made in the Scores view keeps only the genes and weights.
  // Said when saving, so nobody expects the colored cells to come back, and when
  // one is opened, with what to click.
  const [scoresNotice, setScoresNotice] = useState<'saved' | 'opened' | null>(() =>
    parseTranscriptsSlice(sliceValue('transcripts'))?.viewType === 'scores' ? 'opened' : null,
  );
  const noteIfScoresView = () => {
    if (transcriptsViewType === 'scores') setScoresNotice('saved');
  };

  const getShareUrl = (): string => {
    const blob = getShareBlob();
    if (!blob) return window.location.href;
    noteIfScoresView();
    return `${SHARE_BASE}?${SHARE_PARAM}=${blob}`;
  };

  // Soft warning when a restored blob referenced genes/categories no longer in
  // this dataset (partial restore).
  const [shareDroppedOpen, setShareDroppedOpen] = useState(false);
  useEffect(() => {
    if (droppedShareNames.length > 0) setShareDroppedOpen(true);
    else if (!shareLive) setShareDroppedOpen(false); // left the tissue: don't carry it over
  }, [droppedShareNames.length, shareLive]);

  // --- Saved views ---
  // Save captures the current view (share blob + a thumbnail) into localStorage;
  // saved views are browsed / loaded / deleted from the landing page's "Saved
  // states" column. Loading reloads with ?share=<blob> so the existing restore
  // path handles it end-to-end.
  const [savedViews, setSavedViews] = useState<SavedView[]>(getSavedViews);
  const [savedToastOpen, setSavedToastOpen] = useState(false);
  // Why a save didn't happen, shown as an error toast ('' = nothing to report).
  const [saveFailed, setSaveFailed] = useState('');

  // Dismissal for the tissue-load-error alert below — tissueLoadError doesn't
  // clear itself once set, so dismissal is tracked separately and reset per
  // tissue.
  const [dataLoadErrorDismissed, setDataLoadErrorDismissed] = useState(false);
  useEffect(() => {
    // A new selection starts fresh; the guard keeps the failure path (which
    // sets the error then nulls the UUID in this same effect elsewhere) from
    // wiping the message it just set.
    if (selectedDatasetUUID) setTissueLoadError(null);
    setDataLoadErrorDismissed(false);
  }, [selectedDatasetUUID]);

  // Tissues whose large-tile warning was dismissed, so it shows once per tissue
  // per session rather than on every revisit.
  const [largeTilesDismissed, setLargeTilesDismissed] = useState<Set<string>>(new Set());
  const largeTileSize =
    selectedDatasetUUID &&
    image.imageTileSize &&
    image.imageTileSize > LARGE_IMAGE_TILE_PX &&
    !largeTilesDismissed.has(selectedDatasetUUID)
      ? image.imageTileSize
      : null;
  const dismissLargeTiles = () => {
    if (!selectedDatasetUUID) return;
    setLargeTilesDismissed((prev) => new Set(prev).add(selectedDatasetUUID));
  };

  const onSaveView = (name?: string) => {
    const blob = getShareBlob();
    if (!blob) return;
    // No scope, no save: guessing one either over-enforces the cap (evicting views
    // it shouldn't) or under-enforces it (never evicting), and the landing page
    // would report slot counts that don't match what saving actually does.
    if (!manifestUUIDs) {
      setSaveFailed(
        manifestStatus === 'failed'
          ? "Can't save a view — the tissue list couldn't be loaded. Check your connection and reload."
          : 'Still loading the tissue list — try again in a moment.',
      );
      return;
    }
    const thumbnail = captureViewThumbnail(deckRef) ?? '';
    // Scoped to this manifest: hitting the cap evicts the oldest view for THIS
    // tissue set, never one saved against a tissue set we don't serve.
    const { views, persisted } = addSavedView(blob, thumbnail, name, manifestUUIDs);
    setSavedViews(views);
    if (persisted) {
      setSavedToastOpen(true);
      noteIfScoresView();
    } else setSaveFailed("Couldn't save the view — this browser's storage for this site is full.");
  };

  const onLoadSavedView = (blob: string) => {
    window.location.search = `?${SHARE_PARAM}=${blob}`;
  };

  // --- Presets (see utils/presets.ts) ---
  // Named, tissue-independent settings. Applying one rewrites the open tissue's
  // share blob with the preset's settings and reloads with it, like a saved view.
  const [presets, setPresets] = useState<Preset[]>(getPresets);
  // Follow saves and deletes made in other tabs of the app.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === PRESETS_KEY) setPresets(getPresets());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  const [presetAppliedOpen, setPresetAppliedOpen] = useState(!!appliedPreset);
  const presetChannels = (): ChannelRef[] => image.omeTiffConfig?.channels ?? [];

  const onSavePreset = (name: string, includeContrast: boolean): string | undefined => {
    const settings = presetFromSlices(currentSlices(), presetChannels(), includeContrast);
    const { presets: next, error } = savePreset(name, settings);
    setPresets(next);
    if (!error) noteIfScoresView();
    return error;
  };

  const onApplyPreset = (preset: Preset) => {
    if (!selectedDatasetUUID) return;
    const { slices, missingChannels } = applyPresetToSlices(
      currentSlices(),
      preset.settings,
      presetChannels(),
    );
    slices.preset = { name: preset.name, missingChannels };
    // Applying a preset reloads; keep the user's place across it (see SessionShareValue).
    slices.session = {
      ...(activeSection ? { section: activeSection } : {}),
      // Compacted: a long hand-drawn lasso is thousands of floats in the reload URL.
      ...(lasso.ring ? { lasso: { ring: compactRing(lasso.ring), tab: lasso.tab } } : {}),
    };
    const blob = encodeShareState({
      v: 1,
      uuid: selectedDatasetUUID,
      slices,
      ...(rootUrl !== ROOT_URL ? { rootUrl } : {}),
    });
    window.location.search = `?${SHARE_PARAM}=${blob}`;
  };

  const onDeletePreset = (id: string) => setPresets(deletePreset(id));
  const onClearPresets = (ids: string[]) => setPresets(deletePresets(ids));

  const onDeleteSavedView = (id: string) => {
    setSavedViews(deleteSavedView(id));
  };

  // "Clear all" / "remove unreadable" on the landing page: it passes the ids it has
  // in scope. Scope: see the SCOPING note in utils/shareState.ts.
  const onClearSavedViews = (ids: string[]) => {
    setSavedViews(deleteSavedViews(ids));
  };

  // Capture the current DeckGL view (with legends) as a downloadable image.
  // Triggered from the header's image-saver button; no-ops safely if the deck
  // isn't mounted yet.
  const onDownloadImage = (includeLegend: boolean = true) =>
    handleImageDownload(
      deckRef,
      cells.cellsDataState.cellAnnotationsSelection,
      cells.cellsDataState.cellAnnotationsCats,
      cells.cellAnnotationsColorMap,
      transcriptsViewType,
      transcriptsViewType === 'points' && isolatedTranscript
        ? transcriptSelection.filter((s) => s.label === isolatedTranscript)
        : transcriptSelection,
      transcriptColors,
      cells.layerVisibility,
      pairedTranscripts,
      cells.cellColorOverrides,
      cells.celltypeHierarchy,
      tissueManifestEntry,
      cells.cellsDataState.annotationType,
      cells.cellsDataState.continuousRange,
      expressionGene,
      expressionRange,
      image.imageLegend,
      cellsLayerVisible,
      dataVisibility.transcripts !== false,
      includeLegend,
      cells.continuousScale,
      cells.cellsDataState.cellAnnotationsCats.map(
        (_, i) => cells.cellsDataState.cellAnnotationsCodes[i]?.length || 0,
      ),
    );

  // The deck.gl hover tooltip lives on <body>, outside the React tree, so it
  // survives unmounting the canvas — leaving a stale (hidden) node behind on the
  // tissue-select page. Drop it whenever no tissue is selected; hovering a layer
  // recreates it.
  useEffect(() => {
    if (!selectedDatasetUUID) removeDeckTooltip();
  }, [selectedDatasetUUID]);

  return (
    <ThemeProvider theme={theme}>
      <CssBaseline enableColorScheme />
      <Container
        disableGutters
        maxWidth={false}
        sx={{
          padding: 0,
          margin: 0,
          width: '100vw',
          // dvh tracks the *visible* viewport as mobile browser chrome shows/hides,
          // so the canvas isn't cut off behind the address bar (100vh overshoots).
          height: '100dvh',
          backgroundColor: 'black',
        }}
      >
        {!uiHidden && (
          <HeaderBar
            theme={theme}
            mode={mode}
            setMode={setMode}
            isTissueSelected={!!selectedDatasetUUID}
            platform={platform}
            getShareUrl={getShareUrl}
            onSaveView={onSaveView}
            onDownloadImage={onDownloadImage}
            cellsAvailable={cellsAvailable}
            transcriptsAvailable={transcriptsAvailable}
            onHideUI={() => setUiHidden(true)}
            onResetViewport={image.resetViewport}
            onConnectDataSource={allowCloudConnect ? handleConnectDataSource : undefined}
            onReturnToSelection={() => {
              setSelectedDatasetUUID(null);
              setActiveSection(null);
              setUiHidden(false);
            }}
          />
        )}

        <Snackbar
          open={shareDecodeFailedOpen}
          autoHideDuration={6000}
          onClose={() => setShareDecodeFailedOpen(false)}
          anchorOrigin={{ vertical: 'top', horizontal: 'center' }}
        >
          <Alert severity="error" variant="filled" onClose={() => setShareDecodeFailedOpen(false)}>
            There seems to be something wrong with this shared link — showing the default view
            instead.
          </Alert>
        </Snackbar>

        <Snackbar
          open={shareDroppedOpen}
          autoHideDuration={8000}
          onClose={() => setShareDroppedOpen(false)}
          anchorOrigin={{ vertical: 'top', horizontal: 'center' }}
        >
          <Alert severity="warning" variant="filled" onClose={() => setShareDroppedOpen(false)}>
            {appliedPreset
              ? `Applied “${appliedPreset.name}”, but this tissue doesn't have: ${droppedShareNames.join(', ')}.`
              : `Some shared selections are no longer in this dataset${droppedShareNames.length ? `: ${droppedShareNames.join(', ')}` : ''}.`}
          </Alert>
        </Snackbar>

        {/* A preset applied with everything it uses present here. */}
        <Snackbar
          open={presetAppliedOpen && !!appliedPreset && droppedShareNames.length === 0}
          autoHideDuration={4000}
          onClose={() => setPresetAppliedOpen(false)}
          anchorOrigin={{ vertical: 'top', horizontal: 'center' }}
        >
          <Alert severity="success" variant="filled" onClose={() => setPresetAppliedOpen(false)}>
            {`Applied “${appliedPreset?.name ?? ''}”.`}
          </Alert>
        </Snackbar>

        {/* Saved, shared or opened in the Scores view: what comes back, and what to click. */}
        <Snackbar
          open={scoresNotice !== null}
          autoHideDuration={12000}
          onClose={(_, reason) => reason !== 'clickaway' && setScoresNotice(null)}
          anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
        >
          <Alert severity="info" variant="filled" onClose={() => setScoresNotice(null)}>
            {scoresNotice === 'opened'
              ? "Gene scores aren't saved, but the genes and their weights were restored. Click Calculate gene scores in the "
              : "Gene scores aren't saved. The genes and their weights are, so after opening it, click Calculate gene scores in the "}
            {/* The sidebar's Transcripts icon, so the menu is easy to find; kept on one
                line with its name. */}
            <span style={{ whiteSpace: 'nowrap' }}>
              <Icon
                icon="material-symbols-light:genetics"
                width={16}
                height={16}
                style={{ verticalAlign: 'text-bottom' }}
                aria-hidden
              />{' '}
              Transcripts
            </span>{' '}
            menu to color the cells{scoresNotice === 'opened' ? '.' : ' again.'}
          </Alert>
        </Snackbar>

        {/* Confirmation after the Save button is clicked. */}
        <Snackbar
          open={savedToastOpen}
          autoHideDuration={5000}
          onClose={() => setSavedToastOpen(false)}
          anchorOrigin={{ vertical: 'top', horizontal: 'center' }}
        >
          <Alert severity="success" variant="filled" onClose={() => setSavedToastOpen(false)}>
            View saved! You can view your saved views from the gallery page.
          </Alert>
        </Snackbar>

        {/* A save that didn't happen: unknown scope, or storage full. */}
        <Snackbar
          open={saveFailed !== ''}
          autoHideDuration={8000}
          onClose={() => setSaveFailed('')}
          anchorOrigin={{ vertical: 'top', horizontal: 'center' }}
        >
          <Alert severity="error" variant="filled" onClose={() => setSaveFailed('')}>
            {saveFailed}
          </Alert>
        </Snackbar>

        {/* The tissue image failed to load — the one resource every tissue must
            have. A tissue may legitimately have only an image (no cells or
            transcripts groups), so a cells/transcripts fetch failure alone does
            NOT trigger this; only the image does. No auto-hide: worth a
            deliberate dismissal. */}
        <Snackbar
          open={!dataLoadErrorDismissed && !!tissueLoadError}
          // MUI fires onClose with reason 'clickaway' on any outside click —
          // ignore that so only the Alert's own close button dismisses it.
          onClose={(_event, reason) => {
            if (reason !== 'clickaway') setDataLoadErrorDismissed(true);
          }}
          anchorOrigin={{ vertical: 'top', horizontal: 'center' }}
        >
          <Alert severity="error" variant="filled" onClose={() => setDataLoadErrorDismissed(true)}>
            {tissueLoadError}
          </Alert>
        </Snackbar>

        {/* An image chunked in oversized tiles still renders, but slowly and
            memory-hungrily; say so rather than let it look like an app bug.
            Clickaway is ignored, as above. */}
        <Snackbar
          open={largeTileSize !== null}
          onClose={(_event, reason) => {
            if (reason !== 'clickaway') dismissLargeTiles();
          }}
          anchorOrigin={{ vertical: 'top', horizontal: 'center' }}
        >
          <Alert severity="warning" variant="filled" onClose={dismissLargeTiles}>
            {`This image contains large tiles (${largeTileSize} px). The recommended tile size is ${LARGE_IMAGE_TILE_PX} px or smaller. You can use this image, but zooming and panning may be slow and memory usage may be higher.`}
          </Alert>
        </Snackbar>

        {!selectedDatasetUUID ? (
          <MultiTissueLandingPage
            mode={mode}
            onSelectTissue={handleSelectTissue}
            availableTissues={tissueManifest}
            manifestStatus={manifestStatus}
            savedViews={savedViews}
            onLoadSavedView={onLoadSavedView}
            onDeleteSavedView={onDeleteSavedView}
            onClearSavedViews={onClearSavedViews}
            presets={presets}
            onDeletePreset={onDeletePreset}
            onClearPresets={onClearPresets}
            shareBase={SHARE_BASE}
            rootUrl={rootUrl}
            onBucketUrlSubmit={handleBucketUrlSubmit}
            onUseLocalData={rootUrl !== ROOT_URL ? handleUseLocalData : undefined}
            bucketUrlError={bucketUrlError}
            manifestFetchError={manifestFetchError}
            bucketPromptRequestToken={bucketPromptRequestToken}
          />
        ) : !image.loader || !image.viewState ? (
          // Only the tissue image blocks the page. Cell polygons are the largest
          // download in the app and now stream in behind it (see usePolygonData's
          // `enabled`), reported by the on-canvas indicator below instead.
          <TissueLoadingScreen heightOffset={HEADER_HEIGHT} />
        ) : (
          <Box
            key={selectedDatasetUUID}
            sx={{
              position: 'relative',
              width: '100vw',
              height: `calc(100dvh - ${uiHidden ? 0 : HEADER_HEIGHT}px)`,
              backgroundColor: VIEWER_BACKGROUND[mode],
              ...enter(zoomIn, { duration: 650, easing: EASE_OUT }),
            }}
          >
            {/* Restore-UI button — only shown in the clean/hidden view. */}
            {uiHidden && (
              <Tooltip title="Show interface" arrow>
                <IconButton
                  onClick={() => setUiHidden(false)}
                  aria-label="Show interface"
                  sx={{
                    position: 'absolute',
                    top: 12,
                    right: 12,
                    zIndex: 20,
                    color: 'white',
                    backgroundColor: 'rgba(0, 0, 0, 0.55)',
                    '&:hover': { backgroundColor: 'rgba(0, 0, 0, 0.75)' },
                    ...enter(popIn, { delay: 150 }),
                  }}
                >
                  <Icon
                    icon="material-symbols-light:fullscreen-exit-rounded"
                    height={ICON_HEIGHT}
                  />
                </IconButton>
              </Tooltip>
            )}
            {(image.tilesLoading || cells.cellsGeometryLoading) && (
              // Centered over the tissue canvas, which a UMAP pane narrows.
              <Box
                sx={{
                  position: 'absolute',
                  ...tissueFrame(umapOpen ? umapSide : null, umapStacked),
                  height: 'auto',
                  zIndex: 10,
                  pointerEvents: 'none',
                }}
              >
                <LoadingPills
                  texts={[
                    ...(cells.cellsGeometryLoading ? ['loading cell polygons…'] : []),
                    ...(image.tilesLoading ? ['loading image tiles…'] : []),
                  ]}
                />
              </Box>
            )}
            {!uiHidden && (
              <SideBarMenu
                theme={theme}
                sidebarVisible={sidebarVisible}
                activeSection={activeSection}
                setActiveSection={setActiveSection}
                settingsOpen={settingsOpen}
                setSettingsOpen={setSettingsOpen}
                dataVisibility={dataVisibility}
                handleDataVisibility={handleDataVisibility}
                cellsAvailable={cellsAvailable}
                transcriptsAvailable={transcriptsAvailable}
                transcriptSelectionCount={transcriptSelection.length}
                lassoHasSelection={lasso.selectedCount > 0}
                cellsBadgeContent={cells.cellsDataState.cellAnnotationsSelection ? 1 : 0}
                tissueBadgeContent={image.imageLegend.length}
                renderDatasetInfo={() =>
                  DatasetInfoDisplay({
                    datasetInfo,
                    datasetTranscriptsInfo,
                    datasetGenePanelInfo,
                    cellsAvailable,
                    transcriptsAvailable,
                    platform,
                    sampleInfo,
                  }) as React.ReactNode
                }
                renderTissueControls={image.renderControls}
                renderCellsControls={cells.renderControls}
                renderCellsSettings={cells.renderSettings}
                renderCellsHeatmap={cells.renderHeatmap}
                heatmapOpen={cells.heatmapOpen}
                setHeatmapOpen={cells.setHeatmapOpen}
                renderTranscriptControls={() => renderTranscriptControls(cellsLink)}
                renderTranscriptSettings={() => renderTranscriptSettings(cellsLink)}
                renderLassoSettings={lasso.renderSettings}
                renderLassoControls={lasso.renderControls}
                gradientHasLine={gradient.hasLine}
                renderGradientControls={gradient.renderControls}
                renderGradientSettings={gradient.renderSettings}
                renderPresetsControls={() => (
                  <PresetsMenu
                    presets={presets}
                    onSave={onSavePreset}
                    onApply={onApplyPreset}
                    onDelete={onDeletePreset}
                    onClear={onClearPresets}
                  />
                )}
                presetCount={presets.length}
                umapAvailable={umapAvailable}
                umapSide={umapSide}
                setUmapSide={setUmapSide}
                umapPointSize={umapPointSize}
                setUmapPointSize={setUmapPointSize}
                umapColorOptions={umapColorOptions}
                umapGeneMissing={umapGeneMissing}
                umapGeneGroups={geneGroups}
                umapGroupOpen={umapGroupOpen}
                setUmapGroupOpen={setUmapGroupOpen}
              />
            )}
            <DeckLayers
              deckRef={deckRef}
              image={image}
              cellsLayers={cells.layers}
              transcriptLayers={transcriptLayers}
              onInteractionEnd={flushTranscripts}
              overlayLayers={overlayLayers}
              showMinimap={!uiHidden}
              legend={dataVisibility.transcripts ? renderTranscriptLegend() : null}
              umapSide={umapSide}
              umap={umapPaneWithLasso}
              umapPointSize={umapPointSize}
            />
            <LassoOverlay
              active={lasso.drawing}
              deckRef={deckRef}
              onComplete={lasso.complete}
              color={lasso.color}
              clearFill={lasso.clearFill}
              dashed={lasso.dashed}
              umapSide={umapSide}
            />
            <LineOverlay
              active={gradient.drawing}
              deckRef={deckRef}
              onComplete={gradient.complete}
              maxPoints={gradient.maxPoints}
              color={gradient.color}
              bandWidthPx={gradient.bandWidthPx}
              umapSide={umapSide}
            />
          </Box>
        )}
      </Container>
    </ThemeProvider>
  );
};

export default App;
