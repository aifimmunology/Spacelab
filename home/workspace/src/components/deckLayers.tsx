import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { createRoot } from 'react-dom/client';

// ui imports
import {
  Box, Typography, CircularProgress, IconButton, Tooltip, Badge
} from '@mui/material';
import CloseIcon from "@mui/icons-material/Close";
import { Icon } from '@iconify/react';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import CssBaseline from '@mui/material/CssBaseline';


// data layer imports
import type { Deck } from "@deck.gl/core";

// local imports
import type { AppProps, ActiveSelectionType } from '../config/types';
import { useDatssetInfo } from './DataLoaders';
import { useTranscriptsLayer } from './TranscriptsLayer';
import { useCellsLayer } from './CellsLayer';
import { useImageLayer } from './ImageLayer';
import {
  APP_VERSION, ROOT_URL, HEADER_HEIGHT, ICON_HEIGHT, ICON_WIDTH, TRANSCRIPT_COLORS
} from '../config/constants';
import HeaderBar, { PulsingText } from '../ui/Header';
import DatasetInfoDisplay from './Info'
import SizeLegend from './SizeLegend'
import MultiTissueLandingPage from './MultiTissueLandingPage'
import { handleImageDownload } from './ImageSaver'

import DeckGL from '@deck.gl/react';
import {
  DetailView,
  OverviewView
} from '@hms-dbmi/viv';

// --- custom hook to persist state automatically by dataset UUID ---
function usePerDatasetState<T>(uuid: string | null, initialValue: T) {
  const [stateMap, setStateMap] = useState<Record<string, T>>({});
  const initRef = useRef(initialValue); // cache initial value to prevent reference loops

  // get current value from map, or fallback to the initial value
  const value = (uuid && stateMap[uuid] !== undefined) ? stateMap[uuid] : initRef.current;

  const setValue = useCallback((action: T | ((prev: T) => T)) => {
    if (!uuid) return;
    setStateMap(prevMap => {
      const prevVal = prevMap[uuid] !== undefined ? prevMap[uuid] : initRef.current;
      const nextVal = typeof action === 'function' ? (action as Function)(prevVal) : action;
      return { ...prevMap, [uuid]: nextVal };
    });
  }, [uuid]);

  return [value, setValue] as const;
}

