import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { createRoot } from 'react-dom/client';

// ui imports
import {
  Box, Typography, Slider, CircularProgress, Alert, Autocomplete, TextField,
  Checkbox, Button, IconButton, Tooltip, Badge, FormControlLabel, ToggleButtonGroup, ToggleButton,
  Divider
} from '@mui/material';
import CloseIcon from "@mui/icons-material/Close";
import { Icon } from '@iconify/react';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import CssBaseline from '@mui/material/CssBaseline';

// data layer imports
import { SolidPolygonLayer, PathLayer } from '@deck.gl/layers';
import type { Deck } from "@deck.gl/core";
import PictureInPictureViewer from './customViv'
import { getChannelStats, loadOmeTiff, loadOmeZarr} from '@hms-dbmi/viv';
import { openArray, openGroup } from 'zarr';

import { OrthographicViewport } from "@deck.gl/core";

// local imports
import type {
  AppProps, TiffConfig, Channel, Contrast, CellAnnotationsColorMapType, CellsDataStateType, PolygonResolutionLevelType,
  binaryPolygonDataType, ActiveSelectionType, OmeTiffDataType, ChannelStateType, CellAnnotationOptionType,
  PolygonPickingInfo
} from '../config/types';
import { useDatssetInfo, useOMETiffConfig, usePolygonData } from './dataLoaders';
import { useTranscriptsLayer } from './transcriptsLayer';
import {
  APP_VERSION, ROOT_URL, HEADER_HEIGHT, ICON_HEIGHT, ICON_WIDTH,
  TRANSCRIPT_COLORS, ANNOTATION_COLORS, contrastSliderMin, contrastSliderMax, polygonResolutionOptions, omeTiffScaleFactor
} from '../config/constants';
import { separateGroups, sumCellCountsOfVisibleGroups, getPolygonInfoFromZarr } from '../utils/functions';
import HeaderBar from '../ui/header';
import CustomLoadingCircle from '../ui/loading'
import DatasetInfoDisplay from './info'
import ViewCellPolygonsAsToggle from '../ui/cellsLayerMenu'
import { getPolygonTooltip } from '../utils/functions'
import { handleImageDownload } from './imageSaver'

import DeckGL from '@deck.gl/react';
import {
  MultiscaleImageLayer,
  DetailView,
  OverviewView,
  getDefaultInitialViewState,
  ColorPaletteExtension
} from '@hms-dbmi/viv';


// OME-TIF URLs
// const url = 'http://localhost:8000/morphology_focus_bioformats.ome.tif'; // OME-TIFF
// const url = 'http://localhost:8000/128_morphology_focus_bioformats.ome.tif'; // OME-TIFF
// const url = 'https://viv-demo.storage.googleapis.com/Vanderbilt-Spraggins-Kidney-MxIF.ome.tif'
// const url = 'http://localhost:8000/output_pyramid.ome.tif ';

// initialize polygon worker
const polygonWorker = new Worker(new URL('../workers/polygons.worker.ts', import.meta.url), {
  type: 'module'
});


