import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { createRoot } from 'react-dom/client';

// ui imports
import {
  Box, Typography, Slider, CircularProgress, Checkbox, IconButton, Tooltip, Badge, FormControlLabel
} from '@mui/material';
import CloseIcon from "@mui/icons-material/Close";
import { Icon } from '@iconify/react';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import CssBaseline from '@mui/material/CssBaseline';

// data layer imports
import { PathLayer } from '@deck.gl/layers';
import type { Deck } from "@deck.gl/core";
import { loadOmeZarr } from '@hms-dbmi/viv';

import { OrthographicViewport } from "@deck.gl/core";

// local imports
import type {
  AppProps, Channel, ActiveSelectionType, OmeTiffDataType
} from '../config/types';
import { useDatssetInfo, useOMEZarrConfig } from './dataLoaders';
import { useTranscriptsLayer } from './transcriptsLayer';
import { useCellsLayer } from './cellsLayer';
import {
  APP_VERSION, ROOT_URL, HEADER_HEIGHT, ICON_HEIGHT, ICON_WIDTH, TRANSCRIPT_COLORS
} from '../config/constants';
import { formatScaleBarDistance } from '../utils/functions';
import HeaderBar, { PulsingText } from '../ui/header';
import DatasetInfoDisplay from './info'
import SizeLegend from './SizeLegend'
import MultiTissueLandingPage from './MultiTissueLandingPage'
import { handleImageDownload } from './imageSaver'

import DeckGL from '@deck.gl/react';
import {
  MultiscaleImageLayer,
  DetailView,
  OverviewView,
  getDefaultInitialViewState,
  ColorPaletteExtension
} from '@hms-dbmi/viv';
import { ColorSwatchPicker } from './ColorSwatchPicker';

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