// main app component — composes the image, cells, and transcripts layer hooks
const App: React.FC<AppProps> = ({ }) => {

  const renderCountRef = useRef(0);
  useEffect(() => {
    renderCountRef.current += 1;
    console.log(`>>>>> RENDER #${renderCountRef.current}`);
  });

  const deckRef = useRef<{ deck: typeof Deck }>(null);

  const [selectedDatasetUUID, setSelectedDatasetUUID] = useState<string | null>(null);

  const getSystemTheme = () =>
    window.matchMedia &&
      window.matchMedia('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light';

  const [mode, setMode] = useState<'light' | 'dark'>(getSystemTheme());

  useEffect(() => {
    const listener = (e: MediaQueryListEvent) => {
      setMode(e.matches ? 'dark' : 'light');
    };
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', listener);
    return () => {
      media.removeEventListener('change', listener);
    };
  }, []);

  const theme = useMemo(() => createTheme({
    palette: { mode },
    typography: {
      fontFamily: '"AllenInstitutePlusText", "Roboto", "Helvetica", "Arial", sans-serif',
    }
  }), [mode]);

  const [sidebarVisible, setSidebarVisible] = useState(true);
  const [activeSection, setActiveSection] = useState<ActiveSelectionType>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const { datasetInfo, datasetTranscriptsInfo, datasetGenePanelInfo, datasetConfig } = useDatssetInfo(selectedDatasetUUID);

  // Current tissue's manifest entry (tissueID + filterableMetadata), used to
  // name downloaded images.
  const [tissueManifestEntry, setTissueManifestEntry] = useState<{
    tissueID?: string;
    filterableMetadata?: Record<string, string | string[]>;
  } | null>(null);

  useEffect(() => {
    if (!selectedDatasetUUID) {
      setTissueManifestEntry(null);
      return;
    }
    let cancelled = false;
    fetch(`${ROOT_URL}/tissue-set-manifest.json`)
      .then(res => res.json())
      .then(data => { if (!cancelled) setTissueManifestEntry(data?.[selectedDatasetUUID] ?? null); })
      .catch(err => console.warn('Failed to load tissue-set-manifest.json for image filename', err));
    return () => { cancelled = true; };
  }, [selectedDatasetUUID]);

  const [tooltipContent, setTooltipContent] = useState<React.ReactNode>(null);
  const [tooltipPos, setTooltipPos] = useState({ x: 0, y: 0 });

  const initialDataVisibility = {
    tissue: true,
    cells: true,
    transcripts: true,
  };

  const [dataVisibility, setDataVisibility] = usePerDatasetState<Record<string, boolean>>(selectedDatasetUUID, initialDataVisibility);
  const [tissueLayerVisible, setTissueLayerVisible] = usePerDatasetState<boolean>(selectedDatasetUUID, true);
  const [cellsLayerVisible, setCellsLayerVisible] = usePerDatasetState<boolean>(selectedDatasetUUID, true);

  const handleDataVisibility = useCallback((key: string, checked: boolean) => {
    if (key === 'tissue') {
      setTissueLayerVisible(checked);
    } else if (key === 'cells') {
      setCellsLayerVisible(checked);
    }
    setDataVisibility(prev => ({ ...prev, [key]: checked }));
  }, [setDataVisibility, setTissueLayerVisible, setCellsLayerVisible]);

  // Tissue image layer (OME-Zarr loading, view state, channels, image layers,
  // minimap) lives in its own hook; tissueLayerVisible (the eye toggle) stays
  // here and is passed in.
  const image = useImageLayer(selectedDatasetUUID, tissueLayerVisible);

  const [selectedPolygonIndex, setSelectedPolygonIndex] = useState<number | null>(null);

  // Cells layer (state, polygon worker, layer construction, sidebar UI) lives in
  // its own hook; cellsLayerVisible (the eye toggle) stays here and is passed in.
  const cells = useCellsLayer(selectedDatasetUUID, cellsLayerVisible);

  const {
    layers: transcriptLayers,
    renderControls: renderTranscriptControls,
    renderSettings: renderTranscriptSettings,
    isAvailable: transcriptsAvailable,
    selection: transcriptSelection,
    colorMap: transcriptColorMap,
    viewType: transcriptsViewType,
    countRange: transcriptHeatmapCountRange,
    isLoading: transcriptsLoading,
    pairedTranscripts: pairedTranscripts
  } = useTranscriptsLayer(dataVisibility.transcripts, selectedDatasetUUID);

  const layers = useMemo(() => {
    const layerArray = [];
    if (cells.layers) {
      if (Array.isArray(cells.layers)) layerArray.push(...cells.layers);
      else layerArray.push(cells.layers);
    }
    if (transcriptLayers) {
      if (Array.isArray(transcriptLayers)) layerArray.push(...transcriptLayers);
      else layerArray.push(transcriptLayers);
    }
    return layerArray;
  }, [cells.layers, transcriptLayers]);

  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <HeaderBar theme={theme} mode={mode} setMode={setMode} datasetConfig={datasetConfig} isTissueSelected={!!selectedDatasetUUID} />

      {!selectedDatasetUUID ? (
        <MultiTissueLandingPage mode={mode} onSelectTissue={setSelectedDatasetUUID} />
      ) : cells.polygonLoading || !image.loader || !image.viewState ? (
        <Box sx={{
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          alignItems: 'center',
          gap: 2,
          height: `calc(100vh - ${HEADER_HEIGHT}px)`,
          backgroundColor: theme.palette.background.default
        }}>
          <CircularProgress />
          <Typography variant="h6">
            <PulsingText>loading data...</PulsingText>
          </Typography>
        </Box>
      ) : (
        <Box sx={{ position: 'relative', width: '100vw', height: `calc(100vh - ${HEADER_HEIGHT}px)` }}>
          <Box sx={{
            position: 'absolute',
            top: 0,
            left: 0,
            zIndex: 1000,
            width: HEADER_HEIGHT,
            height: 'calc(100vh - 32px)',
            backgroundColor: theme.palette.background.paper,
            borderRight: `1px solid ${theme.palette.divider}`,
            boxShadow: 3,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            py: 0,
            gap: 0,
          }}>

            <Tooltip title="Return to tissue selection screen" placement="right" arrow>
              <IconButton
                onClick={() => {
                  setSelectedDatasetUUID(null);
                  setActiveSection(null);
                }}
                sx={{
                  width: HEADER_HEIGHT,
                  height: 48,
                  borderRadius: 0,
                  backgroundColor: "transparent",
                  color: theme.palette.text.primary,
                  '&:hover': {
                    backgroundColor: theme.palette.action.hover,
                    color: theme.palette.text.primary,
                  },
                }}
              >
                <Icon icon="material-symbols-light:keyboard-return-rounded" width={ICON_WIDTH} height={ICON_HEIGHT} />
              </IconButton>
            </Tooltip>

            <Tooltip title="Data info" placement="right" arrow>
              <IconButton
                onClick={() => setActiveSection(activeSection === 'dataset-info' ? null : 'dataset-info')}
                sx={{
                  width: HEADER_HEIGHT,
                  height: 48,
                  borderRadius: 0,
                  backgroundColor: activeSection === 'dataset-info' ? theme.palette.primary.main : 'transparent',
                  color: activeSection === 'dataset-info' ? theme.palette.primary.contrastText : theme.palette.text.primary,
                  '&:hover': {
                    backgroundColor: activeSection === 'dataset-info' ? theme.palette.primary.dark : theme.palette.action.hover,
                  },
                }}
              >
                <Icon icon="material-symbols-light:info-outline" width={ICON_WIDTH} height={ICON_HEIGHT} />
              </IconButton>
            </Tooltip>

            <Box sx={{ width: HEADER_HEIGHT, borderBottom: `1px solid ${theme.palette.divider}` }}> </Box>

            <Tooltip title="Tissue image layer" placement="right" arrow>
              <IconButton
                onClick={() => setActiveSection(activeSection === 'tissue' ? null : 'tissue')}
                sx={{
                  width: HEADER_HEIGHT,
                  height: 48,
                  borderRadius: 0,
                  backgroundColor: activeSection === 'tissue' ? theme.palette.primary.main : 'transparent',
                  color: activeSection === 'tissue' ? theme.palette.primary.contrastText : theme.palette.text.primary,
                  '&:hover': {
                    backgroundColor: activeSection === 'tissue' ? theme.palette.primary.dark : theme.palette.action.hover,
                  },
                }}
              >
                <Icon icon="hugeicons:image-02" width={ICON_WIDTH} height={ICON_HEIGHT} />
              </IconButton>
            </Tooltip>

            <Tooltip title="Cells layer" placement="right" arrow>
              <IconButton
                onClick={() => setActiveSection(activeSection === 'cells' ? null : 'cells')}
                sx={{
                  width: HEADER_HEIGHT,
                  height: 48,
                  borderRadius: 0,
                  backgroundColor: activeSection === 'cells' ? theme.palette.primary.main : 'transparent',
                  color: activeSection === 'cells' ? theme.palette.primary.contrastText : theme.palette.text.primary,
                  '&:hover': {
                    backgroundColor: activeSection === 'cells' ? theme.palette.primary.dark : theme.palette.action.hover,
                  },
                }}
              >
                <Badge badgeContent={cells.cellsDataState.cellAnnotationsSelection ? 1 : 0} color="primary">
                  <Icon icon="material-symbols-light:scatter-plot-outline" width={ICON_WIDTH} height={ICON_HEIGHT} />
                </Badge>
              </IconButton>
            </Tooltip>

            {transcriptsAvailable && (
              <Tooltip title="Transcripts layer" placement="right" arrow>
                <IconButton
                  onClick={() => setActiveSection(activeSection === 'transcripts' ? null : 'transcripts')}
                  sx={{
                    width: HEADER_HEIGHT,
                    height: 48,
                    borderRadius: 0,
                    backgroundColor: activeSection === 'transcripts' ? theme.palette.primary.main : 'transparent',
                    color: activeSection === 'transcripts' ? theme.palette.primary.contrastText : theme.palette.text.primary,
                    '&:hover': {
                      backgroundColor: activeSection === 'transcripts' ? theme.palette.primary.dark : theme.palette.action.hover,
                    },
                  }}
                >
                  <Badge badgeContent={transcriptSelection.length} color="primary">
                    <Icon icon="ph:dna-light" width={ICON_WIDTH} height={ICON_HEIGHT} />
                  </Badge>
                </IconButton>
              </Tooltip>
            )}

            <Box sx={{ flexGrow: 1 }} />

            <Tooltip title="Download current view as image with legends" placement="right" arrow>
              <IconButton
                onClick={() => handleImageDownload(
                  deckRef,
                  cells.cellsDataState.cellAnnotationsSelection, cells.cellsDataState.cellAnnotationsCats, cells.cellAnnotationsColorMap,
                  transcriptsViewType, transcriptHeatmapCountRange, transcriptSelection, TRANSCRIPT_COLORS, cells.layerVisibility, pairedTranscripts,
                  cells.cellColorOverrides, cells.celltypeHierarchy, tissueManifestEntry,
                  cells.cellsDataState.annotationType, cells.cellsDataState.continuousRange)}
                sx={{
                  width: HEADER_HEIGHT,
                  height: 48,
                  borderRadius: 0,
                }}
              >
                <Icon icon="hugeicons:image-download-02" width={ICON_WIDTH} height={ICON_HEIGHT} />
              </IconButton>
            </Tooltip>

            <Typography
              variant="caption"
              sx={{
                p: 1,
                opacity: 0.5,
                borderTop: `1px solid ${theme.palette.divider}`,
                textAlign: 'center',
                mb: 3
              }}
            >
              v{APP_VERSION}
            </Typography>
          </Box>


          {sidebarVisible && activeSection && (
            <Box sx={{
              position: 'absolute',
              top: 0,
              left: HEADER_HEIGHT,
              zIndex: 999,
              height: '100vh',
              maxHeight: 'calc(100vh - 32px)',
              display: 'flex',
              flexDirection: 'row',
              alignItems: 'stretch',
            }}>

              {/* MAIN PANEL */}
              <Box sx={{
                backgroundColor: theme.palette.background.paper,
                borderRadius: 0,
                boxShadow: 3,
                width: '28vw',
                minWidth: '300px',
                maxWidth: '400px',
                height: '100%',
                overflow: 'hidden',
                display: 'flex',
                flexDirection: 'column',
              }}>

              <Box
                sx={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  p: 2,
                }}
              >
                <Box sx={{ display: 'flex', alignItems: 'center' }}>
                  <Typography variant="h6">
                    {activeSection === 'dataset-info' && 'Data info'}
                    {activeSection === 'tissue' && 'Tissue Image Layer'}
                    {activeSection === 'cells' && 'Cells Layer'}
                    {activeSection === 'transcripts' && 'Transcripts Layer'}
                  </Typography>
                </Box>

                <Box sx={{ display: 'flex', alignItems: 'center' }}>
                  {(activeSection === 'cells' || activeSection === 'transcripts') && (
                    <Tooltip title="Settings" placement="bottom" arrow>
                      <IconButton
                        onClick={() => setSettingsOpen(prev => !prev)}
                        size="small"
                        sx={{
                          color: settingsOpen ? theme.palette.primary.main : theme.palette.text.primary,
                        }}
                      >
                        <Icon icon="material-symbols-light:settings-outline" width={ICON_WIDTH} height={ICON_HEIGHT} />
                      </IconButton>
                    </Tooltip>
                  )}

                  {activeSection && activeSection !== "dataset-info" && (
                    <Tooltip title={dataVisibility[activeSection] ? "Hide layer" : "Show layer"} placement="bottom" arrow>
                      <IconButton
                        onClick={() => handleDataVisibility(activeSection, !dataVisibility[activeSection])}
                        size="small"
                      >
                        <Icon
                          icon={dataVisibility[activeSection] ? "material-symbols-light:visibility-outline" : "material-symbols-light:visibility-off-outline"}
                          width={ICON_WIDTH}
                          height={ICON_HEIGHT}
                        />
                      </IconButton>
                    </Tooltip>
                  )}

                  <Tooltip title="Hide sidebar" placement="bottom" arrow>
                    <IconButton
                      onClick={() => setActiveSection(null)}
                      size="small"
                    >
                      <Icon icon="material-symbols-light:close" width={ICON_WIDTH} height={ICON_HEIGHT} />
                    </IconButton>
                  </Tooltip>
                </Box>
              </Box>

              <Box sx={{
                flex: 1,
                overflow: 'hidden',
                display: 'flex',
                flexDirection: 'column',
                p: 1,
              }}>

                {activeSection === 'dataset-info' && (
                  <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
                    <Box sx={{ flexGrow: 1, overflowY: 'auto', px: 1 }}>
                      {DatasetInfoDisplay({ datasetInfo, datasetTranscriptsInfo, datasetGenePanelInfo, datasetConfig }) as React.ReactNode}
                    </Box>
                  </Box>
                )}

                {activeSection === 'tissue' && image.renderControls()}

                {activeSection === 'cells' && (
                  <Box sx={{ overflowY: 'auto', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
                    {cells.renderControls()}
                  </Box>
                )}

                {activeSection === 'transcripts' && (
                  <Box sx={{ overflowY: 'auto' }}>
                    {renderTranscriptControls()}
                  </Box>
                )}
              </Box>
              </Box>
              {/* END MAIN PANEL */}

              {/* SETTINGS PANEL — stacks horizontally beside the main panel */}
              {settingsOpen && (activeSection === 'cells' || activeSection === 'transcripts') && (
                <Box sx={{
                  backgroundColor: theme.palette.background.paper,
                  borderLeft: `1px solid ${theme.palette.divider}`,
                  boxShadow: 3,
                  width: '24vw',
                  minWidth: '280px',
                  maxWidth: '360px',
                  height: '100%',
                  overflow: 'hidden',
                  display: 'flex',
                  flexDirection: 'column',
                }}>
                  <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', p: 2 }}>
                    <Typography variant="h6">Settings</Typography>
                    <Tooltip title="Close settings" placement="bottom" arrow>
                      <IconButton onClick={() => setSettingsOpen(false)} size="small">
                        <Icon icon="material-symbols-light:close" width={ICON_WIDTH} height={ICON_HEIGHT} />
                      </IconButton>
                    </Tooltip>
                  </Box>

                  <Box sx={{ flex: 1, overflowY: 'auto', p: 1 }}>
                    {activeSection === 'cells' && cells.renderSettings()}

                    {activeSection === 'transcripts' && renderTranscriptSettings()}
                  </Box>
                </Box>
              )}
            </Box>
          )}
          <div style={{ width: '100vw', height: '100vh', overflow: 'hidden' }}>
            <DeckGL
              ref={deckRef as any}
              layers={[
                ...image.imageLayers,

                image.boundingBoxLayer,

                ...layers
              ]}
              layerFilter={({ layer, viewport }: { layer: any, viewport: any }) => {
                if (viewport.id === 'detail') {
                  return layer.id !== 'overview-image-layer'
                    && layer.id !== 'minimap-bounding-box';
                }
                if (viewport.id === 'overview') {
                  return layer.id === 'overview-image-layer'
                    || layer.id === 'minimap-bounding-box';
                }
                return true;
              }}
              views={[
                new DetailView({
                  id: 'detail',
                  height: '100%',
                  width: '100%',
                  controller: true
                } as any).getDeckGlView(),

                new OverviewView({
                  id: 'overview',
                  loader: image.loader.data,
                  detailHeight: window.innerHeight,
                  detailWidth: window.innerWidth,
                  margin: 10,
                  scale: 2,
                  position: 'top-right',
                  // Bound both dimensions to the same range so the minimap's
                  // longer side is always 200px regardless of image aspect
                  // ratio. Without matching height bounds, portrait images
                  // fall back to viv's 350px maximumHeight default and the
                  // minimap renders oversized.
                  minimumWidth: 100,
                  maximumWidth: 200,
                  minimumHeight: 100,
                  maximumHeight: 200,
                  controller: false
                } as any).getDeckGlView()
              ]}
              viewState={image.viewState}
              onViewStateChange={image.handleViewStateChange}
              //@ts-ignore
              glOptions={{ preserveDrawingBuffer: true }}
              useDevicePixels={false}
            />
          </div>
          {image.minimapBox && (
            <div
              style={{
                position: 'absolute',
                top: 10,
                right: 10,
                width: image.minimapBox.width,
                height: image.minimapBox.height,
                border: '1px solid white',
                boxSizing: 'border-box',
                pointerEvents: 'none',
                zIndex: 1,
              }}
            />
          )}
          {tooltipContent && (
            <div
              style={{
                position: "absolute",
                left: tooltipPos.x + 10,
                top: tooltipPos.y,
                pointerEvents: "auto",
                background: "rgba(0,0,0,0.8)",
                color: "white",
                padding: "8px 12px",
                borderRadius: "4px",
                fontSize: "12px",
                fontFamily: "monospace",
                zIndex: 1000,
                minWidth: "200px",
              }}
            >
              <IconButton
                size="small"
                style={{
                  position: "absolute",
                  top: "4px",
                  right: "4px",
                  color: "white",
                }}
                onClick={() => {
                  setTooltipContent(null);
                  setSelectedPolygonIndex(null);
                }}
              >
                <CloseIcon fontSize="small" />
              </IconButton>
              <div style={{ paddingTop: "20px" }}>{tooltipContent}</div>
            </div>
          )}

          <SizeLegend viewState={image.viewState} omeTiffConfig={image.omeTiffConfig} />
        </Box>
      )}

    </ThemeProvider>
  );
}

export default App;

export const renderToDOM = (container: HTMLDivElement) => {
  const root = createRoot(container);
  root.render(<App />);
  return root;
};
