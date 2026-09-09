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
import type { ActiveSelectionType } from './config/types';
import { useDatssetInfo } from './components/dataLoaders';
import { useTranscriptsLayer } from './components/TranscriptsLayer';
import { useCellsLayer } from './components/CellsLayer';
import { useImageLayer } from './components/ImageLayer';
import { ROOT_URL, HEADER_HEIGHT, TRANSCRIPT_COLORS, ICON_HEIGHT } from './config/constants';
import HeaderBar from './ui/Header';
import TissueLoadingScreen from './ui/TissueLoadingScreen';
import CustomLoadingCircle from './ui/Loading';
import SideBarMenu from './ui/SideBarMenu';
import DatasetInfoDisplay from './ui/DataInfoMenu';
import MultiTissueLandingPage, { type TissueSet } from './components/MultiTissueLandingPage';
import { handleImageDownload, captureViewThumbnail } from './components/ImageSaver';
import DeckLayers from './components/DeckLayers';
import {
  ChatDrawer,
  buildChatContextSnapshot,
  loadAssistantMetadata,
  loadAssistantRuntimeConfig,
  type ChatDrawerProps,
} from './chat';
import {
  useGalleryViewerAdapter,
  useLayerVisibilityViewerAdapter,
  useViewerAdapter,
} from './viewer';
import {
  getSharedStateFromUrl,
  hasShareParam,
  encodeShareState,
  getSavedViews,
  addSavedView,
  deleteSavedView,
  deleteSavedViews,
  parseLayersSlice,
  SHARE_PARAM,
  type ShareSlice,
  type SavedView,
} from './utils/shareState';
import { resolveShareBase } from './utils/shareBase';

const DARK_MODE_QUERY = '(prefers-color-scheme: dark)';

const SHARE_BASE = resolveShareBase();

const INITIAL_DATA_VISIBILITY: Record<string, boolean> = {
  tissue: true,
  cells: true,
  transcripts: true,
};

const getSystemTheme = (): 'light' | 'dark' =>
  window.matchMedia?.(DARK_MODE_QUERY).matches ? 'dark' : 'light';

// --- custom hook to persist state automatically by dataset UUID ---
function usePerDatasetState<T>(uuid: string | null, initialValue: T) {
  const [stateMap, setStateMap] = useState<Record<string, T>>({});
  const initRef = useRef(initialValue); // cache initial value to prevent reference loops

  // get current value from map, or fallback to the initial value
  const value = uuid && stateMap[uuid] !== undefined ? stateMap[uuid] : initRef.current;

  const setValue = useCallback(
    (action: T | ((prev: T) => T)) => {
      if (!uuid) return;
      setStateMap((prevMap) => {
        const prevVal = prevMap[uuid] !== undefined ? prevMap[uuid] : initRef.current;
        const nextVal = typeof action === 'function' ? (action as (prev: T) => T)(prevVal) : action;
        return { ...prevMap, [uuid]: nextVal };
      });
    },
    [uuid],
  );

  return [value, setValue] as const;
}