// main app component
const App: React.FC<AppProps> = ({ }) => {

  // track rerenders for development
  const renderCountRef = useRef(0);
  useEffect(() => {
    renderCountRef.current += 1;
    console.log(`>>>>> RENDER #${renderCountRef.current}`);
  });


  // deck reference which is needed to obtain canvas to download image
  const deckRef = useRef<{ deck: typeof Deck }>(null);


  // ui theme based on system preference and/or darkmode toggle
  const getSystemTheme = () =>
    window.matchMedia &&
      window.matchMedia('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light';

  const [mode, setMode] = useState<'light' | 'dark'>(getSystemTheme());

  // update if system changes while app is running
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

  // generate theme with memo
  const theme = useMemo(() => createTheme({ palette: { mode } }), [mode]);
  const deckBgColor = mode === 'dark' ? '#000000' : '#f0f0f0';
  const iconColor = mode === 'light' ? '#000000' : '#f0f0f0';


  // states: ui
  const [sidebarVisible, setSidebarVisible] = useState(true);
  const [activeSection, setActiveSection] = useState<ActiveSelectionType>(null); // 'tissue', 'cells', 'transcripts', or null
  const { datasetInfo, datasetTranscriptsInfo, datasetGenePanelInfo, datasetConfig } = useDatssetInfo();
  const [tooltipContent, setTooltipContent] = useState<React.ReactNode>(null);
  const [tooltipPos, setTooltipPos] = useState({ x: 0, y: 0 });

  // initial state
  const initialDataVisibility = {
    tissue: true,
    cells: true,
    transcripts: true,
  };

  const [dataVisibility, setDataVisibility] = useState<Record<string, boolean>>(initialDataVisibility);
  const [tissueLayerVisible, setTissueLayerVisible] = useState(true);
  const [cellsLayerVisible, setCellsLayerVisible] = useState(true);

  const handleDataVisibility = useCallback((key: string, checked: boolean) => {
    if (key === 'tissue') {
      setTissueLayerVisible(checked);
    } else if (key === 'cells') {
      setCellsLayerVisible(checked);
    }
    // Transcripts visibility is handled by passing dataVisibility.transcripts to the hook below
    setDataVisibility(prev => ({ ...prev, [key]: checked }));
  }, []);


  // load ome tiff

  // load ome tiff
  const [loader, setLoader] = useState<OmeTiffDataType | null>(null); // ome-tif loader
  const [autoProps, setAutoProps] = useState<ChannelStateType>(null); // auto-computed image channel props


  // View state management for DeckGL
  const [viewState, setViewState] = useState<any>(null);

  // Memoize Viv extensions
  const extensions = useMemo(() => [new ColorPaletteExtension()], []);

useEffect(() => {
    let mounted = true;
    loadOmeTiff(ROOT_URL + '/morphology_focus_bioformats.ome.tif')
      .then((loader: OmeTiffDataType) => {
        if (!mounted) return;
        setLoader(loader);
        console.log('OME-TIFF loaded successfully:', loader);
        
        // Initialize DeckGL ViewState
        if (loader && loader.data) {
          const defaultViewState = getDefaultInitialViewState(loader.data, { height: window.innerHeight, width: window.innerWidth }, 0.5) as any;
          setViewState({
            detail: { ...defaultViewState, id: 'detail' },
            overview: { ...defaultViewState, id: 'overview', zoom: defaultViewState.zoom - 1.5 }
          });
        }
      })
      .catch((err: any) => console.error('OME-TIFF load error:', err));

    return () => { mounted = false; };
  }, []);


  // compute the props for the ome tiff (color, contrast, selections, etc.)
  async function computeProps(loader: OmeTiffDataType) {
    if (!loader) return null;
    // use lowest level of image pyramid to calculate stats.
    const source = loader.data[loader.data.length - 1];
    const stats = await Promise.all(imageChannelProps.selections.map(async selection => {
      const raster = await source.getRaster({ selection });
      return getChannelStats(raster.data);
    }));
    return imageChannelProps as ChannelStateType;
  }

  // compute the props for the ome tiff (color, contrast, selections, etc.)
  useEffect(() => {
    computeProps(loader).then(setAutoProps)
  }, [loader])


  // Dynamically calculate the bounding box for the minimap
  const boundingBoxLayer = useMemo(() => {
    if (!viewState?.detail) return null;

    // Use DeckGL's math to unproject the corners of the screen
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
      data: [{ path: [tl, tr, br, bl, tl] }], // A closed loop around the screen corners
      getPath: (d: any) => d.path,
      getColor: [255, 0, 0, 255], // Red outline
      getWidth: 2,
      widthUnits: 'pixels',
      updateTriggers: {
        getPath: [viewState.detail]
      }
    });
  }, [viewState]);


    // outline for minimap
    const minimapBorderLayer = useMemo(() => {
      if (!loader?.data?.[0]?.shape) return null;

      const shape = loader.data[0].shape;
      const width = shape[shape.length - 1]; 
      const height = shape[shape.length - 2]; 

      return new PathLayer({
        id: 'minimap-white-border',
        data: [
          { path: [[0, 0], [width, 0], [width, height], [0, height], [0, 0]] }
        ],
        getPath: (d: any) => d.path,
        getColor: [255, 255, 255, 255],
        getWidth: 1, 
        widthUnits: 'pixels', 
      });
    }, [loader]);


  // states: image
  const [channelVisibility, setChannelVisibility] = useState<Record<number, boolean>>({});
  const [channelContrast, setChannelContrast] = useState<Record<number, [number, number]>>({});

  const {omeTiffConfig} = useOMETiffConfig(ROOT_URL);

  useEffect(() => {
    if (omeTiffConfig?.channels) {
      const initialVis: Record<number, boolean> = {};
      const initialContrast: Record<number, [number, number]> = {};
      
      omeTiffConfig.channels.forEach((ch: Channel) => {
        initialVis[ch.channel_number] = true; // Default all to visible
        initialContrast[ch.channel_number] = [ch.contrast.defaultLower, ch.contrast.defaultUpper];
      });
      
      setChannelVisibility(initialVis);
      setChannelContrast(initialContrast);
    }
  }, [omeTiffConfig]);



  const imageChannelProps = useMemo(() => {
    // Return empty arrays if the config hasn't loaded yet
    if (!omeTiffConfig?.channels) {
      return {
        selections: [],
        colors: [],
        contrastLimits: [],
        channelsVisible: [],
      };
    }

    return {
      // Maps each channel to a selection object {z: 0, t: 0, c: 0}, {z: 0, t: 0, c: 1}, etc.
      selections: omeTiffConfig?.channels?.map((ch: Channel) => ({ 
        z: 0, 
        t: 0, 
        c: ch.channel_number 
      })),

      // Extracts the [r, g, b] array for each channel
      colors: omeTiffConfig?.channels?.map((ch: Channel) => ch.color),

      // Pulls contrast from state, falling back to config defaults if state isn't ready
      contrastLimits: omeTiffConfig?.channels?.map((ch: Channel) => 
        channelContrast[ch.channel_number] || [ch.contrast.defaultLower, ch.contrast.defaultUpper]
      ),

      // Pulls visibility from state, defaulting to true
      channelsVisible: omeTiffConfig?.channels?.map((ch: Channel) => 
        channelVisibility[ch.channel_number] ?? true
      ),
    };
  }, [omeTiffConfig, channelContrast, channelVisibility]); // Dependencies updated to match the new state


  // states: polygons
  const [isLoadingPolygonAnnotations, setIsLoadingPolygonAnnotations] = useState(false);
  const [cellAnnotations, setCellAnnotations] = useState<string>(); // Selected annotation key
  const [cellAnnotationsCodes, setCellAnnotationsCodes] = useState<Uint8Array>(new Uint8Array); // Actual annotation data
  const [cellAnnotationsCats, setCellAnnotationsCats] = useState<string[]>([]); // Actual annotation data
  const [cellAnnotationsColorMap, setCellAnnotationsColorMap] = useState<CellAnnotationsColorMapType>({})
  const [celltypeHierarchy, setCelltypeHierarchy]= useState<Record<string, string>>({});

  // combine cellAnnotations, cellAnnotationsCodes, cellAnnotationsCats to avoid state cascading effects
  const [cellsDataState, setCellsDataState] = useState<CellsDataStateType>({
    cellAnnotationsSelection: null,
    cellAnnotationsCodes: {},
    cellAnnotationsCats: [],
  });

  const [polygonOpacity, setPolygonOpacity] = useState(0.5);
  const [layerVisibility, setLayerVisibility] = useState<Record<number, boolean>>({});
  const [selectedPolygonIndex, setSelectedPolygonIndex] = useState<number | null>(null);
  const [cellsMenuAlignment, setCellsMenuAlignment] = useState<string>('solid');
  const [polygonResolutionLevel, setPolygonResolutionLevel] = useState<PolygonResolutionLevelType>("medium");

  const { obsKeysForPlottingAnnotations, polygonOffset, polygonCoords, loading: polygonLoading, error: polygonError } = usePolygonData(ROOT_URL);

  // adding dynamic cells dropdown options based on zarr attributes
  const [cellAnnotationDropdownOptions, setCellAnnotationDropdownOptions] = useState<CellAnnotationOptionType[]>([]);
  const [isLoadingAnnotations, setIsLoadingAnnotations] = useState<boolean>(false);

  useEffect(() => {
    let isMounted = true;

    const fetchAnnotationDropdownOptions = async () => {
      // Prevent fetching if selectedKey is not ready


      setIsLoadingAnnotations(true);

      try {
        const obsAttrs = await openGroup(`${ROOT_URL}/cell_info.zarr/`);
        const attrs = await obsAttrs.attrs.asObject();
        console.log("Zarr attributes for cell_info:", attrs); // Debug log to check available attributes
        const options = attrs['annotation_dropdown_options'] || [];
        const hierarchy = attrs['celltype_hierarchy'] || {};

        if (isMounted) {
          // Map the raw string categories to your CellAnnotationOptionType shape
          const formattedOptions = options.map((cat: string) => ({
            label: cat,
            value: cat,
          }));

          setCellAnnotationDropdownOptions(formattedOptions);
          setCelltypeHierarchy(hierarchy);
        }
      } catch (error) {
        console.error("Failed to load cell annotations from Zarr:", error);
        if (isMounted) setCellAnnotationDropdownOptions([]) ; 
      } finally {
        if (isMounted) setIsLoadingAnnotations(false);
      }
    };

    fetchAnnotationDropdownOptions();

    // Cleanup to prevent setting state on an unmounted component
    return () => {
      isMounted = false;
    };
  }, []); // Re-run whenever selectedKey changes

  const handleOpacityChange = useCallback((event: Event, value: number | number[]) => {
    setPolygonOpacity(value as number);
  }, []);

  const handlePolygonResolutionChange = useCallback(
    (_event: React.MouseEvent<HTMLElement>, value: string | null) => {
      if (value !== null) {
        setPolygonResolutionLevel(value as PolygonResolutionLevelType);
      }
    },
    []
  );

  const handleCellLayerVisibilityChange = useCallback((layerIndex: number, visible: boolean) => {
    setLayerVisibility(prev => ({
      ...prev,
      [layerIndex]: visible
    }));
  }, []);

  const handleToggleAllCellLayers = useCallback(() => {
    const allVisible = Object.values(layerVisibility).every(visible => visible);
    const newVisibility: Record<number, boolean> = {};
    cellsDataState.cellAnnotationsCats.forEach((_, idx) => {
      newVisibility[idx] = !allVisible;
    });
    setLayerVisibility(newVisibility);
  }, [layerVisibility, cellAnnotationsCats]);

  const handleCellsMenuTypeChange = (
    event: React.MouseEvent<HTMLElement>,
    newAlignment: string,
  ) => {
    if (newAlignment !== null) {
      setCellsMenuAlignment(newAlignment);
    }
  };

  const handleCellAnnotationsChange = async (event: React.SyntheticEvent, selectedKey: string) => {
    try {
      let cats: string[] = [];
      let codeData: Uint8Array = new Uint8Array();

      if (selectedKey !== 'None') {
        const obsAttrs = await openGroup(`${ROOT_URL}`, `/cell_info.zarr/obs/${selectedKey}/`);
        const attrs = await obsAttrs.attrs.asObject();
        cats = attrs['categories'];

        const codeArr = await openArray({ store: `${ROOT_URL}`, path: `cell_info.zarr/obs/${selectedKey}/codes/` });
        const codes = await codeArr.get(null) as unknown as { data: Uint8Array };
        codeData = codes.data;

      } else {
        const obsAttrs = await openGroup(`${ROOT_URL}`, `cell_info.zarr/`);
        const attrs = await obsAttrs.attrs.asObject();
        cats = ['All cells'];
        codeData = new Uint8Array(attrs['number_cells']);
      }

      const separatedCellAnnotationsCodes = separateGroups(codeData);

      setCellsDataState({
        cellAnnotationsSelection: { label: selectedKey, value: selectedKey },
        cellAnnotationsCodes: separatedCellAnnotationsCodes,
        cellAnnotationsCats: cats,
      });

      // color map
      const cellColorMap = {} as Record<string, [number, number, number]>
      const cellKeys = Object.keys(separatedCellAnnotationsCodes) as string[]
      let i = 0;
      for (const key of cellKeys) {
        cellColorMap[key] = ANNOTATION_COLORS[i];
        i++;
      }
      setCellAnnotationsColorMap(cellColorMap)

    } catch (error) {
      console.error('Failed to fetch cell annotation data:', error);
    }
  };

  // hide polygon click for now
  // const handlePolygonClick = async (info: any, ROOT_URL: string) => {
  //   if (!info.object) {
  //     setTooltipContent(null);
  //     setSelectedPolygonIndex(null);
  //     return;
  //   }

  //   setTooltipContent(<CustomLoadingCircle  size={14} text="Loading cell info " />);
  //   setTooltipPos({ x: info.x, y: info.y });
  //   setSelectedPolygonIndex(info.object);

  //   const polyInfo = await getPolygonInfoFromZarr(info.index, ROOT_URL);

  //   setTooltipContent(
  //     <div>
  //       <div dangerouslySetInnerHTML={{ __html: polyInfo }} />
  //       <div style={{ marginTop: "6px", opacity: 0.7 }}>
  //         Layer: {info.layer.id}
  //       </div>
  //     </div>
  //   );
  // };

  // to hold the binary data received from worker
  const [binaryPolygonData, setBinaryPolygonData] = useState<binaryPolygonDataType | null>(null);
  const polygonWorkerRef = useRef<Worker | null>(null);

  // handle cells layer visibility state when cellAnnotationsCats changes
  useEffect(() => {
    if (cellsDataState.cellAnnotationsCats.length > 0) {
      setLayerVisibility(prev => {
        const next = { ...prev };
        let hasChanges = false;

        cellsDataState.cellAnnotationsCats.forEach((_, index) => {
          // If this layer index doesn't exist in visibility state yet, default it to TRUE
          if (next[index] === undefined) {
            next[index] = true;
            hasChanges = true;
          }
        });

        return hasChanges ? next : prev;
      });
    }
  }, [cellsDataState.cellAnnotationsCats]);

  // polygons worker lifecycle management
  useEffect(() => {
    polygonWorkerRef.current = polygonWorker;

    // listener
    polygonWorker.onmessage = (event) => {
      const { type, payload } = event.data;
      if (type === 'SUCCESS') {
        setBinaryPolygonData(payload);
      } else if (type === 'ERROR') {
        console.error('Polygon Worker Error:', payload);
      }
    };

    polygonWorker.onerror = (err) => {
      console.error('Polygon Worker encountered an error:', err);
    };

    // cleanup 
    return () => {
      polygonWorker.terminate();
      polygonWorkerRef.current = null;
    };
  }, []); // run once


  // send data
  useEffect(() => {
    if (!polygonCoords || !cellsDataState?.cellAnnotationsCodes || !polygonWorkerRef.current) return;

    const resolution = polygonResolutionOptions[polygonResolutionLevel];

    // Send message to the ALREADY EXISTING worker
    polygonWorkerRef.current.postMessage({
      polygonCoords, // this is cloned
      polygonOffset,
      resolutionLevel: resolution,
      separatedCellAnnotationsCodes: cellsDataState.cellAnnotationsCodes
    });

  }, [
    polygonCoords,
    polygonOffset,
    polygonResolutionLevel,
    cellsDataState?.cellAnnotationsCodes
  ]);


  // make polygon layer
  const polygonLayers = useMemo(() => {
    if (!binaryPolygonData || !cellsDataState || !cellsDataState.cellAnnotationsSelection) return [];

    const { cellAnnotationsCats } = cellsDataState;
    const layers = [];

    // polygon coords are split by type (cells, clusters, etc). Make one layer per type
    for (const key in binaryPolygonData) {
      const keyInt = parseInt(key);

      // check ui visibility
      if (layerVisibility[keyInt] === false) continue;

      const annotationValue = cellAnnotationsCats[keyInt]
      const fillColor = cellAnnotationsColorMap[keyInt];

      // Get binary buffers for this specific group
      const dataKey = key as keyof typeof binaryPolygonData
      const { positions, startIndices, length } = binaryPolygonData[dataKey];

      if (cellsMenuAlignment === 'solid') {
        layers.push(new SolidPolygonLayer({
          id: annotationValue,
          data: {
            length: length, // number of paths (cells) in this layer
            startIndices: startIndices, // [0, 20, 40, ...] 
            attributes: {
              getPolygon: { value: positions, size: 2 }, // The flat XY buffer
            }
          },
          visible: cellsLayerVisible,
          getLineColor: fillColor,
          getFillColor: fillColor,
          opacity: polygonOpacity,
          filled: (cellsMenuAlignment === 'solid'),
          positionFormat: 'XY',
          pickable: true,
          _normalize: false,
          autoHighlight: true,
          useDevicePixels: false,
          //@ts-ignore
          onHover: (info: PolygonPickingInfo) => getPolygonTooltip(info),
          // onClick: (info) => handlePolygonClick(info, ROOT_URL),
          updateTriggers: {
            getColor: [fillColor]
          },
        }));

      } else {
        layers.push(new PathLayer({
          id: `${annotationValue}-outline`,
          data: {
            length: length, // number of paths (cells) in this layer
            startIndices: startIndices, // [0, 20, 40, ...] 
            attributes: {
              getPath: { value: positions, size: 2 }, // The flat XY buffer
            }
          },
          _pathType: 'open', // avoid double-closing since closed in worker
          visible: cellsLayerVisible,
          getColor: fillColor,

          widthMinPixels: 0.5,
          widthMaxPixels: 5,
          widthScale: 2,
          getWidth: 3,

          opacity: polygonOpacity,
          jointRounded: false,
          miterLimit: 0,
          pickable: true,
          autoHighlight: true,
          //@ts-ignore
          onHover: (info: PolygonPickingInfo) => getPolygonTooltip(info),
          updateTriggers: {
            getColor: [fillColor]
          }
        }));
      }
    }

    return layers;
  }, [binaryPolygonData, layerVisibility, polygonOpacity, cellsMenuAlignment, cellsLayerVisible]);


  // --- TRANSCRIPTS HOOK ---
  const {
    layers: transcriptLayers,
    renderControls: renderTranscriptControls,
    isAvailable: transcriptsAvailable,
    selection: transcriptSelection, // for Badge & Download
    colorMap: transcriptColorMap, // for Download
    viewType: transcriptsViewType, // for Download
    countRange: transcriptHeatmapCountRange, // for Download
    isLoading: transcriptsLoading
  } = useTranscriptsLayer(dataVisibility.transcripts);


  // memoized array of all layers
  const layers = useMemo(() => {
    const layerArray = [];

    if (polygonLayers) {
      if (Array.isArray(polygonLayers)) {
        layerArray.push(...polygonLayers);
      } else {
        layerArray.push(polygonLayers);
      }
    }

    // Add transcript layers from the hook
    if (transcriptLayers) {
      if (Array.isArray(transcriptLayers)) {
        layerArray.push(...transcriptLayers);
      } else {
        layerArray.push(transcriptLayers);
      }
    }

    return layerArray;
  }, [polygonLayers, transcriptLayers]);

  // hide DZI code for now
  // const { dimensions, loading: metadataLoading, error: metadataError } = useDZIMetadata();
  // // some error handling
  // if (metadataError || polygonError) {
  //   return (
  //     <Box sx={{ p: 2 }}>
  //       <Alert severity="error">
  //         {metadataError || polygonError }
  //       </Alert>
  //     </Box>
  //   );
  // }

  // loading state
  if (polygonLoading) {
    return (
      <Box sx={{
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        height: '100vh'
      }}>
        <CircularProgress />
      </Box>
    );
  }

