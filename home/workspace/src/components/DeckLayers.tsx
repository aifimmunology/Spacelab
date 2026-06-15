import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { createRoot } from 'react-dom/client';

// ui imports
import {
  Box, Typography, CircularProgress, IconButton
} from '@mui/material';
import CloseIcon from "@mui/icons-material/Close";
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
  ROOT_URL, HEADER_HEIGHT, TRANSCRIPT_COLORS
} from '../config/constants';
import HeaderBar, { PulsingText } from '../ui/Header';
import SideBarMenu from '../ui/SideBarMenu';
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
          <SideBarMenu
            theme={theme}
            sidebarVisible={sidebarVisible}
            activeSection={activeSection}
            setActiveSection={setActiveSection}
            settingsOpen={settingsOpen}
            setSettingsOpen={setSettingsOpen}
            dataVisibility={dataVisibility}
            handleDataVisibility={handleDataVisibility}
            transcriptsAvailable={transcriptsAvailable}
            transcriptSelectionCount={transcriptSelection.length}
            cellsBadgeContent={cells.cellsDataState.cellAnnotationsSelection ? 1 : 0}
            onReturnToSelection={() => {
              setSelectedDatasetUUID(null);
              setActiveSection(null);
            }}
            onDownloadImage={() => handleImageDownload(
              deckRef,
              cells.cellsDataState.cellAnnotationsSelection, cells.cellsDataState.cellAnnotationsCats, cells.cellAnnotationsColorMap,
              transcriptsViewType, transcriptHeatmapCountRange, transcriptSelection, TRANSCRIPT_COLORS, cells.layerVisibility, pairedTranscripts,
              cells.cellColorOverrides, cells.celltypeHierarchy, tissueManifestEntry,
              cells.cellsDataState.annotationType, cells.cellsDataState.continuousRange)}
            renderDatasetInfo={() => DatasetInfoDisplay({ datasetInfo, datasetTranscriptsInfo, datasetGenePanelInfo, datasetConfig }) as React.ReactNode}
            renderTissueControls={image.renderControls}
            renderCellsControls={cells.renderControls}
            renderCellsSettings={cells.renderSettings}
            renderTranscriptControls={renderTranscriptControls}
            renderTranscriptSettings={renderTranscriptSettings}
          />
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