// main app component — owns app state and composes the image, cells, and
// transcripts layer hooks; the DeckGL canvas itself lives in <DeckLayers />.
const App: React.FC = () => {
  const deckRef = useRef<{ deck: typeof Deck }>(null);
  const [chatOpen, setChatOpen] = useState(false);
  const [assistantConfig, setAssistantConfig] = useState({ enabled: false, apiBaseUrl: '' });
  const openChat = useCallback(() => setChatOpen(true), []);
  const closeChat = useCallback(() => setChatOpen(false), []);

  useEffect(() => {
    const controller = new AbortController();
    void loadAssistantRuntimeConfig(controller.signal)
      .then(setAssistantConfig)
      .catch(() => {
        // An aborted mount has no state to update; other failures resolve disabled.
      });
    return () => controller.abort();
  }, []);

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
          // A single consistent tooltip delay app-wide (was repeated inline everywhere).
          MuiTooltip: {
            defaultProps: { arrow: true, enterDelay: 250 },
          },
          // Slightly calmer default elevation for the many paper surfaces (panels,
          // menus, cards) — consistent instead of ad-hoc boxShadow values.
          MuiButton: {
            defaultProps: { disableElevation: true },
          },
        },
      }),
    [mode],
  );

  const [sidebarVisible] = useState(true);
  // Clean view: hides all UI chrome (header, sidebar, minimap); the scale bar
  // stays and a floating button restores the UI.
  const [uiHidden, setUiHidden] = useState(false);
  const [activeSection, setActiveSection] = useState<ActiveSelectionType>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const {
    datasetInfo,
    datasetTranscriptsInfo,
    datasetGenePanelInfo,
    cellsAvailable,
    transcriptsAvailable,
  } = useDatssetInfo(selectedDatasetUUID);

  // The whole tissue-set manifest, fetched ONCE here and passed down. Two things
  // derive from it — the landing page's tissue cards and the saved-view scope — and
  // they have to agree, so they read the same object rather than fetching their own
  // copies (two fetches can disagree across a mid-session redeploy or a single 5xx).
  const [tissueManifest, setTissueManifest] = useState<TissueSet | null>(null);
  const [manifestStatus, setManifestStatus] = useState<'loading' | 'ready' | 'failed'>('loading');

  useEffect(() => {
    let cancelled = false;
    fetch(`${ROOT_URL}/tissue-set-manifest.json`)
      .then((res) => res.json())
      .then((data) => {
        if (cancelled) return;
        if (data && typeof data === 'object' && !Array.isArray(data)) {
          setTissueManifest(data as TissueSet);
          setManifestStatus('ready');
        } else {
          console.warn('tissue-set-manifest.json is not an object', data);
          setManifestStatus('failed');
        }
      })
      .catch((err) => {
        console.warn('Failed to load tissue-set-manifest.json', err);
        if (!cancelled) setManifestStatus('failed');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Current tissue's manifest entry (majorLabel + filterableMetadata), used to
  // name downloaded images.
  const tissueManifestEntry = useMemo(
    () =>
      selectedDatasetUUID && tissueManifest ? (tissueManifest[selectedDatasetUUID] ?? null) : null,
    [tissueManifest, selectedDatasetUUID],
  );

  const gallery = useGalleryViewerAdapter(tissueManifest, manifestStatus, setSelectedDatasetUUID);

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

  // Free-form label/value rows for the selected tissue, from the manifest.
  // Shown in the Data info tab between Platform and Gene Panel Info.
  const sampleInfo = useMemo(
    () =>
      Array.isArray(tissueManifestEntry?.sampleInfo) ? tissueManifestEntry!.sampleInfo : undefined,
    [tissueManifestEntry],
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
  const layersViewerAdapter = useLayerVisibilityViewerAdapter(dataVisibility, handleDataVisibility);

  // Tissue image layer (OME-Zarr loading, view state, channels, image layers,
  // minimap) lives in its own hook; tissueLayerVisible (the eye toggle) stays
  // here and is passed in.
  const image = useImageLayer(
    selectedDatasetUUID,
    tissueLayerVisible,
    sliceValue('image'),
    tissueManifestEntry?.channels,
  );

  const {
    layers: transcriptLayers,
    renderControls: renderTranscriptControls,
    renderSettings: renderTranscriptSettings,
    selection: transcriptSelection,
    viewType: transcriptsViewType,
    countRange: transcriptHeatmapCountRange,
    pairedTranscripts,
    shareSlice: transcriptsShareSlice,
    expressionActive,
    expressionGene,
    expressionValues,
    expressionRange,
    exitCountsMode,
    viewerAdapter: transcriptsViewerAdapter,
  } = useTranscriptsLayer(
    dataVisibility.transcripts,
    selectedDatasetUUID,
    sliceValue('transcripts'),
  );

  // Cells layer (state, polygon worker, layer construction, sidebar UI) lives in
  // its own hook; cellsLayerVisible (the eye toggle) stays here and is passed in.
  // The transcripts "view as counts" mode drives the expression override below;
  // selecting a cell annotation exits counts mode (most-recent action wins).
  // image.viewState.detail is passed in so the cell polygons can pick their vertex
  // resolution from the zoom level and skip cells outside the view window.
  const cells = useCellsLayer(
    selectedDatasetUUID,
    cellsLayerVisible,
    sliceValue('cells'),
    {
      active: expressionActive,
      values: expressionValues,
      range: expressionRange,
      gene: expressionGene,
    },
    transcriptsViewType === 'counts' || transcriptsViewType === 'scores'
      ? exitCountsMode
      : undefined,
    image.viewState?.detail,
  );

  const viewer = useViewerAdapter({
    datasetUuid: selectedDatasetUUID,
    gallery: gallery.adapter,
    layers: layersViewerAdapter,
    image: image.viewerAdapter,
    cells: cells.viewerAdapter,
    transcripts: transcriptsViewerAdapter,
  });

  const [assistantMetadata, setAssistantMetadata] = useState<unknown | null>(null);
  const assistantMetadataRequest = useRef(0);
  useEffect(() => {
    const request = ++assistantMetadataRequest.current;
    setAssistantMetadata(null);
    if (!selectedDatasetUUID) return;
    const controller = new AbortController();
    loadAssistantMetadata(selectedDatasetUUID, controller.signal)
      .then((metadata) => {
        if (assistantMetadataRequest.current === request) setAssistantMetadata(metadata);
      })
      .catch((error) => {
        if (assistantMetadataRequest.current !== request) return;
        if (error instanceof DOMException && error.name === 'AbortError') return;
        console.warn(`Assistant metadata unavailable for ${selectedDatasetUUID}:`, error);
      });
    return () => {
      controller.abort();
      if (assistantMetadataRequest.current === request) assistantMetadataRequest.current += 1;
    };
  }, [selectedDatasetUUID]);

  // Camera movement updates the viewer many times per second. Keep only current
  // references during rendering and build the bounded chat payload on demand.
  const tissueManifestRef = useRef(tissueManifest);
  const assistantMetadataRef = useRef(assistantMetadata);
  tissueManifestRef.current = tissueManifest;
  assistantMetadataRef.current = assistantMetadata;
  const getChatContext = useCallback(
    () =>
      buildChatContextSnapshot(
        viewer.getSnapshot(),
        tissueManifestRef.current,
        assistantMetadataRef.current,
      ),
    [viewer.getSnapshot],
  );
  const applyChatAction: ChatDrawerProps['onApplyAction'] = useCallback(
    (action) => viewer.dispatch(action, { confirmed: true }),
    [viewer.dispatch],
  );
  const undoChatAction: NonNullable<ChatDrawerProps['onUndoAction']> = useCallback(
    (action, receipt) => viewer.undo(receipt?.revision, action.actionId),
    [viewer.undo],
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
  ];
  const droppedShareNames = shareSlices.flatMap((s) => s.dropped);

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
  const getShareBlob = (): string | null => {
    if (!selectedDatasetUUID) return null;
    const slices: Record<string, unknown> = {};
    for (const s of shareSlices) {
      const value = s.serialize();
      if (value !== undefined) slices[s.key] = value;
    }
    return encodeShareState({ v: 1, uuid: selectedDatasetUUID, slices });
  };

  const getShareUrl = (): string => {
    const blob = getShareBlob();
    if (!blob) return window.location.href;
    return `${SHARE_BASE}?${SHARE_PARAM}=${blob}`;
  };

  // Soft warning when a restored blob referenced genes/categories no longer in
  // this dataset (partial restore).
  const [shareDroppedOpen, setShareDroppedOpen] = useState(false);
  useEffect(() => {
    if (droppedShareNames.length > 0) setShareDroppedOpen(true);
  }, [droppedShareNames.length]);

  // --- Saved views ---
  // Save captures the current view (share blob + a thumbnail) into localStorage;
  // saved views are browsed / loaded / deleted from the landing page's "Saved
  // states" column. Loading reloads with ?share=<blob> so the existing restore
  // path handles it end-to-end.
  const [savedViews, setSavedViews] = useState<SavedView[]>(getSavedViews);
  const [savedToastOpen, setSavedToastOpen] = useState(false);
  // Why a save didn't happen, shown as an error toast ('' = nothing to report).
  const [saveFailed, setSaveFailed] = useState('');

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
    if (persisted) setSavedToastOpen(true);
    else setSaveFailed("Couldn't save the view — this browser's storage for this site is full.");
  };

  const onLoadSavedView = (blob: string) => {
    window.location.search = `?${SHARE_PARAM}=${blob}`;
  };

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
      transcriptHeatmapCountRange,
      transcriptSelection,
      TRANSCRIPT_COLORS,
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
    );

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
            onOpenChat={assistantConfig.enabled ? openChat : undefined}
            onHideUI={() => {
              setChatOpen(false);
              setUiHidden(true);
            }}
          />
        )}

        {assistantConfig.enabled && (
          <ChatDrawer
            open={chatOpen && !uiHidden}
            onClose={closeChat}
            getContextSnapshot={getChatContext}
            onApplyAction={applyChatAction}
            onUndoAction={undoChatAction}
            apiBaseUrl={assistantConfig.apiBaseUrl}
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
            {`Some shared selections are no longer in this dataset${droppedShareNames.length ? `: ${droppedShareNames.join(', ')}` : ''}.`}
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
            View saved — You can view your saved views from the tissue select page.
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

        {!selectedDatasetUUID ? (
          <MultiTissueLandingPage
            mode={mode}
            onSelectTissue={setSelectedDatasetUUID}
            availableTissues={tissueManifest}
            manifestStatus={manifestStatus}
            savedViews={savedViews}
            onLoadSavedView={onLoadSavedView}
            onDeleteSavedView={onDeleteSavedView}
            onClearSavedViews={onClearSavedViews}
            shareBase={SHARE_BASE}
            activeFilters={gallery.activeFilters}
            onActiveFiltersChange={gallery.setActiveFilters}
          />
        ) : !image.loader || !image.viewState ? (
          // Only the tissue image blocks the page. Cell polygons are the largest
          // download in the app and now stream in behind it (see usePolygonData's
          // `enabled`), reported by the on-canvas indicator below instead.
          <TissueLoadingScreen heightOffset={HEADER_HEIGHT} />
        ) : (
          <Box
            sx={{
              position: 'relative',
              width: '100vw',
              height: `calc(100dvh - ${uiHidden ? 0 : HEADER_HEIGHT}px)`,
            }}
          >
            {/* Restore-UI button — only shown in the clean/hidden view. */}
            {uiHidden && (
              <Tooltip enterDelay={250} title="Show interface" arrow>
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
                  }}
                >
                  <Icon icon="material-symbols-light:fullscreen-exit" height={ICON_HEIGHT} />
                </IconButton>
              </Tooltip>
            )}
            {(image.tilesLoading || cells.cellsGeometryLoading) && (
              <Box
                sx={{
                  position: 'absolute',
                  top: 12,
                  left: '50%',
                  transform: 'translateX(-50%)',
                  zIndex: 10,
                  px: 1.5,
                  py: 0.75,
                  borderRadius: 1,
                  backgroundColor: 'background.paper',
                  boxShadow: 3,
                  opacity: 0.92,
                  pointerEvents: 'none',
                }}
              >
                {/* Cell geometry is the longer of the two waits, so it wins the
                    label when both are in flight. */}
                <CustomLoadingCircle
                  size={16}
                  text={
                    cells.cellsGeometryLoading ? 'loading cell polygons…' : 'loading image tiles…'
                  }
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
                cellsBadgeContent={cells.cellsDataState.cellAnnotationsSelection ? 1 : 0}
                tissueBadgeContent={image.imageLegend.length}
                onReturnToSelection={() => {
                  setSelectedDatasetUUID(null);
                  setActiveSection(null);
                  setUiHidden(false);
                }}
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
                renderTranscriptControls={renderTranscriptControls}
                renderTranscriptSettings={renderTranscriptSettings}
              />
            )}
            <DeckLayers
              deckRef={deckRef}
              image={image}
              cellsLayers={cells.layers}
              transcriptLayers={transcriptLayers}
              showMinimap={!uiHidden}
            />
          </Box>
        )}
      </Container>
    </ThemeProvider>
  );
};

export default App;