if (!loader || !autoProps || !viewState) return null;



  // app layout
  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <HeaderBar theme={theme} mode={mode} setMode={setMode} datasetConfig={datasetConfig} />
      <Box sx={{ position: 'relative', width: '100vw', height: '100vh' }}>
        {/* Slim vertical bar with buttons - always visible */}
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

          {/* Dataset info Button */}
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

          {/* Tissue Image Button */}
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

          {/* Cells Button */}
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
              <Badge badgeContent={cellsDataState.cellAnnotationsSelection ? 1 : 0} color="primary">
                <Icon icon="material-symbols-light:scatter-plot-outline" width={ICON_WIDTH} height={ICON_HEIGHT} />
              </Badge>
            </IconButton>
          </Tooltip>

          {/* Transcripts Button - Only render if available */}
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

          {/* Spacer if needed */}
          <Box sx={{ flexGrow: 1 }} />

          {/* Download current view as image button */}
          <Tooltip title="Download current view as image " placement="right" arrow>
            <IconButton
              onClick={() => handleImageDownload(
                deckRef, datasetGenePanelInfo,
                cellsDataState.cellAnnotationsSelection?.label ?? null, cellsDataState.cellAnnotationsCats, cellAnnotationsColorMap,
                transcriptsViewType, transcriptHeatmapCountRange, transcriptSelection, TRANSCRIPT_COLORS, layerVisibility)}
              sx={{
                width: HEADER_HEIGHT,
                height: 48,
                borderRadius: 0,
              }}
            >
              <Icon icon="hugeicons:image-download-02" width={ICON_WIDTH} height={ICON_HEIGHT} />
            </IconButton>
          </Tooltip>

          {/* app version at bottom */}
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


        {/* sidebar main content area */}
        {sidebarVisible && activeSection && (
          <Box sx={{
            position: 'absolute',
            top: 0,
            left: HEADER_HEIGHT,
            zIndex: 999,
            backgroundColor: theme.palette.background.paper,
            borderRadius: 0,
            boxShadow: 3,
            width: '25vw',
            minWidth: '300px',
            maxWidth: '400px',
            height: '100vh',
            maxHeight: 'calc(100vh - 32px)',
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
          }}>

            {/* sidebar headers */}
            <Box
              sx={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                p: 2,
              }}
            >
              {/* LEFT SIDE: checkbox + label */}
              <Box sx={{ display: 'flex', alignItems: 'center' }}>
                <Tooltip title="Hide entire layer" placement="bottom" arrow>
                  <span>
                    {activeSection && activeSection !== "dataset-info" && (
                      <Checkbox
                        checked={!!dataVisibility[activeSection]}
                        onChange={(_e, checked) =>
                          handleDataVisibility(activeSection, checked)
                        }
                        size="small"
                        sx={{ p: 0.5, mr: 0.5 }}
                      />
                    )}
                  </span>
                </Tooltip>

                <Typography variant="h6">
                  {activeSection === 'dataset-info' && 'Data info'}
                  {activeSection === 'tissue' && 'Tissue Image Layer'}
                  {activeSection === 'cells' && 'Cells Layer'}
                  {activeSection === 'transcripts' && 'Transcripts Layer'}
                </Typography>
              </Box>

              {/* RIGHT SIDE: close button */}
              <Tooltip title="Hide sidebar" placement="bottom" arrow>
                <IconButton
                  onClick={() => setActiveSection(null)}
                  size="small"
                >
                  <Icon icon="material-symbols-light:close" width={ICON_WIDTH} height={ICON_HEIGHT} />
                </IconButton>
              </Tooltip>
            </Box>


            {/* Scrollable content area */}
            <Box sx={{
              flex: 1,
              overflow: 'auto',
              p: 1,
            }}>

              {/* Dataset info Content */}
              {activeSection === 'dataset-info' && (
                <Box>
                  {DatasetInfoDisplay({ datasetInfo, datasetTranscriptsInfo, datasetGenePanelInfo, datasetConfig }) as React.ReactNode}
                </Box>
              )}

              {/* Tissue Image Content */}
              {activeSection === 'tissue' && (
                <Box sx={{ p: 2 }}>
                  <Box sx={{ mb: 1 }}>
                    <Box>

                    {omeTiffConfig?.channels?.map((channel: Channel) => {
                      // Fallback to true if state hasn't initialized yet
                      const isVisible = channelVisibility[channel.channel_number] ?? true; 
                      
                      // Fallback to config defaults if state hasn't initialized yet
                      const contrastRange = channelContrast[channel.channel_number] ?? [
                        channel.contrast.defaultLower, 
                        channel.contrast.defaultUpper
                      ];

                      return (
                        <Box key={channel.channel_number} sx={{ mb: 2 }}>
                          
                          {/* Channel Header (Color Swatch + Name) */}
                          <Box sx={{ display: 'flex', alignItems: 'center', mb: 0 }}>
                            <Box
                              sx={{
                                width: 16,
                                height: 16,
                                borderRadius: '50%',
                                // Join the RGB array directly into a valid CSS string
                                backgroundColor: `rgb(${channel.color.join(', ')})`,
                                mr: 1,
                                opacity: 1
                              }}
                            />
                            <Typography variant="body1" sx={{ opacity: 1 }}>
                              {channel.channel_name}
                            </Typography>
                          </Box>

                          {/* Channel Controls (Checkbox + Slider) */}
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
                                min={channel.contrast.min}
                                max={channel.contrast.max}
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

              {/* Cells Content */}
              {activeSection === 'cells' && (
                <Box sx={{ p: 1 }}>
                  <Box sx={{ mb: 2 }}>
                    <Autocomplete<CellAnnotationOptionType, false, false, false>
                      options={cellAnnotationDropdownOptions}
                      loading={isLoadingAnnotations}
                      value={cellsDataState.cellAnnotationsSelection}
                      onChange={(
                        _event: React.SyntheticEvent,
                        newValue: CellAnnotationOptionType | null
                      ) => {
                        if (!newValue) {
                          setCellsDataState(prev => ({
                            ...prev,
                            cellAnnotationsSelection: null,
                            cellAnnotationsCodes: {},
                            cellAnnotationsCats: [],
                          }));
                          setBinaryPolygonData(null);
                          return;
                        }
                        handleCellAnnotationsChange(_event, newValue.value);
                      }}
                      renderInput={(params) => (
                        <TextField
                          {...params}
                          label="Cell annotations"
                          variant="outlined"
                          placeholder="Select annotations"
                          InputProps={{
                            ...params.InputProps,
                            endAdornment: (
                              <React.Fragment>
                                {isLoadingAnnotations ? <CircularProgress color="inherit" size={20} /> : null}
                                {params.InputProps.endAdornment}
                              </React.Fragment>
                            ),
                          }}
                        />
                      )}
                      fullWidth
                      size="small"
                      isOptionEqualToValue={(option, value) => option.value === value.value}
                    />
                    {isLoadingPolygonAnnotations && (<CustomLoadingCircle size={24} text={'Loading cells'}></CustomLoadingCircle>)}
                  </Box>

                  {/* Cell annotations controls */}
                  {cellsDataState.cellAnnotationsCats.length > 0 && (
                    <Box sx={{ mb: 2 }}>
                      <Button
                        variant="outlined" size="small"
                        sx={{ cursor: 'pointer', mb: 2 }}
                        onClick={handleToggleAllCellLayers}
                      >
                        {Object.values(layerVisibility).every(v => v) ? 'Hide All' : 'Show All'}
                      </Button>

                      {/* cell type legend with checkboxes */}
                      <Box sx={{
                        maxHeight: '40vh',
                        overflowY: 'auto',
                        paddingRight: '8px',
                      }}>
                      {(() => {

                          const hierarchyLevels: any = celltypeHierarchy.celltype_hierarchy_levels || [];
                          const hierarchyKeys = celltypeHierarchy.keys || {};
                          const l1Keys = Object.keys(hierarchyKeys);

                          const selectionValue = cellsDataState.cellAnnotationsSelection?.value;
                          const isHierarchyLevelSelected = selectionValue ? hierarchyLevels.includes(selectionValue) : false;
                          const isPlottingLevel1 = cellsDataState.cellAnnotationsCats.every((cat: string) => l1Keys.includes(cat));
                          const shouldGroup = isHierarchyLevelSelected && !isPlottingLevel1;

                          const renderLegendItem = (celltype: string, idx: number) => {
                            const color = cellAnnotationsColorMap[idx] || [128, 128, 128, 200];
                            const positions = cellsDataState.cellAnnotationsCodes[idx];
                            const count = positions ? positions.length : 0;
                            const isVisible = layerVisibility[idx] !== false;

                            return (
                              <Box key={celltype} sx={{ display: 'flex', alignItems: 'center', mb: 0.5 }}>
                                <Checkbox
                                  checked={isVisible}
                                  onChange={(e) => handleCellLayerVisibilityChange(idx, e.target.checked)}
                                  size="small"
                                  sx={{ p: 0.5, mr: 0.5 }}
                                />
                                <Box
                                  sx={{
                                    width: 16,
                                    height: 16,
                                    borderRadius: '50%',
                                    backgroundColor: `rgba(${color.join(',')})`,
                                    border: '1px solid #333',
                                    mr: 1,
                                    opacity: isVisible ? 1 : 0.5,
                                  }}
                                />
                                <Typography variant="body2" sx={{ opacity: isVisible ? 1 : 0.5 }}>
                                  {celltype} ({count.toLocaleString()})
                                </Typography>
                              </Box>
                            );
                          };

                          // 4. Render flat list if grouping conditions aren't met
                          if (!shouldGroup) {
                            return cellsDataState.cellAnnotationsCats.map((celltype: string, idx: number) => renderLegendItem(celltype, idx));
                          }

                          // build groups for Level 2/3
                          const groupedItems: Record<string, { celltype: string; idx: number }[]> = {};
                          
                          type HierarchyLevel = {
                            label_L2?: string[];
                            label_L3?: string[];
                          };

                          const getParentL1 = (catName: string) => {
                            for (const [l1, levels] of Object.entries(hierarchyKeys as Record<string, HierarchyLevel>)) {
                              if (levels.label_L2?.includes(catName) || levels.label_L3?.includes(catName)) {
                                return l1;
                              }
                            }
                            return catName; // Fallback if not found in hierarchy
                          };

                          cellsDataState.cellAnnotationsCats.forEach((celltype: string, idx: number) => {
                            const parent = getParentL1(celltype);
                            if (!groupedItems[parent]) {
                              groupedItems[parent] = [];
                            }
                            groupedItems[parent].push({ celltype, idx });
                          });

                          // render grouped list
                          return Object.keys(groupedItems)
                            .sort((a, b) => {
                              const aIdx = l1Keys.indexOf(a);
                              const bIdx = l1Keys.indexOf(b);
                              if (aIdx !== -1 && bIdx !== -1) return aIdx - bIdx;
                              if (aIdx !== -1) return -1;
                              if (bIdx !== -1) return 1;
                              return a.localeCompare(b);
                            })
                            .map((parentKey) => (
                              <Box key={parentKey} sx={{ mb: 1.5 }}>
                                {/* Group Header */}
                                <Typography variant="subtitle2" sx={{ fontWeight: 'bold', mt: 1 }}>
                                  {parentKey}
                                </Typography>
                                <Box sx={{ borderBottom: 1, borderColor: 'divider', mb: 1 }} />
                                
                                {/* Render children under this parent */}
                                {groupedItems[parentKey].map(({ celltype, idx }) => renderLegendItem(celltype, idx))}
                              </Box>
                            ));
                        })()}

                      </Box>

                      <Box sx={{ display: 'flex', alignItems: 'center', mt: 2 }}>
                        <Typography variant="body2" sx={{ fontWeight: 'bold' }}>
                          Total cell polygons:{' '}
                          {sumCellCountsOfVisibleGroups(cellsDataState.cellAnnotationsCodes, layerVisibility).toLocaleString()}
                        </Typography>
                      </Box>
                    </Box>
                  )}


                  <Divider >Cell polygon settings</Divider>

                  {/* Polygon opacity slider */}
                  <Box sx={{ display: 'flex', alignItems: 'center', mt: 2 }}>
                    <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>
                      Opacity
                    </Typography>
                    <Slider
                      value={polygonOpacity}
                      onChange={handleOpacityChange}
                      aria-label="Polygon opacity"
                      valueLabelDisplay="auto"
                      step={0.01}
                      min={0}
                      max={1}
                      sx={{ flexGrow: 1 }}
                    />
                  </Box>

                  {/* cells layer menus */}
                  <ViewCellPolygonsAsToggle
                    cellsMenuAlignment={cellsMenuAlignment}
                    setCellsMenuAlignment={setCellsMenuAlignment}
                    handleCellsMenuTypeChange={handleCellsMenuTypeChange}
                  />

                  {/* Polygon resolution slider */}
                  <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mt: 2 }}>
                    <Typography sx={{ mr: 2, whiteSpace: 'nowrap' }}>
                      Resolution
                    </Typography>
                    <ToggleButtonGroup
                      color="primary"
                      value={polygonResolutionLevel as PolygonResolutionLevelType}
                      exclusive
                      onChange={handlePolygonResolutionChange}
                      size="small"
                    >
                      <ToggleButton value="low">Low</ToggleButton>
                      <ToggleButton value="medium">Medium</ToggleButton>
                      <ToggleButton value="high">High</ToggleButton>
                    </ToggleButtonGroup>

                    {/* <Slider
                    value={polygonResolutionLevel}
                    onChange={handlePolygonResolutionChange}
                    aria-label="Polygon resolution"
                    valueLabelDisplay="auto"
                    step={2}
                    min={6}
                    max={48}
                    sx={{ flexGrow: 1 }}
                  /> */}
                  </Box>
                </Box>
              )}

              {/* Transcripts Content (Rendered via Hook) */}
              {activeSection === 'transcripts' && renderTranscriptControls()}
            </Box>
          </Box>
        )}
        <div style={{ width: '100vw', height: '100vh', overflow: 'hidden' }}>
          <DeckGL
            ref={deckRef as any}
            layers={[
              // Base Image Layer (Detail View)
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
              
              // Overview Image Layer (Minimap View)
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
              
              // The Red Rectangle
              boundingBoxLayer,
              // minimapBorderLayer, // the white border around the minimap

              // Other Layers (Polygons, Transcripts)
              ...layers
            ]}
            layerFilter={({ layer, viewport }: { layer: any, viewport: any }) => {
              // The main screen
              if (viewport.id === 'detail') {
                return layer.id !== 'overview-image-layer' 
                    && layer.id !== 'minimap-bounding-box' 
                    && layer.id !== 'minimap-white-border'; // Hide border from main view
              }
              // The minimap
              if (viewport.id === 'overview') {
                return layer.id === 'overview-image-layer' 
                    || layer.id === 'minimap-bounding-box' 
                    || layer.id === 'minimap-white-border'; // Show border on minimap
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
              
              // the minimap
              new OverviewView({ 
                id: 'overview', 
                loader: loader.data, 
                detailHeight: window.innerHeight, 
                detailWidth: window.innerWidth,
                margin: 10,
                scale: 2,
                position: 'top-right',
                minimumWidth: 100,
                maximumWidth: 200,
                controller: false 
              } as any).getDeckGlView()
            ]}
            viewState={viewState}
            onViewStateChange={({ viewId, viewState: newViewState }) => {
              if (viewId === 'detail') {
                // 1. Update the camera state
                setViewState((prev: any) => ({
                  ...prev,
                  detail: newViewState
                }));

                // 2. High-performance direct DOM update for the scale bar
                const legend = document.getElementById('size-legend-text');
                if (legend) {
                  const currentZoom = newViewState.zoom ?? 0;
                  const convertedDistance = 0.21249222 * 300 / Math.pow(2, currentZoom); 
                  legend.textContent = `${convertedDistance.toFixed(0)} μm`;
                }
              }
            }}
            //@ts-ignore
            glOptions={{ preserveDrawingBuffer: true }}
            useDevicePixels={false}
          />
        </div>
        {tooltipContent && (
          <div
            style={{
              position: "absolute",
              left: tooltipPos.x + 10,
              top: tooltipPos.y,
              pointerEvents: "auto", // allow button click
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
            {/* Close Button */}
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
            {/* Content */}
            <div style={{ paddingTop: "20px" }}>{tooltipContent}</div>
          </div>
        )}
      </Box>

      {/* Size legend */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "10px",
          position: "absolute",
          bottom: "10px",
          right: "10px",
          zIndex: "1",
          color: "white",
          backgroundColor: "rgba(0, 0, 0, 0.7)",
          padding: "5px 10px",
          borderRadius: "5px",
          fontSize: "14px",
        }}
      >
        <div id="size-legend-text">
        </div>
        <div
          style={{
            width: '300px',
            height: "10px",
            borderRight: "1px solid white",
            borderLeft: "1px solid white",
            borderBottom: "1px solid white",
          }}
        />
      </div>



    </ThemeProvider>
  );
}

export default App;

export const renderToDOM = (container: HTMLDivElement) => {
  const root = createRoot(container);
  root.render(<App />);
  return root;
};