// main app component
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

  const [channelColorOverrides, setChannelColorOverrides] = usePerDatasetState<Record<number, [number, number, number]>>(selectedDatasetUUID, {});

  const handleDataVisibility = useCallback((key: string, checked: boolean) => {
    if (key === 'tissue') {
      setTissueLayerVisible(checked);
    } else if (key === 'cells') {
      setCellsLayerVisible(checked);
    }
    setDataVisibility(prev => ({ ...prev, [key]: checked }));
  }, [setDataVisibility, setTissueLayerVisible, setCellsLayerVisible]);

  const [loader, setLoader] = useState<OmeTiffDataType | null>(null);
  const { omeTiffConfig } = useOMEZarrConfig(loader);
  const [viewState, setViewState] = useState<any>(null);

  const extensions = useMemo(() => [new ColorPaletteExtension()], []);

  useEffect(() => {
    if (!selectedDatasetUUID) return;
    let mounted = true;

    const zarrUrl = `${ROOT_URL}/${selectedDatasetUUID}-spatial-viz.zarr/0/`;

    loadOmeZarr(zarrUrl, { type: 'multiscales' })
      .then((loader: any) => {
        if (!mounted) return;
        setLoader(loader);

        if (loader && loader.data) {
          const defaultViewState = getDefaultInitialViewState(loader.data, { height: window.innerHeight, width: window.innerWidth }, 0.5) as any;
          setViewState({
            detail: { ...defaultViewState, id: 'detail' },
            overview: { ...defaultViewState, id: 'overview', zoom: defaultViewState.zoom - 2.5 }
          });
        }
      })
      .catch(console.error);

    return () => { mounted = false; };
  }, [selectedDatasetUUID]);

  const boundingBoxLayer = useMemo(() => {
    if (!viewState?.detail) return null;

    const viewport = new OrthographicViewport({
      ...viewState.detail,
      width: window.innerWidth,
      height: window.innerHeight,
    });

    const tl = viewport.unproject([0, 0]);
    const tr = viewport.unproject([window.innerWidth, 0]);
    const br = viewport.unproject([window.innerWidth, window.innerHeight]);
    const bl = viewport.unproject([0, window.innerHeight]);

    return new PathLayer({
      id: 'minimap-bounding-box',
      data: [{ path: [tl, tr, br, bl, tl] }],
      getPath: (d: any) => d.path,
      getColor: [255, 0, 0, 255],
      getWidth: 2,
      widthUnits: 'pixels',
      updateTriggers: {
        getPath: [viewState.detail]
      }
    });
  }, [viewState]);

  // On-screen size of the minimap (OverviewView) box, so we can draw a border
  // around the whole box. Mirrors viv's sizing: the longer side is clamped to
  // 200px and the shorter side scales by the image aspect ratio.
  const minimapBox = useMemo(() => {
    const shape = loader?.data?.[0]?.shape;
    if (!shape || shape.length < 2) return null;
    const rasterWidth = shape[shape.length - 1];
    const rasterHeight = shape[shape.length - 2];
    if (!rasterWidth || !rasterHeight) return null;
    const MAX = 200;
    return rasterWidth >= rasterHeight
      ? { width: MAX, height: MAX * (rasterHeight / rasterWidth) }
      : { width: MAX * (rasterWidth / rasterHeight), height: MAX };
  }, [loader]);

  const [channelVisibility, setChannelVisibility] = usePerDatasetState<Record<number, boolean>>(selectedDatasetUUID, {});
  const [channelContrast, setChannelContrast] = usePerDatasetState<Record<number, [number, number]>>(selectedDatasetUUID, {});

  useEffect(() => {
    if (omeTiffConfig?.channels) {
      setChannelVisibility(prev => {
        if (Object.keys(prev).length > 0) return prev;
        const initialVis: Record<number, boolean> = {};
        omeTiffConfig.channels.forEach((ch: Channel) => initialVis[ch.channel_number] = true);
        return initialVis;
      });

      setChannelContrast(prev => {
        if (Object.keys(prev).length > 0) return prev;
        const initialContrast: Record<number, [number, number]> = {};
        omeTiffConfig.channels.forEach((ch: Channel) => {
          initialContrast[ch.channel_number] = [ch.contrast.defaultLower, ch.contrast.defaultUpper];
        });
        return initialContrast;
      });
    }
  }, [omeTiffConfig, setChannelVisibility, setChannelContrast]);

  const imageChannelProps = useMemo(() => {
    if (!omeTiffConfig?.channels) {
      return { selections: [], colors: [], contrastLimits: [], channelsVisible: [] };
    }

    return {
      selections: omeTiffConfig?.channels?.map((ch: Channel) => ({
        z: 0, t: 0, c: ch.channel_number
      })),
      colors: omeTiffConfig?.channels?.map((ch: Channel) =>
        channelColorOverrides[ch.channel_number] || ch.color
      ),
      contrastLimits: omeTiffConfig?.channels?.map((ch: Channel) =>
        channelContrast[ch.channel_number] || [ch.contrast.defaultLower, ch.contrast.defaultUpper]
      ),
      channelsVisible: omeTiffConfig?.channels?.map((ch: Channel) =>
        channelVisibility[ch.channel_number] ?? true
      ),
    };
  }, [omeTiffConfig, channelContrast, channelVisibility, channelColorOverrides]);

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
      ) : cells.polygonLoading || !loader || !viewState ? (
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
                  setLoader(null);
                  setViewState(null);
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

                {activeSection === 'tissue' && (
                  <Box sx={{ p: 2, overflowY: 'auto' }}>
                    <Box sx={{ mb: 1 }}>
                      <Box>

                        {omeTiffConfig?.channels?.map((channel: Channel) => {
                          const isVisible = channelVisibility[channel.channel_number] ?? true;
                          const contrastRange = channelContrast[channel.channel_number] ?? [
                            channel.contrast.defaultLower,
                            channel.contrast.defaultUpper
                          ];

                          return (
                            <Box key={channel.channel_number} sx={{ mb: 2 }}>

                              <Box sx={{ display: 'flex', alignItems: 'center', mb: 0 }}>

                                <ColorSwatchPicker
                                  color={channelColorOverrides[channel.channel_number] || channel.color}
                                  onColorChange={(newRgb) => {
                                    setChannelColorOverrides(prev => ({
                                      ...prev,
                                      [channel.channel_number]: newRgb
                                    }));
                                  }}
                                />

                                <Typography variant="body1" sx={{ opacity: 1 }}>
                                  {channel.channel_name}
                                </Typography>
                              </Box>

                              <Box sx={{ ml: 2, mb: 1 }}>
                                <FormControlLabel
                                  label="Channel visible"
                                  control={
                                    <Checkbox
                                      checked={isVisible}
                                      onChange={(e) =>
                                        setChannelVisibility(prev => ({
                                          ...prev,
                                          [channel.channel_number]: e.target.checked
                                        }))
                                      }
                                      size="small"
                                      sx={{ p: 0.5, mr: 0.5 }}
                                    />
                                  }
                                />

                                <Box sx={{ display: 'flex', alignItems: 'center', mb: 0.5 }}>
                                  <Typography variant="body2" sx={{ mr: 2, whiteSpace: 'nowrap' }}>
                                    Contrast limits:
                                  </Typography>
                                  <Slider
                                    value={contrastRange}
                                    onChange={(_event, value) => {
                                      setChannelContrast(prev => ({
                                        ...prev,
                                        [channel.channel_number]: value as [number, number]
                                      }))
                                    }}
                                    valueLabelDisplay="auto"
                                    min={1}
                                    max={channel.contrast.defaultUpper * 3}
                                    sx={{ flexGrow: 1 }}
                                  />
                                </Box>
                              </Box>

                            </Box>
                          );
                        })}

                      </Box>
                    </Box>
                  </Box>
                )}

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
                new MultiscaleImageLayer({
                  id: 'multiscale-image-layer',
                  loader: loader.data,
                  contrastLimits: imageChannelProps.contrastLimits,
                  colors: imageChannelProps.colors,
                  channelsVisible: imageChannelProps.channelsVisible,
                  selections: imageChannelProps.selections,
                  opacity: tissueLayerVisible ? 1 : 0,
                  extensions: extensions,
                } as any),

                new MultiscaleImageLayer({
                  id: 'overview-image-layer',
                  loader: loader.data,
                  contrastLimits: imageChannelProps.contrastLimits,
                  colors: imageChannelProps.colors,
                  channelsVisible: imageChannelProps.channelsVisible,
                  selections: imageChannelProps.selections,
                  extensions: extensions,
                  visible: true,
                } as any),

                boundingBoxLayer,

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
                  loader: loader.data,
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
              viewState={viewState}
              onViewStateChange={({ viewId, viewState: newViewState }) => {
                if (viewId === 'detail') {
                  setViewState((prev: any) => ({
                    ...prev,
                    detail: newViewState
                  }));

                  const legend = document.getElementById('size-legend-text');
                  if (legend) {
                    const currentZoom = newViewState.zoom ?? 0;
                    const physicalSizeX = omeTiffConfig?.physical_size_x || 1.0;
                    const convertedDistance = physicalSizeX * 300 / Math.pow(2, currentZoom);
                    legend.textContent = formatScaleBarDistance(convertedDistance);
                  }
                }
              }}
              //@ts-ignore
              glOptions={{ preserveDrawingBuffer: true }}
              useDevicePixels={false}
            />
          </div>
          {minimapBox && (
            <div
              style={{
                position: 'absolute',
                top: 10,
                right: 10,
                width: minimapBox.width,
                height: minimapBox.height,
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

          <SizeLegend viewState={viewState} omeTiffConfig={omeTiffConfig} />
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
